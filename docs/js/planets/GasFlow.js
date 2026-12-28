import * as THREE from 'three';
import { NOISE_GLSL } from '../shaders/noise.js';

/**
 * GasFlow — atmosfera che scorre davvero, simulata sulla GPU.
 * La usano Nettuno e Giove (gas), la Terra (nuvole) e Marte (polvere).
 *
 * Due passaggi per fotogramma, su mappe latitudine/longitudine:
 *   1. venti:     correnti a fasce, turbolenza e cicloni (mappa piccola)
 *   2. colorante: ogni punto prende il colore da dove il vento lo porta;
 *                 cosa contiene (tono, nubi, polvere) lo decide il pianeta
 * Il colorante si trascina da un fotogramma all'altro, quindi si stira in
 * filamenti e si avvolge nei vortici. Ogni pianeta reinietta piano la
 * propria materia, altrimenti col tempo si mescolerebbe tutto in una tinta unica.
 */

const SIZES = {                              // larghezza del colorante, passo minimo (s)
  low:    { dye: 1024, wind: 128, step: 1 / 30 },
  medium: { dye: 1024, wind: 256, step: 1 / 45 },
  high:   { dye: 2048, wind: 256, step: 1 / 60 },
};
const FAR = 1100;                            // oltre: bastano 15 passi al secondo
const FAR_STEP = 1 / 15;
const WARMUP = { steps: 80, dt: 0.20 };      // all'avvio: 16 s di vento già passati
const BUDGET = { low: 2, medium: 4, high: 5 };   // passi per fotogramma, fra tutti i pianeti
let budget = 0;
const MAX_STORMS = 5, JET_SAMPLES = 65;

/* Stessa mappatura di SphereGeometry */
export const SPHERE_MAP_GLSL = /* glsl */`
  vec3 uvToDir(vec2 uv) {
    float phi = uv.x * 6.28318530718, th = (1.0 - uv.y) * 3.14159265359;
    return vec3(-cos(phi) * sin(th), cos(th), sin(phi) * sin(th));
  }
  vec2 dirToUv(vec3 d) {
    return vec2(atan(d.z, -d.x) / 6.28318530718, asin(clamp(d.y, -1.0, 1.0)) / 3.14159265359 + 0.5);
  }
`;

const QUAD_VERT = /* glsl */`
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const STORMS_GLSL = (n, flat) => /* glsl */`
  #define STORMS ${n}
  uniform vec4 uStorm[STORMS];               // centro (xyz), raggio
  uniform vec2 uStormSpin[STORMS];           // giri (rad/s), deriva in longitudine (rad/s)
  /* Distanza dal ciclone, in raggi */
  float stormDist(vec3 n, vec4 s) {
    vec3 d = n - s.xyz;
    d.y *= ${flat};
    return length(d) / s.w;
  }
`;

/* Uguale per tutti i pianeti (cambiano solo i valori): si compila una volta sola */
const WIND_FRAG = NOISE_GLSL + SPHERE_MAP_GLSL + `uniform float uShape;` + STORMS_GLSL(MAX_STORMS, 'uShape') + /* glsl */`
  uniform float uTime, uJets, uEddies, uJetProfile[${JET_SAMPLES}];
  varying vec2 vUv;

  /* Velocità delle correnti secondo la latitudine (y = seno), circa -1…1 */
  float jets(float y) {
    float t = (y * 0.5 + 0.5) * ${JET_SAMPLES - 1}.0;
    int   i = int(clamp(floor(t), 0.0, ${JET_SAMPLES - 2}.0));
    return mix(uJetProfile[i], uJetProfile[i + 1], t - float(i));
  }

  float stream(vec3 n) {
    vec3 p = vec3(n.x, n.y * 2.3, n.z);      // vortici schiacciati: più larghi che alti
    return snoise(p * 2.3 + vec3(0.0, uTime * 0.030, 4.0)) * 0.0060
         + snoise(p * 5.2 + vec3(7.0, 0.0, uTime * 0.055)) * 0.0036
         + snoise(p * 11.0 + vec3(uTime * 0.09, 3.0, 0.0)) * 0.0011;
  }

  void main() {
    vec3 n = uvToDir(vUv);

    /* Correnti a fasce: verso alternato con la latitudine */
    float y    = n.y;
    float rate = jets(y) * (1.0 - pow(abs(y), 5.0));
    vec3  jet  = cross(vec3(0.0, 1.0, 0.0), n) * rate * uJets;

    /* Turbolenza: rotore di un potenziale, quindi gira senza creare né distruggere gas */
    const float e = 0.012;
    float s0 = stream(n);
    vec3  g  = vec3(stream(n + vec3(e, 0.0, 0.0)), stream(n + vec3(0.0, e, 0.0)), stream(n + vec3(0.0, 0.0, e))) - s0;
    vec3  eddy = cross(n, g / e) * uEddies * (1.0 - smoothstep(0.80, 0.98, abs(y)));

    vec3 v = jet + eddy;
    for (int i = 0; i < STORMS; i++) {
      float d    = stormDist(n, uStorm[i]);
      float core = exp(-d * d * 0.75);
      /* Dentro comanda il ciclone: ruota su di sé e deriva tutto insieme */
      vec3 drift = cross(vec3(0.0, 1.0, 0.0), n) * uStormSpin[i].y;
      vec3 k     = uStorm[i].xyz;
      vec3 whirl = cross(k, n - k);
      v = mix(v, drift, min(core * 1.15, 1.0)) + whirl * uStormSpin[i].x * core;
    }
    gl_FragColor = vec4(v, 1.0);
  }
`;

const dyeFrag = (storms, matter) => NOISE_GLSL + SPHERE_MAP_GLSL + storms + /* glsl */`
  uniform sampler2D uDye, uWind, uTexture;
  uniform vec2  uDyeSize;
  uniform float uTime, uDt, uReset;
  varying vec2  vUv;

  ${matter}

  /* Catmull-Rom: la lettura bilineare, ripetuta a ogni fotogramma, sfocherebbe tutto */
  vec4 sharpRead(vec2 uv) {
    vec2 p  = uv * uDyeSize - 0.5;
    vec2 f  = fract(p), c = floor(p) + 0.5;
    vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
    vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
    vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
    vec2 w3 = f * f * (-0.5 + 0.5 * f);
    vec2 w12 = w1 + w2;
    vec2 a = (c - 1.0) / uDyeSize, b = (c + w2 / w12) / uDyeSize, d = (c + 2.0) / uDyeSize;
    return textureLod(uDye, vec2(b.x, a.y), 0.0) * w12.x * w0.y
         + textureLod(uDye, vec2(a.x, b.y), 0.0) * w0.x * w12.y
         + textureLod(uDye, b, 0.0)              * w12.x * w12.y
         + textureLod(uDye, vec2(d.x, b.y), 0.0) * w3.x * w12.y
         + textureLod(uDye, vec2(b.x, d.y), 0.0) * w12.x * w3.y;
  }

  void main() {
    vec3 n    = uvToDir(vUv);

    /* Da dove arriva il gas: mezzo passo indietro, poi il passo intero */
    vec3 v    = textureLod(uWind, vUv, 0.0).xyz;
    vec3 mid  = normalize(n - v * uDt * 0.5);
    v         = textureLod(uWind, dirToUv(mid), 0.0).xyz;
    vec3 from = normalize(n - v * uDt);

    /* I pesi degli angoli mancanti valgono poco: si normalizza sul totale */
    vec4  old = sharpRead(dirToUv(from));
    vec2  f   = fract(dirToUv(from) * uDyeSize - 0.5);
    vec2  w0  = f * (-0.5 + f * (1.0 - 0.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);
    vec2  w12 = 1.0 - w0 - w3;
    old /= w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;

    /* La lettura nitida può sforare e lasciare righe parallele sui bordi:
       il risultato resta tra il minimo e il massimo dei quattro vicini */
    vec2 c = (floor(dirToUv(from) * uDyeSize - 0.5) + 0.5) / uDyeSize, px = 1.0 / uDyeSize;
    vec4 a = textureLod(uDye, c, 0.0),                    b = textureLod(uDye, c + vec2(px.x, 0.0), 0.0);
    vec4 d = textureLod(uDye, c + vec2(0.0, px.y), 0.0),  e = textureLod(uDye, c + px, 0.0);
    old = clamp(old, min(min(a, b), min(d, e)), max(max(a, b), max(d, e)));

    /* Primo passo: non c'è ancora nulla da trascinare, la materia nasce tutta insieme */
    gl_FragColor = clamp(evolve(old * (1.0 - uReset), n, vUv, mix(uDt, 1000.0, uReset)), 0.0, 1.0);
  }
`;

export class GasFlow {
  /**
   * matter:  GLSL con «vec4 evolve(vec4 old, vec3 n, vec2 uv, float dt)»: cosa nasce e
   *          cosa svanisce in dt secondi (al primo passo dt è enorme e old è vuoto)
   * storms:  [{ lat, lon, radius, spin, drift }] in gradi, raggi e rad/s, da 1 a 5;
   *          stormShape > 1 = più larghi che alti
   * profile: y (seno della latitudine) → corrente, circa -1…1 · jets: velocità (rad/s)
   * eddies:  forza della turbolenza
   */
  constructor({ texture, matter, storms, stormShape = 1.55, profile, jets = 0.06, eddies = 1,
                detail = 2048, quality = 'high' }) {
    const size = { ...(SIZES[quality] ?? SIZES.high) };
    size.dye = Math.min(size.dye, detail);
    this._budget  = BUDGET[quality] ?? BUDGET.high;
    this._step    = size.step;
    this._pending = Math.random() * FAR_STEP;      // pianeti sfasati: non lavorano tutti insieme
    this._warm    = 0;
    this._time    = 0;
    this._storms  = storms.map(s => ({ ...s, angle: THREE.MathUtils.degToRad(s.lon) }));
    this._pos     = new THREE.Vector3();

    const target = (w, mips) => new THREE.WebGLRenderTarget(w, w / 2, {
      type: THREE.HalfFloatType, format: THREE.RGBAFormat,
      wrapS: THREE.RepeatWrapping, wrapT: THREE.ClampToEdgeWrapping,
      magFilter: THREE.LinearFilter,
      minFilter: mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter,
      generateMipmaps: mips, anisotropy: mips ? 8 : 1, depthBuffer: false,
    });
    this._wind = target(size.wind, false);
    this._dye  = [target(size.dye, true), target(size.dye, true)];

    const shared = {
      uTime:      { value: 0 },
      uStorm:     { value: Array.from({ length: MAX_STORMS }, () => new THREE.Vector4(0, 1, 0, 1e-4)) },
      uStormSpin: { value: Array.from({ length: MAX_STORMS }, (_, i) =>
        new THREE.Vector2(storms[i]?.spin ?? 0, storms[i]?.drift ?? 0)) },
    };
    const pass = (uniforms, fragmentShader) => new THREE.ShaderMaterial({
      uniforms: { ...shared, ...uniforms }, vertexShader: QUAD_VERT, fragmentShader,
      depthTest: false, depthWrite: false,
    });
    this._shared  = shared;
    this._windMat = pass({
      uJets: { value: jets }, uEddies: { value: eddies }, uShape: { value: stormShape },
      uJetProfile: { value: Array.from({ length: JET_SAMPLES }, (_, i) => profile(i / (JET_SAMPLES - 1) * 2 - 1)) },
    }, WIND_FRAG);
    this._dyeMat  = pass({
      uDye: { value: null }, uWind: { value: this._wind.texture }, uTexture: { value: texture },
      uDyeSize: { value: new THREE.Vector2(size.dye, size.dye / 2) },
      uDt: { value: 0 }, uReset: { value: 1 },
    }, dyeFrag(STORMS_GLSL(storms.length, stormShape.toFixed(2)), matter));

    this._quad   = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this._windMat);
    this._quad.frustumCulled = false;
    this._scene  = new THREE.Scene().add(this._quad);
    this._camera = new THREE.Camera();
    this.uniform = { value: this._dye[0].texture };    // da collegare al materiale del pianeta
  }

  /* Durante il caricamento: così il primo passo non blocca la pagina */
  compile(renderer) {
    const jobs = [[this._windMat, this._wind], [this._dyeMat, this._dye[1]]].map(([material, target]) => {
      this._quad.material = material;
      renderer.setRenderTarget(target);
      return renderer.compileAsync(this._scene, this._camera);
    });
    renderer.setRenderTarget(null);
    return Promise.all(jobs);
  }

  /* Si aggiorna quando il pianeta sta per essere disegnato: fuori campo non costa nulla */
  attach(planet) {
    planet.mesh.onBeforeRender = (renderer, scene, camera) => {
      if (planet._ready) this._render(renderer, camera, planet.mesh);
    };
  }

  /* A ogni fotogramma, prima del disegno */
  advance(delta) {
    this._pending = Math.min(this._pending + delta, 0.1);
    budget = this._budget;
  }

  _render(renderer, camera, mesh) {
    const jobs = [];
    if (this._warm < WARMUP.steps) {
      while (budget > 0 && this._warm + jobs.length < WARMUP.steps) { jobs.push(WARMUP.dt); budget--; }
      if (!jobs.length) return;
      this._pending = 0;
    } else {
      const far = camera.position.distanceTo(mesh.getWorldPosition(this._pos)) > FAR;
      if (this._pending < (far ? FAR_STEP : this._step) * 0.9) return;
      jobs.push(this._pending);
      this._pending = 0;
    }

    const before = renderer.getRenderTarget();
    for (const dt of jobs) this._advanceOnce(renderer, dt);
    renderer.setRenderTarget(before);
    this.uniform.value = this._dye[0].texture;
  }

  _advanceOnce(renderer, dt) {
    this._time += dt;
    this._shared.uTime.value = this._time;
    this._storms.forEach((s, i) => {
      s.angle -= s.drift * dt;               // la longitudine qui cresce in senso opposto
      const lat = THREE.MathUtils.degToRad(s.lat);
      this._shared.uStorm.value[i].set(
        -Math.cos(s.angle) * Math.cos(lat), Math.sin(lat), Math.sin(s.angle) * Math.cos(lat), s.radius);
    });

    this._draw(renderer, this._windMat, this._wind);

    const u = this._dyeMat.uniforms;
    u.uDt.value    = dt;
    u.uReset.value = this._warm === 0 ? 1 : 0;
    u.uDye.value   = this._dye[0].texture;
    this._draw(renderer, this._dyeMat, this._dye[1]);
    this._dye.reverse();
    this._warm++;
  }

  _draw(renderer, material, target) {
    this._quad.material = material;
    renderer.setRenderTarget(target);
    renderer.render(this._scene, this._camera);
  }
}
