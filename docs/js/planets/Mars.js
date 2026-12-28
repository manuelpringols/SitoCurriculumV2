import * as THREE from 'three';
import { Planet }      from './Planet.js';
import { GasFlow, SPHERE_MAP_GLSL } from './GasFlow.js';
import { loadTexture } from '../utils/textures.js';
import { NOISE_GLSL }  from '../shaders/noise.js';
import { PLANET_VERT, PLANET_LIGHT, PLANET_RELIEF } from '../shaders/chunks.js';

/* Tempeste di sabbia: due grandi fronti che girano e vagano, e una più piccola */
const STORMS = [
  { lat: -28, lon:  40, radius: 0.46, spin: -0.26, drift:  0.016 },
  { lat:  24, lon: 215, radius: 0.42, spin:  0.28, drift: -0.014 },
  { lat:  48, lon: 110, radius: 0.24, spin:  0.42, drift:  0.020 },
];

/* Il vento trascina la polvere (r) */
const MATTER = /* glsl */`
  float dust(vec3 n) {
    /* Si alza a lingue: prima le regioni ventose, poi le pieghe dentro ogni fronte */
    float region = smoothstep(-0.15, 0.60, snoise(n * 1.4 + vec3(uTime * 0.022, 4.0, 0.0)));
    float folds  = snoise(n * 4.5 + vec3(0.0, uTime * 0.060, 2.0)) * 0.50
                 + snoise(n * 12.0 + vec3(uTime * 0.110, 0.0, 7.0)) * 0.34
                 + snoise(n * 30.0 + vec3(3.0, 0.0, uTime * 0.160)) * 0.24;
    float d = region * smoothstep(-0.45, 0.85, folds) * 0.85;
    for (int i = 0; i < STORMS; i++) {
      float s = stormDist(n, uStorm[i]);
      if (s > 2.6) continue;
      /* Bracci a spirale che si srotolano attorno al centro */
      vec3  k = uStorm[i].xyz, e = normalize(cross(vec3(0.0, 1.0, 0.0), k));
      float a = atan(dot(n, cross(k, e)), dot(n, e)) * sign(uStormSpin[i].x);
      float arms = 0.5 + 0.5 * cos(2.0 * a + 4.5 * log(s + 0.10) + folds * 1.6 - uTime * abs(uStormSpin[i].x));
      d = max(d, exp(-s * s * 0.75) * (0.34 + arms * 0.42 + folds * 0.75));
    }
    return d * (1.0 - smoothstep(0.86, 0.97, abs(n.y)));
  }

  vec4 evolve(vec4 old, vec3 n, vec2 uv, float dt) {
    return vec4(mix(old.r, dust(n), 1.0 - exp(-dt / 3.5)), 0.0, 0.0, 1.0);
  }
`;

export class Mars extends Planet {
  constructor(scene, options = {}) {
    options._tex = loadTexture('2k_mars.webp');
    super(scene, {
      ...options,
      atmosphereColor:     0xff8866,
      atmosphereIntensity: 0.35,
      atmospherePower:     3.2,
      atmosphereScale:     1.04,
      axialTilt:           25 * Math.PI / 180,
    });
  }

  _buildBody() {
    const geo = new THREE.SphereGeometry(this.radius, this.segments, this.segments);
    this.flow = new GasFlow({
      matter: MATTER, storms: STORMS, stormShape: 1.15,
      profile: y => Math.cos(y * 6) * 0.8 + 0.2,
      jets: 0.034, eddies: 0.90, detail: 1024, quality: this.options.quality,
    });

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime:         { value: 0 },
        uSunDirection: { value: new THREE.Vector3(1, 0, 0) },
        uTexture:      { value: this.options._tex },
        uFlow:         this.flow.uniform,
      },
      vertexShader: PLANET_VERT,
      fragmentShader: NOISE_GLSL + PLANET_LIGHT + PLANET_RELIEF + SPHERE_MAP_GLSL + /* glsl */`
        uniform float     uTime;
        uniform vec3      uSunDirection;
        uniform sampler2D uTexture;
        uniform sampler2D uFlow;             // r = polvere sollevata
        varying vec3 vSunLocal;
        varying vec3 vWorldNormal;
        varying vec3 vLocalPosition;
        varying vec3 vViewDir;
        varying vec2 vUv;

        void main() {
          vec3 ground = texture2D(uTexture, vUv).rgb;
          vec3 n      = normalize(vLocalPosition);
          vec3 smoothN = normalize(vWorldNormal);

          float d    = texture2D(uFlow, vUv).r;
          float soft = texture2D(uFlow, vUv, 3.0).r;
          /* Grana della sabbia, che corre col vento */
          float grain = snoise(n * 60.0 + vec3(uTime * 0.35, 0.0, uTime * 0.25));
          d = clamp(d + (d - soft) * 0.7 + grain * 0.035 * smoothstep(0.05, 0.4, d), 0.0, 1.0);
          float veil = smoothstep(0.04, 0.66, d) * 0.90;

          /* I fronti alti fanno ombra sul terreno */
          float shade = textureLod(uFlow, dirToUv(normalize(n + vSunLocal * 0.020)), 1.0).r;
          ground *= 1.0 - smoothstep(0.15, 0.85, shade) * (1.0 - veil) * 0.60;

          vec3 sand    = mix(vec3(0.58, 0.25, 0.11), vec3(0.78, 0.45, 0.24), smoothstep(0.10, 0.72, d));
          vec3 surface = mix(ground, sand, veil);

          /* Sotto: canyon e crateri in rilievo. Sopra: le creste dei fronti di sabbia */
          vec3  N    = reliefNormal(uTexture, vUv, smoothN, 2.0 * (1.0 - veil * 0.9));
          vec3  east = cross(vAxis, smoothN);
          float pole = length(east);
          east /= max(pole, 1e-3);
          vec2  e  = vec2(1.0 / 1024.0, 1.0 / 512.0);
          float hx = texture2D(uFlow, vUv + vec2(e.x, 0.0)).r - texture2D(uFlow, vUv - vec2(e.x, 0.0)).r;
          float hy = texture2D(uFlow, vUv + vec2(0.0, e.y)).r - texture2D(uFlow, vUv - vec2(0.0, e.y)).r;
          N = normalize(N - (east * hx + cross(smoothN, east) * hy) * 0.75 * smoothstep(0.10, 0.45, pole));

          /* Il ghiaccio dei poli, in ombra, non deve abbagliare */
          float ice  = smoothstep(0.35, 0.65, min(ground.b, ground.g));
          vec3 color = lightPlanet(surface, surface * mix(0.24, 0.09, ice), N, normalize(vViewDir),
            uSunDirection, vec3(1.0, 0.50, 0.32), 0.55, 0.55, 1.0);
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
