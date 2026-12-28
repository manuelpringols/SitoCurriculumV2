import * as THREE from 'three';
import { Planet } from './Planet.js';
import { GasFlow } from './GasFlow.js';
import { loadTexture } from '../utils/textures.js';
import { NOISE_GLSL } from '../shaders/noise.js';
import { PLANET_VERT, PLANET_LIGHT } from '../shaders/chunks.js';

/* La Grande Macchia Rossa sta dov'è nella texture: per questo non deriva */
const STORMS = [
  { lat: -18.4, lon: 131.8, radius: 0.165, spin:  0.80, drift: 0 },
  { lat: -19.4, lon: 164.0, radius: 0.050, spin:  0.90, drift: 0 },
  { lat:  40.0, lon:  80.0, radius: 0.070, spin: -0.80, drift: 0.010 },
  { lat: -41.0, lon: 250.0, radius: 0.075, spin:  0.80, drift: 0.014 },
];

/* Il vento trascina i colori veri della texture (rgb) */
const MATTER = /* glsl */`
  vec4 evolve(vec4 old, vec3 n, vec2 uv, float dt) {
    /* Si pesca il colore poco più su o più giù: le fasce sconfinano l'una
       nell'altra in lingue che cambiano nel tempo, e la corrente le arriccia */
    float a = snoise(vec3(n.x * 4.0, n.y * 16.0, n.z * 4.0) + vec3(0.0, uTime * 0.050, 2.0));
    float b = snoise(vec3(n.x * 11.0, n.y * 34.0, n.z * 11.0) + vec3(uTime * 0.080, 0.0, 6.0));
    float c = snoise(vec3(n.x * 24.0, n.y * 110.0, n.z * 24.0) + vec3(4.0, uTime * 0.100, 0.0));
    float calm = 1.0;
    for (int i = 0; i < STORMS; i++) calm = min(calm, smoothstep(0.6, 1.4, stormDist(n, uStorm[i])));
    vec2 shift = vec2(b * 0.004, a * 0.0060 + b * 0.0040) * mix(0.15, 1.0, calm);
    vec3 col   = textureLod(uTexture, uv + shift, 0.0).rgb;
    col *= 1.0 + (b * 0.07 + c * 0.16) * mix(0.5, 1.0, calm);

    /* La Grande Macchia: rosso mattone, con un collare chiaro e le spire che girano */
    vec3  k = uStorm[0].xyz, e = normalize(cross(vec3(0.0, 1.0, 0.0), k));
    float d = stormDist(n, uStorm[0]);
    float t = atan(dot(n, cross(k, e)) * 1.55, dot(n, e));
    float coil = snoise(vec3(vec2(cos(t + d * 5.0 - uTime * 0.7), sin(t + d * 5.0 - uTime * 0.7)) * 1.3, d * 6.0)) * 0.5 + 0.5;
    float body = 1.0 - smoothstep(0.62, 0.86, d);
    float ring = exp(-(d - 1.0) * (d - 1.0) * 60.0);
    col = mix(col, mix(vec3(0.62, 0.25, 0.13), vec3(0.80, 0.43, 0.26), coil * 0.70 + b * 0.2), body * 0.85);
    col = mix(col, vec3(0.86, 0.80, 0.72), ring * 0.45);

    return vec4(mix(old.rgb, col, 1.0 - exp(-dt / mix(1.8, 5.5, calm))), 1.0);
  }
`;

export class Jupiter extends Planet {
  constructor(scene, options = {}) {
    options._tex = loadTexture('2k_jupiter.webp');

    super(scene, {
      ...options,
      atmosphereColor: 0xffaa55,
      atmosphereIntensity: 0.26,   // era 0.70
      atmospherePower: 3.0,
      atmosphereScale: 1.05,
      axialTilt: 3 * Math.PI / 180,
    });
  }

  _buildBody() {
    const geo = new THREE.SphereGeometry(this.radius, this.segments, this.segments);
    this.flow = new GasFlow({
      texture: this.options._tex, matter: MATTER, storms: STORMS,
      /* Corrente veloce all'equatore, poi versi alternati a ogni fascia */
      profile: y => Math.exp(-y * y * 60) * 0.9 + Math.cos(y * 27) * 0.55 * Math.exp(-y * y * 1.8),
      jets: 0.050, eddies: 0.24, quality: this.options.quality,
    });

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSunDirection: { value: new THREE.Vector3(1, 0, 0) },
        uFlow: this.flow.uniform,
      },
      vertexShader: PLANET_VERT,
      fragmentShader: NOISE_GLSL + PLANET_LIGHT + /* glsl */`
        uniform vec3      uSunDirection;
        uniform sampler2D uFlow;
        varying vec3 vAxis;
        varying vec3 vWorldNormal;
        varying vec3 vLocalPosition;
        varying vec3 vViewDir;
        varying vec2 vUv;

        float height(vec2 uv) { return dot(texture2D(uFlow, uv).rgb, vec3(0.30, 0.59, 0.11)); }

        void main() {
          /* Contrasto locale: i riccioli si staccano dalla fascia in cui scorrono */
          vec3 surface = texture2D(uFlow, vUv).rgb;
          surface = max(surface + (surface - texture2D(uFlow, vUv, 3.5).rgb) * 0.65, 0.0);

          /* Più stacco tra le fasce, senza bruciare quelle bianche */
          surface = pow(surface, vec3(1.22, 1.28, 1.34)) * 0.96;
          surface /= 1.0 + surface * surface * 0.50;

          /* Striature finissime, piegate dal gas: reggono lo zoom dove la simulazione finisce */
          vec3  n    = normalize(vLocalPosition);
          float fold = height(vUv) * 9.0;
          surface *= 1.0 + snoise(vec3(n.x * 14.0, n.y * 150.0 + fold, n.z * 14.0)) * 0.055
                         + snoise(vec3(n.x * 40.0, n.y * 330.0 + fold * 2.0, n.z * 40.0)) * 0.040;

          /* Rilievo: le creste delle nubi prendono luce di taglio */
          vec3  N    = normalize(vWorldNormal);
          vec3  east = cross(vAxis, N);
          float pole = length(east);
          east /= max(pole, 1e-3);
          vec2  e  = vec2(1.0 / 1024.0, 1.0 / 512.0);
          float hx = height(vUv + vec2(e.x, 0.0)) - height(vUv - vec2(e.x, 0.0));
          float hy = height(vUv + vec2(0.0, e.y)) - height(vUv - vec2(0.0, e.y));
          N = normalize(N - (east * hx + cross(N, east) * hy) * 1.0 * smoothstep(0.10, 0.45, pole));

          vec3 color = lightPlanet(surface, surface * 0.17, N, normalize(vViewDir),
            uSunDirection, vec3(1.0, 0.66, 0.36), 0.4, 0.80, 1.0);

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
