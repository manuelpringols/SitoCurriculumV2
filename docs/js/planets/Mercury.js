import * as THREE from 'three';
import { Planet }      from './Planet.js';
import { NOISE_GLSL }  from '../shaders/noise.js';
import { PLANET_VERT, PLANET_RELIEF } from '../shaders/chunks.js';

export class Mercury extends Planet {
  constructor(scene, options = {}) {
    const loader = new THREE.TextureLoader();
    options._tex = loader.load('./textures/2k_mercury.jpg',
      t => { t.colorSpace = THREE.SRGBColorSpace; });
    super(scene, {
      ...options,
      atmosphereColor: null,
      axialTilt:       0.05,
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
      fragmentShader: NOISE_GLSL + PLANET_RELIEF + /* glsl */`
        uniform float     uTime;
        uniform vec3      uSunDirection;
        uniform sampler2D uTexture;
        varying vec3 vWorldNormal;
        varying vec3 vLocalPosition;
        varying vec3 vViewDir;
        varying vec2 vUv;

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
          vec3 color = surface * (0.012 + horizon * (0.05 + lightDot * 0.95));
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