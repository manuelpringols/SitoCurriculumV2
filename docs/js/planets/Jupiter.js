import * as THREE from 'three';
import { Planet } from './Planet.js';
import { NOISE_GLSL } from '../shaders/noise.js';
import { PLANET_VERT, PLANET_LIGHT } from '../shaders/chunks.js';

export class Jupiter extends Planet {
  constructor(scene, options = {}) {
    const loader = new THREE.TextureLoader();
    options._tex = loader.load('./textures/2k_jupiter.jpg',
      t => { t.colorSpace = THREE.SRGBColorSpace; });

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

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSunDirection: { value: new THREE.Vector3(1, 0, 0) },
        uTexture: { value: this.options?._tex ?? null },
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

        void main() {
          vec3 surface = texture2D(uTexture, vUv).rgb;

          vec3 n = normalize(vLocalPosition);

          /* Le correnti increspano la texture: la Grande Macchia è già la sua */
          float flow = snoise(vec3(n.x * 5.0, n.y * 14.0, n.z * 5.0) + uTime * 0.02);
          surface = mix(surface, texture2D(uTexture, vUv + vec2(flow * 0.0022, 0.0)).rgb, 0.6);

          /* Più stacco tra le fasce, senza bruciare quelle bianche */
          surface = pow(surface, vec3(1.22, 1.28, 1.34)) * 0.94;
          surface *= 1.0 + fbm(vec3(n.x * 4.0, n.y * 34.0 + flow, n.z * 4.0)) * 0.10;

          /* Illuminazione */
          vec3  Nw       = normalize(vWorldNormal);
          vec3 color = lightPlanet(surface, surface * 0.10, Nw, normalize(vViewDir),
            uSunDirection, vec3(1.0, 0.66, 0.36), 0.4, 0.80, 1.0);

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