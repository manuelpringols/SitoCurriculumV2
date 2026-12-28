import * as THREE from 'three';
import { NOISE_GLSL } from '../shaders/noise.js';

/**
 * RingDebris — la materia vera degli anelli di Saturno.
 *
 * Quattro fasce sono fatte di rocce e ghiaccio (mesh istanziate) immerse nella
 * polvere (punti). Ogni frammento ha la sua orbita: più è interno, più corre.
 * Tutto il moto è nel vertex shader, la CPU aggiorna solo il tempo.
 * Da lontano non si distinguerebbe nulla: sopra FAR non viene disegnato.
 */

/* Fasce rocciose: centro e semi-larghezza, 0 = bordo interno, 1 = bordo esterno */
export const BANDS = [
  { at: 0.300, half: 0.024, share: 0.17 },   // bordo interno dell'anello B
  { at: 0.470, half: 0.032, share: 0.26 },   // cuore denso dell'anello B
  { at: 0.690, half: 0.030, share: 0.29 },   // divisione di Cassini
  { at: 0.905, half: 0.024, share: 0.16 },   // bordo esterno dell'anello A
];                                           // il resto è sparso ovunque
const SPARSE = [0.12, 0.93];

const NEAR = 520, FAR = 980;                 // distanza camera: tutto visibile → niente

const COUNTS = {
  low:    { small: 4000,  big: 220, dust: 7000 },
  medium: { small: 11000, big: 450, dust: 18000 },
  high:   { small: 20000, big: 750, dust: 36000 },
};

/* 1 dentro una fascia rocciosa, 0 fuori · quanto si è vicini · velocità orbitale */
export const DEBRIS_GLSL = /* glsl */`
  float rockBand(float t) {
    float m = 0.0;
    ${BANDS.map(b => `m = max(m, 1.0 - smoothstep(${(b.half * 0.55).toFixed(4)}, ${(b.half * 1.25).toFixed(4)}, abs(t - ${b.at.toFixed(4)})));`).join('\n    ')}
    return m;
  }
  float nearness(float dist) { return 1.0 - smoothstep(${NEAR.toFixed(1)}, ${FAR.toFixed(1)}, dist); }
  float orbitRate(float r)   { return 0.050 * pow(1.8 / r, 1.5); }   // r in raggi del pianeta

  /* Ombra del pianeta: distanza dalla retta punto → sole */
  float planetShadow(vec3 wp, vec3 center, vec3 sun, float radius) {
    vec3  rel   = wp - center;
    float along = dot(rel, sun);
    float d     = length(rel - sun * along);
    return (1.0 - smoothstep(radius * 0.94, radius * 1.04, d)) * step(along, 0.0);
  }
`;

/* Casuale ma sempre uguale: gli anelli non cambiano a ogni visita */
function seeded(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* Posizione radiale (0…1) e se sta in una fascia rocciosa */
function pickLane(rnd) {
  let k = rnd();
  for (const b of BANDS) {
    if (k < b.share) return [b.at + (rnd() + rnd() + rnd() - 1.5) * b.half * 1.25, 1];
    k -= b.share;
  }
  return [SPARSE[0] + rnd() * (SPARSE[1] - SPARSE[0]), 0];
}

/* Sasso: icosaedro ammaccato. Vertici coincidenti si spostano insieme, senza crepe */
function rockGeometry(detail, rough) {
  const geo = new THREE.IcosahedronGeometry(1, detail);
  const p = geo.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    const lumps = Math.sin(v.x * 3.1 + 1.3) * Math.sin(v.y * 2.7 + 0.4) * Math.sin(v.z * 3.5 + 2.1);
    const chips = Math.sin(v.x * 9.7 + v.y * 7.3) * Math.sin(v.z * 8.9 - v.x * 5.1);
    v.multiplyScalar(1 + rough * (lumps + chips * 0.45));
    p.setXYZ(i, v.x, v.y, v.z);
  }
  geo.deleteAttribute('normal');
  geo.deleteAttribute('uv');
  return geo;
}

const ROCK_VERT = DEBRIS_GLSL + /* glsl */`
  attribute vec4 aOrbit;     // raggio, angolo, quota, dimensione
  attribute vec4 aShape;     // proporzioni x y z, velocità di rotazione
  attribute vec4 aSeed;      // asse di rotazione (xyz), tinta
  uniform float uTime, uPx, uRadiusLocal;
  varying vec3  vWorld;
  varying vec3  vRock;
  varying float vTint;
  varying float vPx;         // dimensione in pixel
  varying mat3  vTurn;       // dal sasso al mondo

  vec3 spin(vec3 v, vec3 k, float a) {
    float c = cos(a), s = sin(a);
    return v * c + cross(k, v) * s + k * dot(k, v) * (1.0 - c);
  }

  void main() {
    float a = aOrbit.y - uTime * orbitRate(aOrbit.x / uRadiusLocal);
    vec3  center = vec3(cos(a) * aOrbit.x, aOrbit.z, sin(a) * aOrbit.x);

    /* Sotto il pixel sfarfallerebbe: lì il sasso si ritira e resta la polvere */
    float dist = distance((modelMatrix * vec4(center, 1.0)).xyz, cameraPosition);
    float px   = aOrbit.w * 2.0 * uPx / max(dist, 1.0);
    float size = aOrbit.w * nearness(dist) * smoothstep(0.8, 1.7, px);

    vec3  axis  = normalize(aSeed.xyz);
    float turn  = aSeed.w * 40.0 + uTime * aShape.w;
    vec3  local = spin(position * aShape.xyz, axis, turn);
    vec4 wp    = modelMatrix * vec4(center + local * size, 1.0);
    vWorld = wp.xyz;
    vRock  = position + aSeed.w * 17.0;
    vTint  = aSeed.w;
    vPx    = px;
    vTurn  = mat3(modelMatrix) * mat3(
      spin(vec3(1.0, 0.0, 0.0), axis, turn), spin(vec3(0.0, 1.0, 0.0), axis, turn), spin(vec3(0.0, 0.0, 1.0), axis, turn));
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const ROCK_FRAG = NOISE_GLSL + DEBRIS_GLSL + /* glsl */`
  uniform vec3  uSunDirection, uCenter;
  uniform float uRadius;
  varying vec3  vWorld;
  varying vec3  vRock;
  varying float vTint;
  varying float vPx;
  varying mat3  vTurn;

  float bumps(vec3 p, float fine) {
    return snoise(p * 1.9) * 0.55 + snoise(p * 4.6) * 0.27 + snoise(p * 11.0) * 0.10 * fine;
  }

  void main() {
    /* Facce piatte: la normale si ricava dalla superficie, spigoli netti da sasso */
    vec3 N = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
    vec3 V = normalize(cameraPosition - vWorld);
    if (dot(N, V) < 0.0) N = -N;

    /* Sassi grandi da vicino: butteri e grana inclinano la normale */
    float rough = 0.0;
    float close = smoothstep(12.0, 34.0, vPx);
    if (close > 0.0) {
      float fine = smoothstep(40.0, 110.0, vPx);     // la grana minuta solo se c'è spazio per vederla
      const float e = 0.03;
      rough = bumps(vRock, fine);
      vec3 g = vec3(bumps(vRock + vec3(e, 0.0, 0.0), fine), bumps(vRock + vec3(0.0, e, 0.0), fine),
                    bumps(vRock + vec3(0.0, 0.0, e), fine)) - rough;
      g = vTurn * (g / e);
      N = normalize(N - (g - N * dot(g, N)) * 0.21 * close);
    }

    /* Da pietra scura a ghiaccio sporco, con venature proprie */
    vec3 col = mix(vec3(0.13, 0.115, 0.105), vec3(0.38, 0.31, 0.24), smoothstep(0.0, 0.65, vTint));
    col = mix(col, vec3(0.50, 0.50, 0.50), smoothstep(0.76, 0.98, vTint));
    col *= 0.82 + 0.22 * sin(vRock.x * 5.3 + sin(vRock.y * 6.1) * 1.7) * sin(vRock.z * 4.7);
    col *= 1.0 + rough * close * 0.35;

    float ndl  = dot(N, uSunDirection);
    float ice  = smoothstep(0.78, 1.0, vTint);
    float spec = pow(max(dot(N, normalize(uSunDirection + V)), 0.0), 28.0) * (0.04 + ice * 0.22);
    /* La luce riflessa dal resto dell'anello schiarisce un po' il lato in ombra */
    float lit  = 0.15 + max(ndl, 0.0) * 0.95;
    float sh   = planetShadow(vWorld, uCenter, uSunDirection, uRadius);

    vec3 color = (col * vec3(1.0, 0.94, 0.85) * lit + vec3(1.0, 0.93, 0.80) * spec) * (1.0 - sh * 0.92);
    gl_FragColor = vec4(color, 1.0);
  }
`;

const DUST_VERT = DEBRIS_GLSL + /* glsl */`
  attribute vec4 aOrbit;
  attribute float aTint;
  uniform vec3  uSunDirection, uCenter;
  uniform float uTime, uPx, uRadius, uRadiusLocal;
  varying vec4 vColor;

  void main() {
    float a  = aOrbit.y - uTime * orbitRate(aOrbit.x / uRadiusLocal);
    vec4  wp = modelMatrix * vec4(cos(a) * aOrbit.x, aOrbit.z, sin(a) * aOrbit.x, 1.0);
    float dist = distance(wp.xyz, cameraPosition);
    float px   = aOrbit.w * 2.0 * uPx / max(dist, 1.0);

    /* Più piccolo di un pixel e mezzo: resta di quella misura ma sbiadisce */
    float shown = clamp(px, 1.5, 3.5);
    float alpha = min(px * px / (shown * shown), 1.0) * nearness(dist)
                * (1.0 - smoothstep(2.6, 6.0, px) * 0.85);   // da vicinissimo si dissolve: niente palline

    float sh  = planetShadow(wp.xyz, uCenter, uSunDirection, uRadius);
    vec3  col = mix(vec3(0.24, 0.20, 0.155), vec3(0.50, 0.46, 0.41), aTint);
    vColor = vec4(col * (1.0 - sh * 0.92), alpha * 0.85);

    gl_Position  = projectionMatrix * viewMatrix * wp;
    gl_PointSize = shown;
  }
`;

const DUST_FRAG = /* glsl */`
  varying vec4 vColor;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float a = vColor.a * (1.0 - smoothstep(0.45, 1.0, d));
    if (a < 0.01) discard;
    gl_FragColor = vec4(vColor.rgb, a);
  }
`;

export class RingDebris {
  /**
   * shared: uniform in comune col disco degli anelli (sole, centro, raggio)
   * Le misure sono pensate per un pianeta di raggio 96 e si adattano al raggio.
   */
  constructor({ radius, inner, outer, quality = 'high', shared }) {
    this.group = new THREE.Group();
    this.group.visible = false;
    this.uniforms = {
      ...shared,
      uTime:        { value: 0 },
      uPx:          { value: 1 },          // pixel per unità alla distanza 1
      uRadiusLocal: { value: radius },
    };
    this._unit   = radius / 96;
    this._inner  = inner;
    this._outer  = outer;
    this._bounds = new THREE.Sphere(new THREE.Vector3(), outer * 1.05);
    this._pos    = new THREE.Vector3();
    this._size   = new THREE.Vector2();

    const n = COUNTS[quality] ?? COUNTS.high;
    const rnd = seeded(20261228);
    const rocks = new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: ROCK_VERT, fragmentShader: ROCK_FRAG,
    });
    this._addRocks(rockGeometry(0, 0.30), rocks, n.small, rnd, 0.24, 0.85, 3.2);
    this._addRocks(rockGeometry(2, 0.34), rocks, n.big,   rnd, 0.85, 2.60, 3.0);
    this._addDust(n.dust, rnd);
  }

  /* Raggio dell'orbita e quota: le fasce sono più spesse del resto */
  _lane(rnd, thick) {
    const [t, inBand] = pickLane(rnd);
    const y = (rnd() + rnd() + rnd() - 1.5) * thick * (inBand ? 1 : 0.35) * this._unit;
    return [this._inner + t * (this._outer - this._inner), y];
  }

  _addRocks(base, material, count, rnd, min, max, thick) {
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', base.attributes.position);
    geo.instanceCount = count;

    const orbit = new Float32Array(count * 4);
    const shape = new Float32Array(count * 4);
    const seed  = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      const [r, y] = this._lane(rnd, thick);
      const size = (min + (max - min) * rnd() ** 3.2) * this._unit;   // tanti piccoli, pochi grandi
      orbit.set([r, rnd() * Math.PI * 2, y, size], i * 4);
      shape.set([0.75 + rnd() * 0.6, 0.55 + rnd() * 0.45, 0.65 + rnd() * 0.5, (rnd() - 0.5) * 1.6], i * 4);
      seed.set([rnd() - 0.5, rnd() - 0.5, rnd() - 0.5 + 1e-3, rnd()], i * 4);
    }
    geo.setAttribute('aOrbit', new THREE.InstancedBufferAttribute(orbit, 4));
    geo.setAttribute('aShape', new THREE.InstancedBufferAttribute(shape, 4));
    geo.setAttribute('aSeed',  new THREE.InstancedBufferAttribute(seed, 4));
    geo.boundingSphere = this._bounds;
    this.group.add(new THREE.Mesh(geo, material));
  }

  _addDust(count, rnd) {
    const geo = new THREE.BufferGeometry();
    const orbit = new Float32Array(count * 4);
    const tint  = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const [r, y] = this._lane(rnd, 3.8);
      orbit.set([r, rnd() * Math.PI * 2, y, (0.10 + 0.26 * rnd() ** 2) * this._unit], i * 4);
      tint[i] = rnd();
    }
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    geo.setAttribute('aOrbit', new THREE.BufferAttribute(orbit, 4));
    geo.setAttribute('aTint',  new THREE.BufferAttribute(tint, 1));
    geo.boundingSphere = this._bounds;

    const dust = new THREE.Points(geo, new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: DUST_VERT, fragmentShader: DUST_FRAG,
      transparent: true, depthWrite: false,
    }));
    dust.renderOrder = 3;                  // sopra il disco degli anelli (2)
    this.group.add(dust);
  }

  update(time) { this.uniforms.uTime.value = time; }

  /* Chiamata quando si disegna il disco: accende o spegne i detriti */
  prepare(renderer, camera) {
    this.group.getWorldPosition(this._pos);
    this.group.visible = camera.position.distanceTo(this._pos) < FAR + this._outer;
    renderer.getDrawingBufferSize(this._size);
    this.uniforms.uPx.value = camera.projectionMatrix.elements[5] * this._size.y * 0.5;
  }
}
