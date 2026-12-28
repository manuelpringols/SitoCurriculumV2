import * as THREE from 'three';
import { Planet }      from './Planet.js';
import { NOISE_GLSL }  from '../shaders/noise.js';
import { PLANET_VERT, PLANET_LIGHT } from '../shaders/chunks.js';

export class Neptune extends Planet {
  constructor(scene, options = {}) {
    const loader = new THREE.TextureLoader();
    options._tex = loader.load('./textures/2k_neptune.jpg',
      t => { t.colorSpace = THREE.SRGBColorSpace; });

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

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime:         { value: 0 },
        uSunDirection: { value: new THREE.Vector3(1, 0, 0) },
        uTexture:      { value: this.options?._tex ?? null },
      },
      vertexShader: PLANET_VERT,
      fragmentShader: NOISE_GLSL + PLANET_LIGHT + /* glsl */`
        uniform float     uTime;
        uniform vec3      uSunDirection;
        uniform sampler2D uTexture;

        varying vec3 vWorldNormal;
        varying vec3 vLocalPosition;
        varying vec3 vViewDir;
        varying vec2 vUv;

        varying vec3 vSunLocal;

        /* Cirri di metano: filamenti bianchi stirati dal vento lungo i paralleli,
           raccolti in pochi gruppi come nelle foto di Voyager 2 */
        float cirrus(vec3 n) {
          float bend  = snoise(n * 2.4 + 3.0);
          vec3  p     = vec3(n.x * 1.5, n.y * 24.0 + bend * 0.9, n.z * 1.5)
                      + vec3(uTime * 0.008, 0.0, uTime * 0.006);
          float lines = snoise(p) * 0.62 + snoise(p * vec3(2.1, 2.3, 2.1) + 9.0) * 0.30
                      + snoise(p * vec3(4.6, 4.2, 4.6) + 4.0) * 0.12;
          float group = smoothstep(0.22, 0.85,
            snoise(vec3(n.x * 1.5, n.y * 3.4, n.z * 1.5) + vec3(11.0, uTime * 0.004, 5.0)));
          return smoothstep(0.12, 0.80, lines) * group * (1.0 - smoothstep(0.72, 0.92, abs(n.y)));
        }

        void main() {
          vec3 n = normalize(vLocalPosition);

          /* La texture comanda: le correnti la increspano appena, senza coprirla */
          float flow = snoise(vec3(n.x * 3.0, n.y * 9.0, n.z * 3.0) + uTime * 0.010);
          vec3  tex  = texture2D(uTexture, vUv + vec2(flow * 0.0030, flow * 0.0022)).rgb;

          /* Dal viola della texture all'azzurro del metano, con più stacco tra le fasce */
          float lum = dot(tex, vec3(0.22, 0.55, 0.23));
          vec3 deep  = vec3(0.012, 0.050, 0.300);
          vec3 mid   = vec3(0.035, 0.190, 0.660);
          vec3 light = vec3(0.200, 0.560, 0.980);
          vec3 grade = mix(deep, mid, smoothstep(0.050, 0.170, lum));
          grade      = mix(grade, light, smoothstep(0.150, 0.340, lum));
          vec3 surface = mix(grade, tex * 1.5, 0.30);

          /* Venature sottili delle correnti */
          float veins = fbm(vec3(n.x * 2.6, n.y * 34.0 + flow * 0.8, n.z * 2.6) * 0.8);
          surface *= 1.0 + veins * 0.26;

          /* Nubi alte, con la loro ombra sugli strati sotto: danno profondità */
          float clouds = cirrus(n);
          float shade  = cirrus(normalize(n + vSunLocal * 0.022));
          surface *= 1.0 - shade * (1.0 - clouds) * 0.42;
          surface  = mix(surface, vec3(0.80, 0.92, 1.0), clouds * 0.72);

          /* ── Illuminazione ── */
          vec3 color = lightPlanet(surface, surface * 0.05, normalize(vWorldNormal), normalize(vViewDir),
            uSunDirection, vec3(0.24, 0.56, 1.0), 0.50, 0.50, 1.0);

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
}