import * as THREE from 'three';
import { NOISE_GLSL } from '../shaders/noise.js';

/**
 * Aurora — cortine di luce attorno ai poli magnetici.
 * Nastri verticali che ondeggiano, verdi in basso e viola in cima; si
 * accendono solo dove è notte.
 */
export class Aurora {
  constructor(radius, { latitude = 68, height = 0.085, segments = 256 } = {}) {
    const verts = [], index = [];
    for (const pole of [1, -1]) {
      for (const layer of [0, 1]) {
        const base = verts.length / 4;
        for (let i = 0; i <= segments; i++)
          for (const h of [0, 1]) verts.push((i / segments) * Math.PI * 2, h, pole, layer);
        for (let i = 0; i < segments; i++) {
          const a = base + i * 2;
          index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('aStrip', new THREE.Float32BufferAttribute(verts, 4));
    geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(verts.length / 4 * 3), 3));
    geo.setIndex(index);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), radius * (1.05 + height));

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime:         { value: 0 },
        uSunDirection: { value: new THREE.Vector3(1, 0, 0) },
        uRadius:       { value: radius },
        uHeight:       { value: height },
        uLat:          { value: THREE.MathUtils.degToRad(latitude) },
      },
      vertexShader: /* glsl */`
        attribute vec4 aStrip;               // angolo, base/cima, polo, nastro
        uniform vec3  uSunDirection;
        uniform float uTime, uRadius, uHeight, uLat;
        varying vec3 vRay;                   // direzione sul cerchio, nastro
        varying float vH, vNight;
        void main() {
          float a = aStrip.x, s = aStrip.w;
          float lat = uLat + s * 0.055
            + sin(a * 3.0 + uTime * 0.16 + s * 2.0) * 0.040
            + sin(a * 7.0 - uTime * 0.23 + s) * 0.018
            + sin(a * 17.0 + uTime * 0.55) * 0.006;
          vec3 dir = vec3(cos(a) * cos(lat), sin(lat) * aStrip.z, sin(a) * cos(lat));
          vec4 wp  = modelMatrix * vec4(dir * uRadius * (1.018 + aStrip.y * uHeight), 1.0);
          vRay   = vec3(cos(a), sin(a), s * 3.0 + aStrip.z);
          vH     = aStrip.y;
          vNight = 1.0 - smoothstep(-0.18, 0.22, dot(normalize(mat3(modelMatrix) * dir), uSunDirection));
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: NOISE_GLSL + /* glsl */`
        uniform float uTime;
        varying vec3  vRay;
        varying float vH, vNight;
        void main() {
          if (vNight < 0.01) discard;
          /* Raggi fitti che scorrono lungo la cortina, accesi a chiazze */
          float rays  = 0.55 + 0.45 * snoise(vec3(vRay.xy * 17.0, vRay.z + uTime * 0.50));
          rays       *= 0.70 + 0.30 * snoise(vec3(vRay.xy * 46.0, vRay.z - uTime * 0.80));
          float patch_ = smoothstep(-0.35, 0.60, snoise(vec3(vRay.xy * 1.8, vRay.z * 0.5 + uTime * 0.11)));
          float glow  = smoothstep(0.0, 0.10, vH) * exp(-vH * mix(5.5, 2.4, rays)) * (1.0 - smoothstep(0.7, 1.0, vH));
          vec3  col   = mix(vec3(0.10, 1.00, 0.45), vec3(0.55, 0.20, 1.00), smoothstep(0.18, 0.75, vH));
          gl_FragColor = vec4(col, glow * rays * patch_ * vNight * 0.95);
        }
      `,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    });

    this.group = new THREE.Group();
    this.group.rotation.x = 0.16;            // il polo magnetico non coincide con quello geografico
    const mesh = new THREE.Mesh(geo, this.material);
    mesh.renderOrder = 3;
    this.group.add(mesh);
  }

  update(time) { this.material.uniforms.uTime.value = time; }
}
