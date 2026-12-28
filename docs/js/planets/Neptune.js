import * as THREE from 'three';
import { Planet }      from './Planet.js';
import { GasFlow, SPHERE_MAP_GLSL } from './GasFlow.js';
import { loadTexture } from '../utils/textures.js';
import { PLANET_VERT, PLANET_LIGHT } from '../shaders/chunks.js';

/* La Grande Macchia Scura vista da Voyager 2, con due cicloni minori */
const STORMS = [
  { lat:  -9, lon: 100, radius: 0.285, spin:  0.75, drift:  0.012 },
  { lat: -44, lon: 235, radius: 0.120, spin:  0.95, drift: -0.018 },
  { lat:  34, lon: 330, radius: 0.150, spin: -0.80, drift:  0.016 },
];

/* Ciò che il vento trascina: fasce dalla texture e nubi di metano appena nate */
const MATTER = /* glsl */`
  vec4 evolve(vec4 old, vec3 n, vec2 uv, float dt) {
    float lum  = dot(textureLod(uTexture, uv, 1.0).rgb, vec3(0.22, 0.55, 0.23));
    float tone = smoothstep(0.04, 0.34, lum);

    /* Striature a più scale, che cambiano nel tempo: danno al vento qualcosa da stirare */
    float s = snoise(vec3(n.x * 2.2, n.y * 12.0, n.z * 2.2) + vec3(0.0, 0.0, uTime * 0.030)) * 0.30
            + snoise(vec3(n.x * 6.0, n.y * 27.0, n.z * 6.0) + vec3(uTime * 0.05, 5.0, 0.0)) * 0.24
            + snoise(vec3(n.x * 15.0, n.y * 62.0, n.z * 15.0) + vec3(3.0, uTime * 0.08, 8.0)) * 0.20;
    tone = clamp(tone * 0.66 + 0.14 + s, 0.0, 1.0);

    /* Cirri: nascono in pochi gruppi sottili, poi li allunga la corrente */
    float group = smoothstep(0.10, 0.65, snoise(vec3(n.x * 1.6, n.y * 3.6, n.z * 1.6) + vec3(11.0, uTime * 0.022, 5.0)));
    float line  = smoothstep(0.25, 0.80, snoise(vec3(n.x * 3.0, n.y * 30.0, n.z * 4.0) + vec3(uTime * 0.05, 2.0, 0.0)));
    float cloud = group * line * (1.0 - smoothstep(0.70, 0.90, abs(n.y)));

    float eye = 0.0;
    for (int i = 0; i < STORMS; i++) {
      float d = stormDist(n, uStorm[i]);
      tone = mix(tone, 0.02, exp(-d * d * d * 0.9) * 0.88);
      /* Nubi compagne sul bordo rivolto al polo, dove il gas è costretto a salire */
      float rim  = (d - 1.12) / 0.16;
      float pole = uStorm[i].y > 0.0 ? 1.0 : -1.0;
      float side = smoothstep(0.25, 0.95, (n.y - uStorm[i].y) * pole / uStorm[i].w * 1.3);
      cloud += exp(-rim * rim) * side * 0.55;
      eye   += exp(-d * d * 2.2);
    }

    /* L'occhio dei cicloni resta sgombro: le nubi girano attorno, non dentro */
    return vec4(mix(old.r, tone, 1.0 - exp(-dt / 11.0)),
                mix(old.g, cloud * 3.4, 1.0 - exp(-dt / 10.0)) * exp(-min(dt, 1.0) * 1.6 * eye), 0.0, 1.0);
  }
`;

export class Neptune extends Planet {
  constructor(scene, options = {}) {
    options._tex = loadTexture('2k_neptune.webp');

    super(scene, {
      ...options,
      atmosphereColor:     0x2266dd,
      atmosphereIntensity: 0.70,
      atmospherePower:     2.6,
      atmosphereScale:     1.07,
      axialTilt:           28 * Math.PI / 180,
    });
  }

  _buildBody() {
    const geo = new THREE.SphereGeometry(this.radius, this.segments, this.segments);
    this.flow = new GasFlow({
      texture: this.options._tex, matter: MATTER, storms: STORMS,
      profile: y => Math.cos(y * 10.5) * 0.80 + Math.cos(y * 3.1 + 0.5) * 0.40,
      jets: 0.085, eddies: 0.55, quality: this.options.quality,
    });

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime:         { value: 0 },
        uSunDirection: { value: new THREE.Vector3(1, 0, 0) },
        uFlow:         this.flow.uniform,
      },
      vertexShader: PLANET_VERT,
      fragmentShader: PLANET_LIGHT + SPHERE_MAP_GLSL + /* glsl */`
        uniform vec3      uSunDirection;
        uniform sampler2D uFlow;             // r = tono delle fasce, g = nubi alte

        varying vec3 vAxis;
        varying vec3 vSunLocal;
        varying vec3 vWorldNormal;
        varying vec3 vLocalPosition;
        varying vec3 vViewDir;
        varying vec2 vUv;

        float height(vec2 uv) {
          vec2 f = texture2D(uFlow, uv).rg;
          return f.r * 0.45 + f.g;
        }

        void main() {
          vec3 n    = normalize(vLocalPosition);
          vec2 flow = texture2D(uFlow, vUv).rg;

          /* Contrasto locale: i filamenti si staccano dalla fascia in cui scorrono */
          float soft = texture2D(uFlow, vUv, 3.5).r;
          float tone = clamp((flow.r - 0.48) * 1.30 + 0.48 + (flow.r - soft) * 0.75, 0.0, 1.0);

          /* Dal blu profondo all'azzurro del metano */
          vec3 surface = mix(vec3(0.010, 0.036, 0.230), vec3(0.028, 0.190, 0.700), smoothstep(0.02, 0.46, tone));
          surface      = mix(surface, vec3(0.240, 0.680, 1.080), smoothstep(0.40, 0.95, tone));

          /* Nubi alte, con la loro ombra sugli strati sotto: danno profondità */
          float clouds = smoothstep(0.06, 0.72, flow.g);
          float shade  = smoothstep(0.06, 0.72, textureLod(uFlow, dirToUv(normalize(n + vSunLocal * 0.022)), 0.0).g);
          surface *= 1.0 - shade * (1.0 - clouds) * 0.45;
          surface  = mix(surface, vec3(0.84, 0.96, 1.06), clouds * 0.78);

          /* Rilievo: creste e solchi del gas prendono luce di taglio */
          vec3  N    = normalize(vWorldNormal);
          vec3  east = cross(vAxis, N);
          float pole = length(east);
          east /= max(pole, 1e-3);
          vec2  e  = vec2(1.0 / 1024.0, 1.0 / 512.0);
          float hx = height(vUv + vec2(e.x, 0.0)) - height(vUv - vec2(e.x, 0.0));
          float hy = height(vUv + vec2(0.0, e.y)) - height(vUv - vec2(0.0, e.y));
          vec3  bumped = normalize(N - (east * hx + cross(N, east) * hy) * 1.1 * smoothstep(0.10, 0.45, pole));

          /* ── Illuminazione ── */
          vec3 color = lightPlanet(surface, surface * 0.20, bumped, normalize(vViewDir),
            uSunDirection, vec3(0.24, 0.56, 1.0), 0.50, 0.50, 1.0);

          gl_FragColor = vec4(color, 1.0);
        }
      `,
    });

    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.name = this.name;
    this.flow.attach(this);
    this.spinGroup.add(this.mesh);
  }

  _onUpdate(time, delta) { this.flow.advance(delta); }
}
