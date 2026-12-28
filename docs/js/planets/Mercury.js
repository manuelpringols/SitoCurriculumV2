import * as THREE from 'three';
import { Planet }      from './Planet.js';
import { SodiumTail }  from './SodiumTail.js';
import { loadTexture } from '../utils/textures.js';
import { NOISE_GLSL }  from '../shaders/noise.js';
import { PLANET_VERT, PLANET_RELIEF } from '../shaders/chunks.js';

export class Mercury extends Planet {
  constructor(scene, options = {}) {
    options._tex = loadTexture('2k_mercury.webp');
    super(scene, {
      ...options,
      atmosphereColor: null,
      axialTilt:       0.05,
    });

    this.tail = new SodiumTail(this.radius, this.options.quality);
    this.bodyGroup.add(this.tail.points);
  }

  _buildBody() {
    const geo = new THREE.SphereGeometry(this.radius, this.segments, this.segments);
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime:         { value: 0 },
        uSunDirection: { value: new THREE.Vector3(1, 0, 0) },
        uTexture:      { value: this.options?._tex ?? null },
      },
      vertexShader: PLANET_VERT,
      fragmentShader: NOISE_GLSL + PLANET_RELIEF + /* glsl */`
        uniform float     uTime;
        uniform vec3      uSunDirection;
        uniform sampler2D uTexture;
        varying vec3 vWorldNormal;
        varying vec3 vLocalPosition;
        varying vec3 vViewDir;
        varying vec2 vUv;

        vec3 randomDir(float s) {
          vec2 h = fract(sin(vec2(s, s + 17.3) * vec2(127.1, 311.7)) * 43758.5453);
          float y = h.x * 2.0 - 1.0, a = h.y * 6.2831853, r = sqrt(1.0 - y * y);
          return vec3(cos(a) * r, y, sin(a) * r);
        }

        /* Senza aria a fermarli, i meteoriti colpiscono il suolo: un lampo e
           l'anello di detriti che si allarga */
        vec3 meteors(vec3 n) {
          vec3 glow = vec3(0.0);
          for (int i = 0; i < 5; i++) {
            float fi    = float(i);
            float clock = uTime / (3.1 + fi * 0.9) + fi * 0.37;
            float t     = fract(clock);
            float d     = distance(n, randomDir(floor(clock) * 3.7 + fi * 53.0));
            if (d > 0.30) continue;
            float flash = exp(-t * 26.0) * exp(-d * d * 1500.0) * 3.0;
            float ember = exp(-t * 6.0)  * exp(-d * d * 5000.0) * 1.2;
            float front = d - 0.20 * (1.0 - exp(-t * 4.0));
            float ring  = exp(-front * front * 9000.0) * pow(1.0 - t, 3.0) * 0.30;
            glow += vec3(1.0, 0.86, 0.66) * flash + vec3(1.0, 0.42, 0.14) * ember + vec3(0.85, 0.62, 0.42) * ring;
          }
          return glow;
        }

        void main() {
          vec3 surface = texture2D(uTexture, vUv).rgb;

          /* Piccoli impatti brillanti procedurali sovrapposti */
          vec3  p       = normalize(vLocalPosition) * 4.0;
          float impacts = smoothstep(0.93, 1.0, snoise(p * 12.0));
          surface = mix(surface, vec3(0.95,0.92,0.85), impacts*0.4);

          /* Senza aria: confine netto tra giorno e notte, e crateri che si
             accendono e fanno ombra dove il sole è radente */
          vec3  smoothN  = normalize(vWorldNormal);
          vec3  N        = reliefNormal(uTexture, vUv, smoothN, 2.6);
          float horizon  = smoothstep(-0.03, 0.10, dot(smoothN, uSunDirection));
          float lightDot = max(dot(N, uSunDirection), 0.0);
          surface = pow(surface, vec3(1.18)) * vec3(1.12, 1.03, 0.92);
          vec3 color = surface * (0.13 * (1.0 - horizon * 0.8) + horizon * (0.05 + lightDot * 0.95));
          color += meteors(normalize(vLocalPosition));
          gl_FragColor = vec4(color, 1.0);
        }
      `,
    });
    if (this.options?._tex)
      this.material.uniforms.uTexture.value = this.options._tex;
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.name = this.name;
    this.spinGroup.add(this.mesh);
  }

  _onUpdate(time) { this.tail?.update(time, this.material.uniforms.uSunDirection.value); }
}
