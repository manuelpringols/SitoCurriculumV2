import * as THREE from 'three';
import { NOISE_GLSL } from '../shaders/noise.js';

/**
 * AccretionFlow — la materia attorno alla singolarità, fuori dal disco.
 *
 * 1. Braci: una corrente di detriti che spiraleggia da lontano fino al bordo
 *           del disco. La luce di quelle dietro al buco nero gli gira attorno.
 * 2. Getti: due fasci di plasma lanciati lungo l'asse del disco.
 *
 * Unità di misura: il raggio della singolarità. L'asse arriva da fuori (axes),
 * condiviso con lo shader del disco.
 */
const COUNTS = { low: 2500, medium: 5500, high: 11000 };
const JET_LENGTH = 24;

export class AccretionFlow {
  constructor(radius, axes, quality = 'high') {
    this.group  = new THREE.Group();
    this._time  = { value: 0 };
    this._axis  = axes.uDiskN.value;
    this._toCam = new THREE.Vector3();
    this._buildEmbers(radius, axes, COUNTS[quality] ?? COUNTS.high);
    this._jets = [1, -1].map(side => this._buildJet(radius, axes, side));
  }

  _buildEmbers(radius, axes, n) {
    const seed = new Float32Array(n * 4), size = new Float32Array(n);
    const bell = () => (Math.random() + Math.random() + Math.random()) / 1.5 - 1;
    for (let i = 0; i < n; i++) {
      /* Due terzi in due correnti opposte, il resto sparso */
      const stream = Math.random() < 0.66;
      const angle  = stream ? (i % 2) * Math.PI + bell() * 0.55 : Math.random() * Math.PI * 2;
      seed.set([angle, Math.random(), bell(), Math.random()], i * 4);
      size[i] = 0.009 + Math.random() ** 5 * 0.034;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), radius * 15);

    const mat = new THREE.ShaderMaterial({
      uniforms: { ...axes, uTime: this._time, uRadius: { value: radius }, uPx: { value: 1 } },
      vertexShader: /* glsl */`
        attribute vec4  aSeed;               // angolo, fase, altezza, caso
        attribute float aSize;
        uniform vec3  uDiskX, uDiskY, uDiskN;
        uniform float uTime, uRadius, uPx;
        varying vec4 vColor;
        #define RS 0.60
        void main() {
          /* Cade accelerando: lenta e rada fuori, veloce e fitta sul bordo del disco */
          float life = fract(uTime / 34.0 + aSeed.y);
          float r    = mix(13.5, 5.6, pow(life, 1.35)) + (aSeed.w - 0.5) * 1.3 * (1.0 - life);
          float a    = aSeed.x - life * 2.6 - life * life * life * 4.6;
          vec3  p    = (uDiskX * cos(a) + uDiskY * sin(a)) * r
                     + uDiskN * aSeed.z * r * mix(0.085, 0.018, life);

          /* Chi sta dietro al buco nero si vede spostato all'esterno: la sua luce lo aggira */
          vec3  center = modelMatrix[3].xyz;
          vec3  eye    = (cameraPosition - center) / uRadius;
          float D      = length(eye);
          vec3  look   = -eye / D;
          float behind = dot(p, look);
          if (behind > 0.0) {
            vec3  off = p - look * behind;
            float s   = D / (D + behind);
            float b   = max(length(off) * s, 1e-3);
            off *= 0.5 * (b + sqrt(b * b + 8.0 * RS * behind * s)) / b;
            p = look * behind + off;
          }

          vec4  wp    = vec4(center + p * uRadius, 1.0);
          float dist  = distance(wp.xyz, cameraPosition);
          float px    = aSize * 2.0 * uRadius * uPx / max(dist, 1.0);
          float shown = clamp(px, 1.1, 4.5);
          float heat  = smoothstep(0.15, 1.0, life);
          float flick = 0.75 + 0.25 * sin(uTime * (2.0 + aSeed.w * 5.0) + aSeed.w * 90.0);
          vec3  col   = mix(vec3(0.50, 0.12, 0.05), vec3(1.0, 0.56, 0.20), heat);
          float alpha = smoothstep(0.0, 0.22, life) * (1.0 - smoothstep(0.90, 1.0, life));
          vColor = vec4(col * flick * (0.35 + heat * 0.60),
                        alpha * min(px * px / (shown * shown), 1.0) * smoothstep(50.0, 190.0, dist));
          gl_Position  = projectionMatrix * viewMatrix * wp;
          gl_PointSize = shown;
        }
      `,
      fragmentShader: /* glsl */`
        varying vec4 vColor;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          gl_FragColor = vec4(vColor.rgb, vColor.a * (1.0 - smoothstep(0.25, 1.0, d)));
        }
      `,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });

    const points = new THREE.Points(geo, mat);
    points.renderOrder = 1.2;
    const buf = new THREE.Vector2();
    points.onBeforeRender = (renderer, scene, camera) => {
      renderer.getDrawingBufferSize(buf);
      mat.uniforms.uPx.value = camera.projectionMatrix.elements[5] * buf.y * 0.5;
    };
    this.group.add(points);
  }

  /* Un foglio lungo l'asse, sempre girato verso chi guarda */
  _buildJet(radius, axes, side) {
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), radius * (JET_LENGTH + 2));
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...axes, uTime: this._time, uRadius: { value: radius }, uSide: { value: side } },
      defines: { LENGTH: JET_LENGTH.toFixed(1) },
      vertexShader: /* glsl */`
        uniform vec3  uDiskN;
        uniform float uRadius, uSide;
        varying vec2  vP;                    // in raggi: x di lato, y lungo il getto
        varying float vFace, vBoost, vDist;
        void main() {
          vec3 c    = modelMatrix[3].xyz;
          vec3 axis = uDiskN * uSide;
          vec3 view = normalize(cameraPosition - c);
          vec3 side = cross(axis, view);
          vFace  = length(side);
          side  /= max(vFace, 1e-3);
          /* Il getto che viene verso di noi è più luminoso di quello che si allontana */
          vBoost = 0.62 + 0.38 * dot(axis, view);
          vP = vec2((uv.x - 0.5) * 7.0, uv.y * LENGTH);
          vec3 wp = c + (side * vP.x + axis * vP.y) * uRadius;
          vDist = distance(wp, cameraPosition) / uRadius;
          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }
      `,
      fragmentShader: NOISE_GLSL + /* glsl */`
        uniform float uTime, uSide;
        varying vec2  vP;
        varying float vFace, vBoost, vDist;
        void main() {
          float x = vP.x, y = vP.y;
          float w = 0.045 + 0.085 * sqrt(y) + y * 0.020;
          float u = x / w;

          /* Nodi di plasma che corrono verso l'esterno */
          float knots = snoise(vec3(u * 0.35, y * 0.55 - uTime * 1.5, uSide * 5.0)) * 0.6
                      + snoise(vec3(u * 0.90, y * 1.60 - uTime * 2.6, uSide * 9.0)) * 0.4;
          /* Due filamenti avvolti dal campo magnetico */
          float turn = y * 1.15 - uTime * 1.9;
          float s1 = u - 0.85 * sin(turn), s2 = u + 0.85 * sin(turn);
          float coil = exp(-s1 * s1 * 14.0) * (0.55 + 0.45 * cos(turn))
                     + exp(-s2 * s2 * 14.0) * (0.55 - 0.45 * cos(turn));

          float core  = exp(-u * u * 9.0);
          float glow  = exp(-u * u * 0.45) * 0.13;
          float along = smoothstep(0.7, 2.6, y) * exp(-y * 0.12) * (1.0 - smoothstep(LENGTH * 0.6, LENGTH, y));
          float light = (core * max(0.30 + 0.75 * knots, 0.0) + glow + coil * 0.60) * along;

          vec3 col = mix(vec3(0.30, 0.55, 1.00), vec3(0.36, 0.10, 1.00), clamp(abs(u) * 0.55 + y / LENGTH * 0.9, 0.0, 1.0));
          light *= vBoost * smoothstep(0.08, 0.45, vFace) * smoothstep(0.8, 3.0, vDist)
                 * (1.0 - smoothstep(2.6, 3.5, abs(x)));
          gl_FragColor = vec4(col, max(light, 0.0) * 0.70);
        }
      `,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.userData.side = side;
    this.group.add(mesh);
    return mesh;
  }

  /* Il getto rivolto verso di noi passa davanti al disco, l'altro dietro */
  faceCamera(camera, center) {
    const near = Math.sign(this._toCam.copy(camera.position).sub(center).dot(this._axis)) || 1;
    this._jets.forEach(j => { j.renderOrder = j.userData.side === near ? 1.5 : 0.5; });
  }

  update(time) { this._time.value = time; }
}
