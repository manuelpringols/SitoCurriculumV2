import * as THREE from 'three';
import { NOISE_GLSL } from '../shaders/noise.js';
import { ORDER_LENS } from '../scene/layers.js';
import { AccretionFlow } from './AccretionFlow.js';

/**
 * Singularity — buco nero con lensing gravitazionale.
 *
 * 1. Black hole      — ombra, disco di accrescimento e anello di fotoni,
 *                      ottenuti seguendo la luce nello spazio curvo
 * 2. Outer halo      — alone viola con onde gravitazionali
 * 3. Spacetime lens  — piega la luce di ciò che sta dietro (stelle, nebulose)
 * 4. Accretion flow  — braci che cadono verso il disco e getti dai poli
 */
const DISK_TILT = Math.PI * 0.28;

export class Singularity {
    constructor(scene, opts = {}) {
        this.scene = scene;
        this.radius = opts.radius ?? 28;
        this.quality = opts.quality ?? 'high';
        this.rotSpeed = opts.rotSpeed ?? 0.03;
        this.sectionKey = opts.sectionKey ?? 'singularity';
        this.atmosphereColor = 0x9900ff;

        this._scaleTarget = 1.0;
        this._scaleCurrent = 1.0;
        this._shaderMats = [];

        this.bodyGroup = new THREE.Group();
        this.scene.add(this.bodyGroup);

        const pos = opts.fixedPosition ?? new THREE.Vector3(3400, 650, -2600);
        this.bodyGroup.position.copy(pos);

        this._buildOuterHalo();
        this._buildBlackHole();
        this._buildSpacetimeLens();
        const { uDiskX, uDiskY, uDiskN } = this._holeMat.uniforms;
        this.flowAround = new AccretionFlow(this.radius, { uDiskX, uDiskY, uDiskN }, this.quality);
        this.bodyGroup.add(this.flowAround.group);
        this._buildHitbox();

        this.mesh = this._hitboxMesh; 
        this.mesh.userData.sectionKey = this.sectionKey;
        this.mesh.userData.planetRef = this;
    }

    _buildHitbox() {
        // Sfera invisibile più grande, rilevata dal raycaster ma non renderizzata
        const geo = new THREE.SphereGeometry(this.radius * 2.8, 16, 16);
        const mat = new THREE.MeshBasicMaterial({
            colorWrite: false,  // non scrive sul colore
            depthWrite: false,  // non scrive sul depth buffer
        });
        this._hitboxMesh = new THREE.Mesh(geo, mat);
        this.bodyGroup.add(this._hitboxMesh);
    }

    /* ── 1. Black hole ──
       Per ogni pixel si segue il raggio di luce all'indietro, dalla camera verso
       il buco nero, curvandolo con la geodetica di Schwarzschild:
           a = -1.5 · rs · h² · x / r⁵
       Se cade sotto l'orizzonte il pixel è nero; ogni volta che attraversa il
       piano del disco ne raccoglie la luce. Così il retro del disco appare
       piegato sopra e sotto l'ombra. Unità di misura: il raggio (this.radius). */
    _buildBlackHole() {
        const mat = new THREE.ShaderMaterial({
            uniforms: {
                uTime: { value: 0 },
                uRadius: { value: this.radius },
                /* Assi del disco nel mondo: due sul piano, il terzo è la normale */
                uDiskX: { value: new THREE.Vector3(1, 0, 0) },
                uDiskY: { value: new THREE.Vector3(0, 1, 0) },
                uDiskN: { value: new THREE.Vector3(0, 0, 1) },
            },
            defines: { FINE: this.quality === 'high' ? 1 : 0 },
            vertexShader: /* glsl */`
        uniform float uRadius;
        varying vec3  vRay;
        varying vec3  vEye;
        #define BOUND 7.4
        void main() {
          vec3  center = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
          vec3  right  = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
          vec3  up     = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
          float dist   = distance(cameraPosition, center) / uRadius;

          /* Quad grande quanto la sagoma della sfera che contiene tutto */
          float k    = min(BOUND / dist, 0.94);
          float half_ = min(BOUND / sqrt(1.0 - k * k), dist * 3.0);
          vec3  wp   = center + (right * position.x + up * position.y) * half_ * uRadius;

          vRay = wp - cameraPosition;
          vEye = (cameraPosition - center) / uRadius;
          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }
      `,
            fragmentShader: NOISE_GLSL + /* glsl */`
        uniform float uTime;
        uniform vec3  uDiskX, uDiskY, uDiskN;
        varying vec3  vRay;
        varying vec3  vEye;

        #define BOUND  7.4
        #define RS     0.60          // raggio dell'orizzonte
        #define B_CRIT (2.598 * RS)  // sotto questo parametro d'impatto la luce cade
        #define DISK_IN  1.95
        #define DISK_OUT 6.8
        #define STEPS  64

        float gNear;                 // 1 = da vicino: solo lì servono i dettagli più fini

        /* Filamenti di plasma trascinati dalla rotazione */
        float plasma(vec2 q, float r, float v, float t) {
          float ang = mix(2.6, 0.45, sqrt(v)) * t;
          float c = cos(ang), s = sin(ang);
          vec2  d = vec2(q.x * c - q.y * s, q.x * s + q.y * c) / r;
          float a = sin(d.x * 7.0 + v * 26.0 + sin(d.y * 5.0) * 1.4) * 0.5 + 0.5;
          float b = sin(d.y * 11.0 - v * 47.0 + a * 2.2)             * 0.5 + 0.5;
          float f = sin((d.x + d.y) * 6.0 + v * 92.0 + b * 1.5)      * 0.5 + 0.5;
          /* Solchi concentrici sottili, come nei vecchi anelli: danno nitidezza da vicino */
          float g = sin(v * 210.0 + a * 3.0) * sin(v * 133.0 - b * 2.0) * 0.5 + 0.5;
          float base = a * 0.34 + b * 0.28 + f * 0.18 + g * 0.20;
          if (gNear < 0.01) return base;

          /* Da vicino il plasma si risolve in fili sottili, con solchi scuri in mezzo */
          #if FINE
          float n1 = snoise(vec3(d * 2.4, v * 30.0));
          float n2 = snoise(vec3(d * 4.6, v * 105.0 + n1 * 1.8));
          float n3 = snoise(vec3(d * 9.0, v * 290.0 + n2 * 1.3));
          float wire = pow(1.0 - abs(n2), 4.0) * 0.55 + pow(1.0 - abs(n3), 3.0) * 0.30;
          #else
          float n1 = a - 0.5;                 // telefoni: un solo strato di fili
          float wire = pow(1.0 - abs(snoise(vec3(d * 4.6, v * 105.0 + n1 * 2.4))), 4.0) * 0.75;
          #endif
          return mix(base, clamp(base * (0.80 + n1 * 0.30) + wire * 0.52 - 0.10, 0.0, 1.25), gNear);
        }

        /* Bolle incandescenti: nascono nel disco, orbitano e si stirano in una scia */
        float hotSpots(float r, float ang) {
          float sum = 0.0;
          for (int i = 0; i < 4; i++) {
            float fi   = float(i);
            float at   = 2.45 + fi * 0.85;
            float dr   = r - at;
            if (abs(dr) > 0.6) continue;
            float beat = uTime / (13.0 + fi * 4.0) + fi * 0.31;
            float age  = fract(beat);
            float spin = mix(2.6, 0.45, sqrt((at - DISK_IN) / (DISK_OUT - DISK_IN)));
            float da   = mod(ang + spin * uTime + floor(beat) * 2.4 + fi * 1.7 + 3.14159, 6.28318) - 3.14159;
            float body = da < 0.0 ? exp(-da * da * 190.0) : exp(-da * (2.2 + 3.0 * (1.0 - age)));
            float slim = 34.0 + 90.0 * clamp(da, 0.0, 1.0);
            sum += body * exp(-dr * dr * slim) * smoothstep(0.0, 0.12, age) * (1.0 - smoothstep(0.55, 1.0, age));
          }
          return sum;
        }

        vec3 diskColor(float v) {
          vec3 col = mix(vec3(1.00, 0.90, 0.72), vec3(1.00, 0.50, 0.12), smoothstep(0.00, 0.28, v));
          col = mix(col, vec3(0.62, 0.12, 0.02), smoothstep(0.24, 0.66, v));
          return mix(col, vec3(0.16, 0.02, 0.01), smoothstep(0.60, 1.00, v));
        }

        /* Doppler: il lato che ruota verso di noi è più luminoso */
        float beaming(vec3 p, float r, vec3 dir) {
          vec3  vel  = cross(uDiskN, p / r) * -0.30 / sqrt(r / DISK_IN);
          float beam = 1.0 / (1.0 + dot(vel, dir));
          return beam * beam * beam;
        }

        /* Oltre l'ultima orbita stabile niente resta in piedi: fili di plasma che
           precipitano a spirale e si spengono avvicinandosi all'orizzonte */
        vec4 plunge(vec3 p, vec3 dir, float r) {
          float k = clamp((r - RS) / (DISK_IN - RS), 0.0, 1.0);
          float ang = atan(dot(p, uDiskY), dot(p, uDiskX));
          float s   = ang + 3.4 * log(r) + uTime * 2.3;
          vec2  c   = vec2(cos(s), sin(s));
          float n   = snoise(vec3(c * 2.6, r * 1.6 + uTime * 0.7));
          float str = pow(1.0 - abs(n), 7.0) * 0.8;
          #if FINE
          float m   = snoise(vec3(c * 6.5, r * 2.4 + uTime * 1.1));
          str += pow(1.0 - abs(m), 6.0) * 0.35;
          #endif
          str *= smoothstep(0.12, 0.80, k) * k * (1.0 - smoothstep(0.86, 1.0, k) * 0.85);
          return vec4(vec3(1.0, 0.66, 0.34) * beaming(p, r, dir) * sqrt(max(1.0 - RS / r, 0.0)) * 1.1, min(str, 1.0) * 0.55);
        }

        /* Quanta parte del tratto h0→h1 sta nello strato di gas spesso H (gaussiana integrata) */
        float slab(float h0, float h1, float H) {
          float dh = h1 - h0;
          if (abs(dh) < 1e-3) return exp(-h0 * h0 / (H * H));
          return 0.886 * H * (tanh(1.2 * h1 / H) - tanh(1.2 * h0 / H)) / dh;
        }

        /* Colore (rgb) e opacità (a) del disco nel punto p, visto lungo dir */
        vec4 disk(vec3 p, vec3 dir) {
          float r = length(p);
          float v = (r - DISK_IN) / (DISK_OUT - DISK_IN);
          if (v <= 0.0 || v >= 1.0) return vec4(0.0);
          vec2 q = vec2(dot(p, uDiskX), dot(p, uDiskY));

          /* Due copie sfasate che si danno il cambio: la rotazione è continua ma
             i filamenti non si avvolgono all'infinito fino a diventare rumore */
          const float T = 9.0;
          float t1 = mod(uTime, T), t2 = mod(uTime + T * 0.5, T);
          float w  = abs(t1 / T - 0.5) * 2.0;
          float pl = mix(plasma(q, r, v, t1 - T * 0.5), plasma(q, r, v, t2 - T * 0.5), w);

          /* Due bracci di densità, lenti e larghi, sotto i filamenti */
          float ang = atan(q.y, q.x);
          pl *= 1.0 + 0.20 * sin(2.0 * (ang + uTime * 0.32) - 7.0 * log(r));

          vec3 col = diskColor(v) * (0.12 + pl * pl * 1.75);
          float hot = hotSpots(r, ang);
          col += vec3(1.0, 0.80, 0.52) * hot * 0.85;
          col *= beaming(p, r, dir);

          /* Redshift: vicino all'orizzonte la luce fatica a uscire */
          col *= sqrt(max(1.0 - RS / r, 0.0)) * 1.15;

          float a = smoothstep(-0.01, 0.10, v) * smoothstep(1.0, 0.55, v);
          return vec4(col, a * min(0.62 + pl * 0.36 + hot * 0.3, 1.0));
        }

        void main() {
          vec3  dir = normalize(vRay);
          vec3  pos = vEye;
          float toward = dot(pos, dir);

          /* Fuori dalla sfera utile si salta direttamente al suo bordo */
          float r0 = length(pos);
          gNear = 1.0 - smoothstep(9.0, 26.0, r0);
          if (r0 > BOUND) {
            float disc = toward * toward - r0 * r0 + BOUND * BOUND;
            if (disc < 0.0 || toward > 0.0) discard;
            pos += dir * (-toward - sqrt(disc));
          }

          float h2 = dot(cross(pos, dir), cross(pos, dir));
          float rS = length(pos);
          float b  = sqrt(h2 / max(1.0 - RS * h2 / (rS * rS * rS), 1e-3));   // parametro d'impatto

          vec3  vel = dir;
          vec4  acc = vec4(0.0);              // luce raccolta, premoltiplicata
          float side = dot(pos, uDiskN);
          int   hits = 0;

          for (int i = 0; i < STEPS; i++) {
            float r  = length(pos);
            if (r < RS || acc.a > 0.985) break;
            if (r > BOUND * 1.01 && dot(pos, vel) > 0.0) break;

            float dt   = clamp((r - RS * 0.6) * 0.20, 0.035, 0.95);
            vec3  prev = pos;
            float r2   = r * r;
            vel += -1.5 * RS * h2 * pos / (r2 * r2 * r) * dt;
            pos += vel * dt;

            float now = dot(pos, uDiskN);

            /* Il disco ha uno spessore: gas tenue sopra e sotto, che di taglio si somma
               in una fascia luminosa */
            vec3  mid = (prev + pos) * 0.5;
            float rm  = length(mid);
            float vm  = (rm - DISK_IN) / (DISK_OUT - DISK_IN);
            if (vm > 0.0 && vm < 1.0) {
              float gas = slab(side, now, 0.035 + 0.022 * rm) * distance(prev, pos) * 0.20
                        * smoothstep(0.0, 0.10, vm) * smoothstep(1.0, 0.45, vm);
              acc.rgb += (1.0 - acc.a) * gas * (diskColor(vm) + vec3(0.10, 0.03, 0.0)) * 0.90 * beaming(mid, rm, normalize(vel));
              acc.a   += (1.0 - acc.a) * (1.0 - exp(-gas * 0.45));
            }

            if (now * side < 0.0) {
              vec3  at = mix(prev, pos, side / (side - now)), going = normalize(vel);
              float ra = length(at);
              vec4  d  = ra > DISK_IN ? disk(at, going) : plunge(at, going, max(ra, RS));
              /* La seconda immagine si comprime a ridosso dell'ombra: lì sfuma */
              if (hits == 1) d.a *= smoothstep(B_CRIT + 0.01, B_CRIT + 0.10, b);
              acc.rgb += (1.0 - acc.a) * d.a * d.rgb;
              acc.a   += (1.0 - acc.a) * d.a;
              /* Dalla terza immagine in poi il disco è più sottile di un pixel
                 (puntini seghettati): lì basta l'anello di fotoni qui sotto */
              if (++hits == 2) break;
              gNear = 0.0;                    // nella seconda immagine i fili fini sfarfallano
            }
            side = now;
          }

          /* Ombra: bordo calcolato, quindi netto e senza scalettature */
          float px     = max(fwidth(b), 1e-4);
          float inward = step(toward, 0.0);
          float shadow = (1.0 - smoothstep(B_CRIT - px, B_CRIT + px, b)) * inward;

          /* Anello di fotoni: luce che ha girato attorno al buco prima di uscire */
          float e    = max(b - B_CRIT, 0.0);
          float ring = (exp(-e * 42.0) * 0.95 + exp(-e * 9.0) * 0.16) * (1.0 - shadow) * inward;
          acc.rgb += (1.0 - acc.a) * vec3(1.0, 0.80, 0.55) * ring;

          /* Da vicino il disco riempie lo schermo: meno luce, o il bloom sbianca il nero */
          float expo = mix(0.40, 0.95, smoothstep(6.0, 60.0, r0));
          gl_FragColor = vec4(acc.rgb * expo, max(acc.a, shadow));
        }
      `,
            transparent: true,
            premultipliedAlpha: true,
            depthWrite: false,
        });
        this._shaderMats.push(mat);
        this._holeMat = mat;

        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
        mesh.frustumCulled = false;          // la dimensione la decide il vertex shader
        mesh.renderOrder = 1;                // sopra l'alone, così l'ombra resta nera
        mesh.onBeforeRender = (_r, _s, camera) =>
            this.flowAround.faceCamera(camera, this.bodyGroup.position);
        this.bodyGroup.add(mesh);
    }

    /* ── 2. Outer halo ── */
    _buildOuterHalo() {
        const geo = new THREE.SphereGeometry(this.radius * 5.5, 32, 32);
        const mat = new THREE.ShaderMaterial({
            uniforms: { uTime: { value: 0 } },
            vertexShader: /* glsl */`
        varying vec3 vNormal;
        varying vec3 vViewDir;
        void main() {
          vNormal  = normalize(normalMatrix * normal);
          vec4 mv  = modelViewMatrix * vec4(position, 1.0);
          vViewDir = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }
      `,
            fragmentShader: /* glsl */`
        uniform float uTime;
        varying vec3  vNormal;
        varying vec3  vViewDir;

        void main() {
          float ndv   = max(0.0, dot(vNormal, vViewDir));
          float t     = 1.0 - ndv;
          float pulse = 0.85 + 0.15 * sin(uTime * 0.40);

          /* Sfuma anche verso il bordo: un alone, non una palla di vetro */
          float rim  = smoothstep(0.0, 0.75, ndv);
          float halo = pow(t, 1.4) * 0.22 * rim;

          /* Onde gravitazionali che si propagano verso l'esterno */
          float wave = sin(pow(t, 0.55) * 9.0 - uTime * 0.85) * 0.5 + 0.5;
          wave      *= pow(t, 1.2) * 0.14 * rim;

          vec3 col = vec3(0.18, 0.0, 0.55) * pulse
                   + vec3(0.10, 0.0, 0.35) * wave;
          gl_FragColor = vec4(col, (halo + wave) * pulse);
        }
      `,
            transparent: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
            side: THREE.FrontSide,
        });
        this._shaderMats.push(mat);
        this.bodyGroup.add(new THREE.Mesh(geo, mat));
    }

    /* ── 3. Spacetime lens ──
       Un disco rivolto alla camera ridisegna il cielo già renderizzato,
       spostando ogni punto secondo l'equazione della lente gravitazionale:
           sorgente = r - rE² / r        (rE = raggio dell'anello di Einstein)
       Le stelle dietro si stirano in archi, dentro rE appaiono ribaltate.
       Si disegna dopo il cielo ma prima di sole e pianeti (vedi layers.js):
       così deforma solo lo sfondo e mai ciò che le passa davanti. */
    _buildSpacetimeLens() {
        const EINSTEIN = this.radius * 8;    // raggio dell'anello a media distanza
        const EXTENT = 3.2;                  // ampiezza della lente, in raggi di Einstein

        /* Conta solo per il culling: la dimensione vera la decide il vertex shader */
        const size = 900 * EXTENT * 2;
        const mat = new THREE.ShaderMaterial({
            uniforms: {
                uTime: { value: 0 },
                uSky: { value: null },
                uResolution: { value: new THREE.Vector2(1, 1) },
                uEinstein: { value: EINSTEIN },
            },
            defines: { EXTENT: EXTENT.toFixed(2) },
            vertexShader: /* glsl */`
        uniform float uEinstein;
        varying vec2  vPos;        // posizione sul disco, in raggi di Einstein
        varying vec2  vToUv;       // da raggi di Einstein a coordinate schermo
        varying vec2  vTanFov;
        void main() {
          vec4  center = viewMatrix * modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          float dist   = max(-center.z, 1.0);

          /* Da vicino l'anello si stringe attorno al buco nero, altrimenti
             riempirebbe lo schermo; da lontano si allarga per restare visibile */
          float rE = min(max(uEinstein, dist * 0.10), dist * 0.45);

          vPos  = (uv - 0.5) * 2.0 * EXTENT;
          vTanFov = 1.0 / vec2(projectionMatrix[0][0], projectionMatrix[1][1]);
          vToUv = vec2(projectionMatrix[0][0], projectionMatrix[1][1]) * 0.5 * rE / dist;
          center.xy  += vPos * rE;
          gl_Position = projectionMatrix * center;
        }
      `,
            fragmentShader: NOISE_GLSL + /* glsl */`
        uniform sampler2D uSky;
        uniform vec2      uResolution;
        uniform float     uTime;
        varying vec2 vPos;
        varying vec2 vToUv;
        varying vec2 vTanFov;

        float hash(vec3 p) {
          p = fract(p * vec3(0.1031, 0.1030, 0.0973));
          p += dot(p, p.yxz + 33.33);
          return fract((p.x + p.y) * p.z);
        }

        /* Stelle lontanissime, fisse sulla volta celeste (dir = direzione nel mondo) */
        vec3 farStars(vec3 dir, float cells, float size) {
          vec3  p  = dir * cells;
          vec3  id = floor(p);
          float h  = hash(id);
          if (h > 0.55) return vec3(0.0);
          vec3  at = 0.25 + 0.5 * vec3(hash(id + 17.0), hash(id + 41.0), hash(id + 73.0));
          float d  = length(p - id - at) / size;
          vec3  tint = mix(vec3(1.0, 0.80, 0.60), vec3(0.62, 0.78, 1.0), hash(id + 101.0));
          return tint * exp(-d * d) * (0.35 + 0.65 * h / 0.55);
        }

        void main() {
          float r = length(vPos);
          if (r > EXTENT) discard;
          r = max(r, 0.08);
          vec2 dir = vPos / r;

          /* La deviazione si spegne al bordo: nessuno stacco col cielo attorno */
          float fade = 1.0 - smoothstep(EXTENT * 0.45, EXTENT, r);
          float bend = fade / r;

          /* Increspature che si allontanano, come onde gravitazionali */
          bend += sin(r * 9.0 - uTime * 1.6) * 0.022 * fade * smoothstep(0.7, 1.3, r);

          /* Trascinamento: la rotazione del buco nero torce lo spazio vicino */
          float a = 0.35 * fade / (1.0 + r * r * r);
          vec2 twist = vec2(dir.x * cos(a) - dir.y * sin(a),
                            dir.x * sin(a) + dir.y * cos(a));

          /* Rifrazione: i tre colori piegano in modo leggermente diverso */
          vec2 here = gl_FragCoord.xy / uResolution;
          vec2 base = here - vPos * vToUv;
          vec3 sky;
          sky.r = texture2D(uSky, base + twist * (r - bend * 0.99) * vToUv).r;
          sky.g = texture2D(uSky, base + twist * (r - bend)         * vToUv).g;
          sky.b = texture2D(uSky, base + twist * (r - bend * 1.01) * vToUv).b;

          /* Il cielo dietro è troppo rado per leggere la curvatura: si aggiungono
             stelle fioche e un velo di nebulosa, piegati dalla stessa lente.
             Vicino a rE si stirano da soli in archi concentrici. */
          vec2 ndc = (base + twist * (r - bend) * vToUv) * 2.0 - 1.0;
          vec3 dir3 = normalize(vec3(ndc * vTanFov, -1.0) * mat3(viewMatrix));
          float show = (1.0 - smoothstep(1.1, EXTENT * 0.85, r)) * smoothstep(0.30, 0.75, r);

          vec3 extra = farStars(dir3, 60.0, 0.085) * 0.9
                     + farStars(dir3.zxy, 115.0, 0.11) * 0.55;
          float veil = snoise(dir3 * 11.0) * 0.6 + snoise(dir3 * 27.0) * 0.4;
          extra += mix(vec3(0.10, 0.035, 0.16), vec3(0.03, 0.09, 0.20), veil * 0.5 + 0.5)
                 * smoothstep(0.05, 0.9, veil) * 0.5;
          sky += extra * show;

          gl_FragColor = vec4(sky, 1.0);
        }
      `,
            depthWrite: false,
        });
        this._shaderMats.push(mat);

        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size), mat);
        mesh.renderOrder = ORDER_LENS;
        /* Chiamato solo se la lente è inquadrata: fuori vista non costa nulla */
        mesh.onBeforeRender = renderer => this._captureSky(renderer, mat);
        this.bodyGroup.add(mesh);
    }

    /* Copia quanto disegnato finora in una texture leggibile dalla lente */
    _captureSky(renderer, mat) {
        const target = renderer.getRenderTarget();
        if (!target) return;

        const { width, height } = target;
        let tex = mat.uniforms.uSky.value;
        if (!tex || tex.image.width !== width || tex.image.height !== height) {
            tex?.dispose();
            tex = new THREE.FramebufferTexture(width, height);
            tex.type = target.texture.type;
            tex.format = target.texture.format;
            tex.minFilter = tex.magFilter = THREE.LinearFilter;
            tex.wrapS = tex.wrapT = THREE.MirroredRepeatWrapping;   // ai bordi dello schermo
            mat.uniforms.uSky.value = tex;
            mat.uniforms.uResolution.value.set(width, height);
        }
        renderer.copyFramebufferToTexture(this._origin ??= new THREE.Vector2(), tex);
    }

    /* ── Interfaccia pianeta ── */
    getWorldPosition() {
        const v = new THREE.Vector3();
        this.bodyGroup.getWorldPosition(v);
        return v;
    }

    /* Distanza da cui il disco entra per intero nello schermo, anche in verticale */
    viewDistance(camera) {
        const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
        return this.radius * 7.2 / (tan * Math.min(camera.aspect, 1));
    }

    freezeOrbit() { }
    unfreezeOrbit() { }
    highlight(_on) { }
    updateSunDirection(_s) { }

    update(time, _delta) {
        this.bodyGroup.rotation.y = time * this.rotSpeed;

        /* Assi del disco: inclinato, poi trascinato dalla rotazione del gruppo */
        const { uDiskX, uDiskY, uDiskN } = this._holeMat.uniforms;
        this._diskMatrix ??= new THREE.Matrix4();
        this._diskEuler ??= new THREE.Euler(DISK_TILT, 0, 0, 'YXZ');
        this._diskEuler.y = this.bodyGroup.rotation.y;
        this._diskMatrix.makeRotationFromEuler(this._diskEuler)
            .extractBasis(uDiskX.value, uDiskY.value, uDiskN.value);

        this.flowAround.update(time);
        this._shaderMats.forEach(m => { m.uniforms.uTime.value = time; });
    }
}