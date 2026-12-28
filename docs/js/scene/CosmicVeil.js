import * as THREE from 'three';
import { NOISE_GLSL } from '../shaders/noise.js';
import { ORDER_SKY } from './layers.js';

/**
 * CosmicVeil — il "telo" dell'universo: veli di gas con pieghe e filamenti,
 * e polvere scura che li attraversa.
 *
 * Il disegno è costoso, quindi si calcola una volta sola all'avvio dentro una
 * cubemap (rgb = gas lontano, a = piega dei veli vicini). A ogni frame restano
 * tre letture di texture, a profondità diverse: la parallasse viene da lì.
 */
export class CosmicVeil {
  constructor(scene, device) {
    this.target = new THREE.WebGLCubeRenderTarget(device.isMobile ? 512 : 1024, {
      type: THREE.HalfFloatType, depthBuffer: false,
    });

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uSky:      { value: this.target.texture },
        uInvProj:  { value: new THREE.Matrix4() },
        uCamWorld: { value: new THREE.Matrix4() },
        uEye:      { value: new THREE.Vector3() },
        uTime:     { value: 0 },
      },
      vertexShader: /* glsl */`
        uniform mat4 uInvProj;
        uniform mat4 uCamWorld;
        varying vec3 vDir;
        void main() {
          vec4 v = uInvProj * vec4(position.xy, 1.0, 1.0);
          vDir = mat3(uCamWorld) * (v.xyz / v.w);
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */`
        uniform samplerCube uSky;
        uniform vec3  uEye;
        uniform float uTime;
        varying vec3  vDir;

        void main() {
          vec3 d = normalize(vDir);

          /* Il telo ondeggia piano, come mosso da una corrente */
          vec3 sway = 0.012 * sin(d.yzx * 5.0 + uTime * vec3(0.050, 0.041, 0.033));

          vec3  gas  = textureCube(uSky, d + uEye / 26000.0 + sway * 0.5).rgb;
          float fold = textureCube(uSky, d + uEye / 11000.0 + sway).a;
          /* La stessa piega, vista un po' spostata: è l'ombra che getta sul gas dietro */
          float shade = textureCube(uSky, d + uEye / 11000.0 + sway + vec3(0.018, 0.026, -0.012)).a;

          vec3 col = gas * (1.0 - 0.60 * shade);
          col += (gas * 1.5 + vec3(0.0016, 0.0024, 0.0060)) * fold;

          /* Grana minima: evita le bande nei gradienti scuri */
          float grain = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
          gl_FragColor = vec4(max(col + grain * 0.0012, 0.0), 1.0);
        }
      `,
      transparent: false,          // vedi layers.js: così la lente di Genesi lo piega
      depthTest:   false,
      depthWrite:  false,
      blending:    THREE.AdditiveBlending,
    });

    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    mesh.frustumCulled  = false;
    mesh.renderOrder    = ORDER_SKY - 2;
    mesh.onBeforeRender = (_r, _s, camera) => {
      const u = this.material.uniforms;
      u.uInvProj.value.copy(camera.projectionMatrixInverse);
      u.uCamWorld.value.copy(camera.matrixWorld);
      u.uEye.value.copy(camera.position);
      this.material.uniformsNeedUpdate = true;
    };
    this.mesh = mesh;
    scene.add(mesh);
  }

  /* Da chiamare una volta, durante la schermata di caricamento */
  bake(renderer) {
    const material = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      vertexShader: /* glsl */`
        varying vec3 vPos;
        void main() {
          vPos = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: NOISE_GLSL + /* glsl */`
        varying vec3 vPos;

        vec3 swirl(vec3 p) {
          return vec3(fbm(p), fbm(p + vec3(5.2, 1.3, 2.8)), fbm(p + vec3(1.7, 9.2, 4.1)));
        }

        void main() {
          vec3 d = normalize(vPos);

          /* Trama arrotolata su se stessa: da qui le pieghe da stoffa */
          vec3  q = swirl(d * 1.15 + 2.0);
          vec3  w = d * 1.35 + q * 0.95;
          float body = fbm(w) * 0.5 + 0.5;

          /* Fascia principale: dà una direzione al cielo, il resto sta più buio */
          float h    = dot(d, normalize(vec3(0.32, 0.88, -0.36))) + q.x * 0.26;
          float band = exp(-h * h * 5.5);
          float mass = smoothstep(0.34, 0.86, body) * (0.22 + 0.78 * band);

          /* Filamenti: creste sottili lungo le pieghe */
          float r1 = 1.0 - abs(snoise(w * 1.9 + q * 0.6));
          float r2 = 1.0 - abs(snoise(w * 4.1 + q * 1.3 + 7.0));
          float threads = pow(max(r1, 0.0), 7.0) * 0.75 + pow(max(r2, 0.0), 9.0) * 0.40;

          /* Polvere scura che taglia il gas */
          float dust = smoothstep(0.02, 0.42, fbm(w * 2.3 + q * 1.1 + 13.0)) * (0.35 + 0.65 * band);

          vec3 navy   = vec3(0.010, 0.026, 0.085);
          vec3 violet = vec3(0.052, 0.018, 0.098);
          vec3 teal   = vec3(0.008, 0.058, 0.080);
          vec3 rose   = vec3(0.110, 0.028, 0.050);
          float hueA = smoothstep(-0.35, 0.45, snoise(d * 1.1 + q * 0.5 + 21.0));
          float hueB = smoothstep( 0.05, 0.65, snoise(d * 1.4 + q * 0.6 + 34.0));
          float hueC = smoothstep( 0.20, 0.75, snoise(d * 1.7 + q * 0.7 + 47.0));
          vec3 tint = mix(mix(mix(navy, violet, hueA), teal, hueB), rose, hueC * band);

          vec3 gas = tint * (mass * 0.95 + threads * mass * 1.70 + 0.05);
          gas *= 1.0 - dust * 0.78;

          /* Veli vicini: larghe onde con un bordo più acceso */
          float wave = snoise(d * 1.0 + q * 0.85 + 60.0);
          float fold = smoothstep(-0.10, 0.55, wave) * (1.0 - smoothstep(0.55, 0.80, wave) * 0.75);
          fold *= 0.55 + 0.45 * pow(max(1.0 - abs(snoise(w * 2.6 + 80.0)), 0.0), 3.0);

          gl_FragColor = vec4(gas, fold);
        }
      `,
    });

    const box   = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), material);
    const stage = new THREE.Scene();
    stage.add(box);
    new THREE.CubeCamera(0.1, 10, this.target).update(renderer, stage);
    box.geometry.dispose();
    material.dispose();
  }

  update(time) { this.material.uniforms.uTime.value = time; }
}
