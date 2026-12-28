import * as THREE from 'three';
import { NOISE_GLSL } from '../shaders/noise.js';
import { ORDER_SKY } from './layers.js';

/**
 * HyperSpace — il fondo dello spazio ha una geometria non euclidea.
 *
 * È uno spazio iperbolico riempito di cubi {4,3,5}: attorno a ogni spigolo ce
 * ne stanno 5 invece di 4, cosa impossibile nel nostro spazio. Le celle si
 * moltiplicano in modo esponenziale con la distanza: da qui la profondità.
 *
 * Modello dell'iperboloide: i punti sono vettori (x,y,z,w) con
 * x²+y²+z²-w² = -1. Ogni pixel segue il suo raggio di cella in cella; quando
 * attraversa una faccia ci si riflette dentro e si continua nello stesso cubo.
 */

/* Piano della faccia: angolo diedro di 72° (360°/5), quindi S² = cos 72° */
const S = Math.sqrt(Math.cos(Math.PI * 2 / 5));
const C = Math.sqrt(1 + S * S);

const CAMERA_SCALE = 1 / 3200;   // unità del sito → unità iperboliche
const OPACITY      = 0.02;       // appena percepibile: si nota soprattutto in movimento
const DRIFT_SPEED  = 0.010;      // deriva lenta, anche a telecamera ferma

/* Spostamento iperbolico lungo (x,y,z), come matrice 4x4 */
function translation(out, x, y, z) {
  const d = Math.hypot(x, y, z);
  if (d < 1e-9) return out.identity();
  const a = x / d, b = y / d, c = z / d, ch = Math.cosh(d) - 1, sh = Math.sinh(d);
  return out.set(
    1 + ch * a * a, ch * a * b,     ch * a * c,     sh * a,
    ch * a * b,     1 + ch * b * b, ch * b * c,     sh * b,
    ch * a * c,     ch * b * c,     1 + ch * c * c, sh * c,
    sh * a,         sh * b,         sh * c,         1 + ch
  );
}

/* Riporta l'osservatore nel cubo centrale riflettendolo sulle facce */
function foldIntoCell(m) {
  const e = m.elements;
  for (let guard = 0; guard < 24; guard++) {
    let moved = false;
    for (let axis = 0; axis < 3; axis++) {
      const side = e[12 + axis] < 0 ? -1 : 1;
      if (side * e[12 + axis] * C - e[15] * S <= 0) continue;
      for (let col = 0; col < 16; col += 4) {
        const k = 2 * (side * e[col + axis] * C - e[col + 3] * S);
        e[col + axis] -= k * side * C;
        e[col + 3]    -= k * S;
      }
      moved = true;
    }
    if (!moved) return m;
  }
  return m;
}

/* Ripulisce gli errori di arrotondamento (Gram-Schmidt con metrica di Lorentz):
   senza, dopo qualche ora di pagina aperta la matrice esploderebbe */
const SIGN = [1, 1, 1, -1];
function orthonormalize(m) {
  const e = m.elements;
  const dot = (a, b) => SIGN.reduce((sum, g, k) => sum + g * e[a * 4 + k] * e[b * 4 + k], 0);
  for (const a of [3, 0, 1, 2]) {
    for (const b of [3, 0, 1, 2]) {
      if (a === b) break;
      const k = dot(a, b) * SIGN[b];
      for (let i = 0; i < 4; i++) e[a * 4 + i] -= k * e[b * 4 + i];
    }
    const len = Math.sqrt(Math.abs(dot(a, a)));
    for (let i = 0; i < 4; i++) e[a * 4 + i] /= len;
  }
}

export class HyperSpace {
  constructor(scene, device) {
    this._drift = new THREE.Matrix4();
    this._step  = new THREE.Matrix4();
    this._last  = 0;

    this.material = new THREE.ShaderMaterial({
      defines: { CELLS: device.isMobile ? 7 : 10 },
      uniforms: {
        uFrame:      { value: new THREE.Matrix4() },   // posizione e assi dell'osservatore
        uInvProj:    { value: new THREE.Matrix4() },
        uCamWorld:   { value: new THREE.Matrix4() },
        uPixel:      { value: 0.001 },                 // ampiezza angolare di un pixel
        uTime:       { value: 0 },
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
      fragmentShader: NOISE_GLSL + /* glsl */`
        uniform mat4  uFrame;
        uniform float uPixel;
        uniform float uTime;
        varying vec3  vDir;

        const float S = ${S.toFixed(8)};
        const float C = ${C.toFixed(8)};

        void main() {
          vec3 dir = normalize(vDir);
          vec4 p = uFrame[3];
          vec4 v = uFrame * vec4(dir, 0.0);

          vec3  light = vec3(0.0);
          float dist  = 0.0;

          for (int i = 0; i < CELLS; i++) {
            /* Faccia d'uscita: la prima raggiunta lungo la geodetica */
            vec3 go   = v.xyz * p.w - p.xyz * v.w;      // verso apparente nello spazio curvo
            vec3 side = vec3(go.x < 0.0 ? -1.0 : 1.0, go.y < 0.0 ? -1.0 : 1.0, go.z < 0.0 ? -1.0 : 1.0);
            vec3 num = p.w * S - side * p.xyz * C;
            vec3 den = side * v.xyz * C - v.w * S;
            vec3 th  = mix(vec3(2.0), num / max(den, 1e-5), step(1e-5, den));
            float t  = min(th.x, min(th.y, th.z));
            if (t >= 0.9999 || dist > 8.0) break;
            t = max(t, 0.0);
            vec3 axis = t == max(th.x, 0.0) ? vec3(1.0, 0.0, 0.0)
                      : t == max(th.y, 0.0) ? vec3(0.0, 1.0, 0.0) : vec3(0.0, 0.0, 1.0);

            /* Avanza fino alla faccia */
            float ch = 1.0 / sqrt(1.0 - t * t), sh = t * ch;
            vec4 q = p * ch + v * sh;
            v = p * sh + v * ch;
            p = q;
            dist += log(ch + sh);

            /* Distanza dai due spigoli più vicini della faccia */
            vec3  e    = S * p.w - C * abs(p.xyz) + axis * 9.0;
            float e1   = max(min(e.x, min(e.y, e.z)), 0.0);
            float e2   = min(max(min(e.x, e.y), min(max(e.x, e.y), e.z)), 8.0);

            /* Lontano le travi diventano più sottili di un pixel: si allargano
               e si spengono in proporzione, così non sfarfallano */
            float px   = uPixel * sinh(min(dist, 9.0));
            float w    = max(0.007, px * 1.1);
            float beam = exp(-e1 * e1 / (w * w)) * 0.007 / w;
            float wn   = max(0.030, px * 1.6);
            float node = exp(-(e1 * e1 + e2 * e2) / (wn * wn)) * 0.030 / wn;

            /* Le celle vicine restano trasparenti, quelle lontane sfumano */
            float fade = smoothstep(0.9, 2.7, dist) * exp(-dist * 0.20);
            vec3  tint = mix(vec3(0.16, 0.42, 1.00), vec3(0.52, 0.20, 0.95), smoothstep(1.8, 4.6, dist));
            light += (tint * beam + vec3(0.55, 0.75, 1.0) * node * 1.3) * fade;

            /* Riflessione: si rientra nello stesso cubo dalla faccia appena toccata */
            vec4 n = vec4(axis * side * C, S);
            p -= 2.0 * (dot(p.xyz, n.xyz) - p.w * n.w) * n;
            v -= 2.0 * (dot(v.xyz, n.xyz) - v.w * n.w) * n;
          }

          /* Emerge a zone, come una struttura nascosta nel buio */
          float veil = 0.5 + 0.5 * snoise(dir * 1.5 + vec3(0.0, uTime * 0.006, 4.0));
          light = clamp(light * mix(0.10, 1.0, smoothstep(0.15, 0.85, veil)), 0.0, 2.4);
          /* Un solo pixel non numerico, passato al bloom, spegnerebbe tutto lo schermo */
          if (!(light.r + light.g + light.b >= 0.0)) light = vec3(0.0);
          gl_FragColor = vec4(light, 1.0);
        }
      `,
      depthTest:   false,
      depthWrite:  false,
      blending:    THREE.NoBlending,
    });

    /* Calcolato a parte, un campione per pixel CSS: sugli schermi Retina costa
       un quarto, e linee così morbide non perdono niente */
    const quad = new THREE.PlaneGeometry(2, 2);
    this.target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
    this.traceScene = new THREE.Scene();
    this.traceCamera = new THREE.Camera();
    const trace = new THREE.Mesh(quad, this.material);
    trace.frustumCulled = false;
    this.traceScene.add(trace);

    const mesh = new THREE.Mesh(quad, new THREE.ShaderMaterial({
      uniforms: { uMap: { value: this.target.texture }, uOpacity: { value: OPACITY } },
      vertexShader: /* glsl */`
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
      `,
      fragmentShader: /* glsl */`
        uniform sampler2D uMap;
        uniform float uOpacity;
        varying vec2 vUv;
        void main() { gl_FragColor = vec4(texture2D(uMap, vUv).rgb * uOpacity, 1.0); }
      `,
      transparent: false,          // vedi layers.js: così la lente di Genesi lo piega
      depthTest:   false,
      depthWrite:  false,
      blending:    THREE.AdditiveBlending,
    }));
    mesh.frustumCulled  = false;
    mesh.renderOrder    = ORDER_SKY - 1;
    mesh.onBeforeRender = (renderer, _scene, camera) => this._trace(renderer, camera);
    this.mesh = mesh;
    scene.add(mesh);
  }

  _trace(renderer, camera) {
    const ratio = Math.max(1, renderer.getPixelRatio());
    const w = Math.round(renderer.domElement.width / ratio);
    const h = Math.round(renderer.domElement.height / ratio);
    if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h);

    this._sync(camera, h);
    const previous = renderer.getRenderTarget();
    renderer.setRenderTarget(this.target);
    renderer.render(this.traceScene, this.traceCamera);
    renderer.setRenderTarget(previous);
  }

  /* L'osservatore si muove insieme alla telecamera: è questo a dare la parallasse */
  _sync(camera, height) {
    const u = this.material.uniforms;
    const { x, y, z } = camera.position;
    translation(this._step, x * CAMERA_SCALE, y * CAMERA_SCALE, z * CAMERA_SCALE);
    foldIntoCell(u.uFrame.value.multiplyMatrices(this._drift, this._step));
    u.uInvProj.value.copy(camera.projectionMatrixInverse);
    u.uCamWorld.value.copy(camera.matrixWorld);
    u.uPixel.value = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
                   / height;
  }

  update(time) {
    const dt = Math.min(Math.max(time - this._last, 0), 0.1);
    this._last = time;
    this.material.uniforms.uTime.value = time;
    const s = DRIFT_SPEED * dt;
    translation(this._step, s * 0.62, s * 0.27, s * 0.74);
    foldIntoCell(this._drift.multiply(this._step));
    orthonormalize(this._drift);
  }
}
