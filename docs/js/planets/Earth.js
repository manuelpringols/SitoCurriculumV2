import * as THREE from 'three';
import { Planet } from './Planet.js';
import { GasFlow, SPHERE_MAP_GLSL } from './GasFlow.js';
import { Aurora } from './Aurora.js';
import { loadTexture } from '../utils/textures.js';
import { NOISE_GLSL } from '../shaders/noise.js';
import { PLANET_VERT, PLANET_LIGHT } from '../shaders/chunks.js';

/* Uragani: antiorari a nord, orari a sud, spinti verso ovest dagli alisei */
const STORMS = [
  { lat:  19, lon: 125, radius: 0.095, spin:  0.75, drift: -0.012 },
  { lat:  16, lon: 318, radius: 0.110, spin:  0.70, drift: -0.010 },
  { lat: -17, lon: 262, radius: 0.095, spin: -0.75, drift: -0.011 },
  { lat:  52, lon: 150, radius: 0.150, spin:  0.32, drift:  0.016 },
  { lat: -52, lon:  60, radius: 0.160, spin: -0.32, drift:  0.018 },
];

/* Il vento trascina le nuvole (r) */
const MATTER = /* glsl */`
  float weather(vec3 n) {
    vec3  p = vec3(n.x, n.y * 1.5, n.z);
    /* Grandi fronti, spezzati in banchi e poi in fiocchi sempre più piccoli */
    float c = snoise(p * 1.9 + vec3(0.0, uTime * 0.020, 3.0)) * 0.46
            + snoise(p * 4.6 + vec3(uTime * 0.030, 8.0, 0.0)) * 0.30
            + snoise(p * 11.0 + vec3(5.0, 0.0, uTime * 0.050)) * 0.25
            + snoise(p * 26.0 + vec3(uTime * 0.070, 1.0, 4.0)) * 0.21
            + snoise(p * 58.0 + vec3(2.0, uTime * 0.090, 0.0)) * 0.15;
    /* Più nuvole all'equatore e alle medie latitudini, sereno sui tropici */
    float lat  = abs(n.y);
    float belt = exp(-pow((lat - 0.08) * 7.0, 2.0)) * 0.14 + smoothstep(0.42, 0.78, lat) * 0.20;
    return smoothstep(-0.02, 0.85, c + belt) * (1.0 - smoothstep(0.90, 1.0, lat) * 0.6);
  }

  vec4 evolve(vec4 old, vec3 n, vec2 uv, float dt) {
    float cloud = mix(old.r, weather(n), 1.0 - exp(-dt / 4.5));
    for (int i = 0; i < STORMS; i++) {
      float d = stormDist(n, uStorm[i]);
      if (d > 2.2) continue;
      vec3  k = uStorm[i].xyz;
      vec3  e = normalize(cross(vec3(0.0, 1.0, 0.0), k));
      float s = sign(uStormSpin[i].x);
      float a = atan(dot(n, cross(k, e)), dot(n, e)) * s;
      /* Due braccia a spirale attorno al muro di nubi; al centro l'occhio, sereno */
      float arms = 0.5 + 0.5 * cos(2.0 * a + 5.5 * log(d + 0.06) - uTime * abs(uStormSpin[i].x) * 0.9);
      float wall = exp(-d * d * 5.0);
      float rough = 0.72 + 0.28 * snoise(n * 34.0 + uTime * 0.05);
      float body = max(wall * 0.90, arms * arms * exp(-d * d * 0.80) * rough) * smoothstep(0.045, 0.13, d);
      float hold = (1.0 - smoothstep(0.7, 2.0, d)) * (1.0 - exp(-dt / 1.8));
      cloud = mix(cloud, body, hold);
    }
    return vec4(cloud, 0.0, 0.0, 1.0);
  }
`;

/**
 * Earth — Chi Sono
 * Base: texture reale 2K (day + night). Sopra: nuvole portate dal vento con la
 * loro ombra, uragani, fulmini e aurore sul lato notte, sole sull'oceano.
 */
export class Earth extends Planet {
  constructor(scene, options = {}) {
    /* Carica texture prima di chiamare super (che chiama _buildBody) */
    options._texDay = loadTexture('2k_earth_daymap.webp', '#2f5f8f');
    options._texNight = loadTexture('2k_earth_nightmap.webp', '#000');

    super(scene, {
      ...options,
      atmosphereColor: 0x6ab6ff,
      atmosphereIntensity: 0.85,
      atmospherePower: 2.8,
      atmosphereScale: 1.06,
      axialTilt: 23.5 * Math.PI / 180,
    });
    this._buildClouds();
    this.aurora = new Aurora(this.radius);
    this.spinGroup.add(this.aurora.group);
  }

  _buildBody() {
    const geo = new THREE.SphereGeometry(this.radius, this.segments, this.segments);

    this.flow = new GasFlow({
      matter: MATTER, storms: STORMS, stormShape: 1,
      /* Alisei verso ovest ai tropici, venti occidentali più su */
      profile: y => Math.exp(-(((Math.abs(y) - 0.68) / 0.24) ** 2)) - Math.exp(-y * y * 9) * 0.75,
      jets: 0.040, eddies: 0.50, quality: this.options.quality,
    });

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uFlow: this.flow.uniform,
        uTime: { value: 0 },
        uSunDirection: { value: new THREE.Vector3(1, 0, 0) },
        uTexDay: { value: this.options?._texDay ?? null },
        uTexNight: { value: this.options?._texNight ?? null },
      },
      vertexShader: PLANET_VERT,
      fragmentShader: NOISE_GLSL + PLANET_LIGHT + SPHERE_MAP_GLSL + /* glsl */`
        uniform float      uTime;
        uniform sampler2D  uFlow;
        varying vec3 vSunLocal;
        uniform vec3       uSunDirection;
        uniform sampler2D  uTexDay;
        uniform sampler2D  uTexNight;

        varying vec3 vWorldNormal;
        varying vec3 vLocalPosition;
        varying vec3 vViewDir;
        varying vec2 vUv;

        void main() {
          /* ── Base dalla texture reale ── */
          vec3 dayTex   = texture2D(uTexDay,   vUv).rgb;
          vec3 nightTex = texture2D(uTexNight, vUv).rgb;

          /* Rilevamento oceano: aree dove il blu domina */
          float oceanMask = clamp(
            (dayTex.b - (dayTex.r + dayTex.g) * 0.55) * 4.0, 0.0, 1.0
          );

          /* Ombra delle nuvole, spostata dalla parte opposta al sole */
          vec3  n      = normalize(vLocalPosition);
          float shade  = textureLod(uFlow, dirToUv(normalize(n + vSunLocal * 0.018)), 1.0).r;
          vec3 surface = dayTex * (1.0 - smoothstep(0.10, 0.90, shade) * 0.50);

          /* ── Illuminazione ── */
          vec3  N        = normalize(vWorldNormal);
          float lightDot = dot(N, uSunDirection);
          float dayMix   = smoothstep(-0.18, 0.22, lightDot);

          /* Lato notte: colori leggibili e luci delle città, ma il ghiaccio non deve abbagliare */
          vec3 V     = normalize(vViewDir);
          float ice  = smoothstep(0.45, 0.75, min(dayTex.r, dayTex.b));
          vec3 night = dayTex * mix(0.34, 0.11, ice) + nightTex * 1.8 * (1.0 - dayMix) * 0.9;

          vec3 color = lightPlanet(surface, night, N, V,
            uSunDirection, vec3(0.30, 0.60, 1.0), 0.4, 0.78, 1.0);

          /* Riflesso del sole sull'oceano: nucleo stretto + alone largo */
          vec3  wave = vec3(snoise(n * 70.0 + uTime * 0.25), snoise(n * 70.0 + 9.0 - uTime * 0.22), 0.0) * 0.010;
          float rs   = max(dot(V, reflect(-uSunDirection, normalize(N + wave))), 0.0);
          float spec = pow(rs, 60.0) * 0.42 + pow(rs, 12.0) * 0.16;
          color += vec3(1.0, 0.86, 0.62) * spec * dayMix * oceanMask * (1.0 - smoothstep(0.10, 0.60, shade) * 0.8);

          gl_FragColor = vec4(color, 1.0);
        }
      `,
    });

    /* Passa le texture agli uniform dopo che il material è costruito */
    if (this.options?._texDay)
      this.material.uniforms.uTexDay.value = this.options._texDay;
    if (this.options?._texNight)
      this.material.uniforms.uTexNight.value = this.options._texNight;

    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.name = this.name;
    this.flow.attach(this);
    this.spinGroup.add(this.mesh);
  }

  /* ── Nuvole: la simulazione dà la densità, qui prendono volume e luce ── */
  _buildClouds() {
    const geo = new THREE.SphereGeometry(this.radius * 1.009, this.segments, this.segments);
    this.cloudMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSunDirection: { value: new THREE.Vector3(1, 0, 0) },
        uFlow: this.flow.uniform,
      },
      vertexShader: PLANET_VERT,
      fragmentShader: NOISE_GLSL + /* glsl */`
        uniform float     uTime;
        uniform vec3      uSunDirection;
        uniform sampler2D uFlow;
        varying vec3 vAxis;
        varying vec3 vWorldNormal;
        varying vec3 vLocalPosition;
        varying vec3 vViewDir;
        varying vec2 vUv;

        float hash(vec3 p) {
          p = fract(p * 0.1031);
          p += dot(p, p.zyx + 31.32);
          return fract((p.x + p.y) * p.z);
        }

        /* Fulmini: ogni cella di cielo lampeggia per conto suo, di rado */
        float lightning(vec3 n) {
          vec3  g    = n * 8.0;
          vec3  id   = floor(g);
          float beat = uTime * 1.3 + hash(id) * 40.0;
          float on   = step(0.935, hash(id + floor(beat) * 7.0));
          float t    = fract(beat);
          float pulse = exp(-t * 11.0) + 0.6 * exp(-abs(t - 0.22) * 30.0);
          return on * pulse * (1.0 - smoothstep(0.05, 0.50, length(g - id - 0.5)));
        }

        void main() {
          vec3  n    = normalize(vLocalPosition);
          float c    = texture2D(uFlow, vUv).r;
          float soft = texture2D(uFlow, vUv, 3.0).r;
          /* Bordi sfilacciati e grana fine, che la simulazione da sola non ha */
          float grain = snoise(n * 38.0 + vec3(uTime * 0.03)) * 0.6 + snoise(n * 85.0) * 0.4;
          c = clamp(c + (c - soft) * 0.60 + grain * 0.26 * smoothstep(0.02, 0.35, c) * (1.0 - c * 0.7), 0.0, 1.0);

          /* Volume: dove la nuvola sale prende luce, dietro resta in ombra */
          vec3  N    = normalize(vWorldNormal);
          vec3  east = cross(vAxis, N);
          float pole = length(east);
          east /= max(pole, 1e-3);
          vec2  e  = vec2(1.0 / 1024.0, 1.0 / 512.0);
          float hx = texture2D(uFlow, vUv + vec2(e.x, 0.0)).r - texture2D(uFlow, vUv - vec2(e.x, 0.0)).r;
          float hy = texture2D(uFlow, vUv + vec2(0.0, e.y)).r - texture2D(uFlow, vUv - vec2(0.0, e.y)).r;
          vec3  B  = normalize(N - (east * hx + cross(N, east) * hy) * 1.3 * smoothstep(0.10, 0.45, pole));

          float sun    = dot(N, uSunDirection);
          float dayMix = smoothstep(-0.15, 0.3, sun);
          float relief = clamp(1.0 + (dot(B, uSunDirection) - sun) * 1.5, 0.40, 1.22);

          /* Nuvole arrossate dal tramonto lungo il terminatore */
          float band = (sun - 0.07) * 6.0;
          vec3 cloudCol = mix(vec3(0.17, 0.20, 0.28), vec3(0.56, 0.565, 0.57) * relief * (0.80 + 0.20 * c), dayMix);
          cloudCol = mix(cloudCol, vec3(0.72, 0.38, 0.20) * relief, exp(-band * band) * 0.55);

          float alpha = smoothstep(0.05, 0.62, c) * (0.50 + dayMix * 0.44);
          /* Viste di taglio svaniscono: il guscio non deve sporgere dal bordo */
          alpha *= smoothstep(0.13, 0.34, dot(N, normalize(vViewDir)));
          float bolt  = lightning(n) * smoothstep(0.12, 0.50, c) * (1.0 - dayMix);
          cloudCol += vec3(0.65, 0.75, 1.0) * bolt * 2.8;
          gl_FragColor = vec4(cloudCol, clamp(alpha + bolt * 0.4, 0.0, 1.0));
        }
      `,
      transparent: true,
      depthWrite: false,
    });
    this.cloudMesh = new THREE.Mesh(geo, this.cloudMaterial);
    this.cloudMesh.renderOrder = 1;
    this.spinGroup.add(this.cloudMesh);
  }

  _onUpdate(time, delta) {
    this.flow.advance(delta);
    this.aurora?.update(time);
  }

  updateSunDirection(sunWorldPos) {
    super.updateSunDirection(sunWorldPos);
    this.aurora?.material.uniforms.uSunDirection.value.copy(this.material.uniforms.uSunDirection.value);
  }
}