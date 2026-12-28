import * as THREE from 'three';
import { Planet }      from './Planet.js';
import { loadTexture } from '../utils/textures.js';
import { NOISE_GLSL }  from '../shaders/noise.js';
import { PLANET_VERT, PLANET_LIGHT } from '../shaders/chunks.js';
import { RingDebris, DEBRIS_GLSL } from './RingDebris.js';

/* Anelli, in raggi del pianeta: usati sia dalla geometria sia dalle ombre */
const RING_IN = 1.20;
const RING_OUT = 2.50;
const RING_DEFS = `
#define RING_IN ${RING_IN.toFixed(2)}
#define RING_OUT ${RING_OUT.toFixed(2)}
`;

/**
 * Saturn — Istruzione
 */
export class Saturn extends Planet {
  constructor(scene, options = {}) {

    options._texBody = loadTexture('2k_saturn.webp');

    options._texRing = loadTexture('2k_saturn_ring_alpha.png', 'transparent');

    super(scene, {
      ...options,
      atmosphereColor:     0xffdda0,
      atmosphereIntensity: 0.22,   // era 0.45
      atmospherePower:     3.0,
      atmosphereScale:     1.05,
      axialTilt:           27 * Math.PI / 180,
    });

    /* Gli anelli hanno la stessa inclinazione ma non la rotazione del corpo:
       ogni frammento segue la sua orbita */
    this.ringGroup = new THREE.Group();
    this.ringGroup.rotation.z = this.axialTilt;
    this.bodyGroup.add(this.ringGroup);
    this._buildRings();
  }

  /* ── Corpo ── */
  _buildBody() {
    const geo = new THREE.SphereGeometry(this.radius, this.segments, this.segments);

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime:         { value: 0 },
        uSunDirection: { value: new THREE.Vector3(1, 0, 0) },
        uTexture:      { value: this.options?._texBody ?? null },
        uRingTex:      { value: this.options?._texRing ?? null },
        uRingNormal:   { value: new THREE.Vector3(0, 1, 0) },
      },
      vertexShader: PLANET_VERT,
      fragmentShader: NOISE_GLSL + PLANET_LIGHT + RING_DEFS + /* glsl */`
        uniform float     uTime;
        uniform vec3      uSunDirection;
        uniform sampler2D uTexture;
        uniform sampler2D uRingTex;
        uniform vec3      uRingNormal;
        varying vec3 vWorldNormal;
        varying vec3 vLocalPosition;
        varying vec3 vViewDir;
        varying vec2 vUv;

        void main() {
          vec3 surface = texture2D(uTexture, vUv).rgb;

          vec3  N2  = normalize(vLocalPosition);
          float lat = N2.y;
          /* Fasce più leggibili e meno luce: prima il lato giorno era bruciato */
          surface  = pow(surface, vec3(1.45, 1.55, 1.70)) * vec3(0.92, 0.88, 0.84);
          float lanes = fbm(vec3(N2.x * 1.6, lat * 30.0, N2.z * 1.6) + uTime * 0.008);
          surface *= 1.0 + lanes * 0.20;

          float polarHex = smoothstep(0.85, 0.92, abs(lat));
          surface = mix(surface, vec3(0.55, 0.45, 0.25), polarHex * 0.5);

          vec3  Nw       = normalize(vWorldNormal);

          /* Ombra degli anelli: dal punto verso il sole, dove buca il piano anelli? */
          float sun  = 1.0;
          float nl   = dot(uSunDirection, uRingNormal);
          float t    = -dot(Nw, uRingNormal) / (abs(nl) < 1e-3 ? 1e-3 : nl);
          float rr   = length(Nw + uSunDirection * t);            // in raggi del pianeta
          float ruv  = (rr - RING_IN) / (RING_OUT - RING_IN);
          float ring = textureLod(uRingTex, vec2(clamp(ruv, 0.0, 1.0), 0.5), 2.0).a;
          float in01 = smoothstep(0.0, 0.03, ruv) * (1.0 - smoothstep(0.97, 1.0, ruv));
          sun -= ring * in01 * smoothstep(0.0, 0.05, t) * 0.80;

          vec3 color = lightPlanet(surface, surface * 0.17, Nw, normalize(vViewDir),
            uSunDirection, vec3(1.0, 0.80, 0.50), 0.6, 0.60, sun);

          gl_FragColor = vec4(color, 1.0);
        }
      `,
    });

    if (this.options?._texBody)
      this.material.uniforms.uTexture.value = this.options._texBody;
    if (this.options?._texRing)
      this.material.uniforms.uRingTex.value = this.options._texRing;

    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.name = this.name;
    this.spinGroup.add(this.mesh);
  }

  /* ── Anelli con texture reale ── */
  _buildRings() {
    const innerR = this.radius * RING_IN;
    const outerR = this.radius * RING_OUT;

    const geo = new THREE.RingGeometry(innerR, outerR, 256, 4);

    const pos = geo.attributes.position;
    const uv  = geo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const r = Math.sqrt(x * x + y * y);
      const t = (r - innerR) / (outerR - innerR);
      uv.setXY(i, t, 0.5);
    }
    uv.needsUpdate = true;

    this.ringMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uTexture:      { value: this.options?._texRing ?? null },
        uSunDirection: { value: new THREE.Vector3(1, 0, 0) },
        uCenter:       { value: new THREE.Vector3() },
        uRadius:       { value: this.radius },
        uRingNormal:   { value: new THREE.Vector3(0, 1, 0) },
        uTime:         { value: 0 },
      },
      vertexShader: /* glsl */`
        varying vec2 vUv;
        varying vec2 vRing;
        varying vec3 vWorldPos;
        void main() {
          vUv = uv;
          vRing = position.xy;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: RING_DEFS + DEBRIS_GLSL + /* glsl */`
        uniform float     uTime;
        uniform sampler2D uTexture;
        uniform vec3      uSunDirection;
        uniform vec3      uCenter;
        uniform float     uRadius;
        uniform vec3      uRingNormal;
        varying vec2 vUv;
        varying vec2 vRing;
        varying vec3 vWorldPos;

        float hash(vec2 p) {
          vec3 q = fract(vec3(p.xyx) * 0.1031);
          q += dot(q, q.yzx + 33.33);
          return fract((q.x + q.y) * q.z);
        }

        /* Grumi di materia: l'anello è diviso in corsie sottili, ognuna scorre
           alla velocità della sua orbita. lanes = corsie, len = grumi per giro */
        float clumps(float t, float ang, float lanes, float len) {
          float lane = t * lanes;
          float id   = floor(lane);
          float r    = mix(RING_IN, RING_OUT, (id + 0.5) / lanes);
          float a    = fract((ang + uTime * orbitRate(r)) / 6.2831853 + hash(vec2(id, 7.0))) * len;
          float i    = floor(a);
          float n    = mix(hash(vec2(i, id)), hash(vec2(mod(i + 1.0, len), id)), smoothstep(0.0, 1.0, a - i));
          /* Sfuma verso i bordi della corsia: si legge un filo, non un mattoncino */
          float e = abs(fract(lane) - 0.5) * 2.0;
          n = mix(0.5, n, 1.0 - e * e * e);
          /* Quando la corsia è più fine di un pixel torna alla media: niente sfarfallio */
          return mix(n, 0.5, smoothstep(0.35, 1.0, fwidth(t) * lanes));
        }

        void main() {
          vec4 ring = texture2D(uTexture, vUv);

          /* Lato illuminato pieno; dall'altro la luce filtra tra i granelli */
          vec3  V     = normalize(cameraPosition - vWorldPos);
          float sameSide = smoothstep(-0.08, 0.08,
            dot(uSunDirection, uRingNormal) * dot(V, uRingNormal));
          float through = pow(max(dot(-V, uSunDirection), 0.0), 6.0);
          float light   = mix(0.50, 0.88, sameSide) + through * 0.55;

          float shadow = planetShadow(vWorldPos, uCenter, uSunDirection, uRadius);

          vec3  color = ring.rgb * vec3(1.0, 0.95, 0.87) * light * (1.0 - shadow * 0.94);
          float alpha = ring.a;

          /* Da vicino il velo si sgrana, e nelle fasce rocciose si dirada: lì
             la materia la fanno i sassi e la polvere di RingDebris */
          float near  = nearness(distance(cameraPosition, vWorldPos));
          float ang   = atan(vRing.y, vRing.x);
          float grain = clumps(vUv.x, ang, 190.0, 420.0) * 0.40 + clumps(vUv.x, ang, 470.0, 1100.0) * 0.32
                      + clumps(vUv.x, ang, 1300.0, 3600.0) * 0.28;
          color *= mix(1.0, 0.66 + grain * 0.68, near);
          alpha *= mix(1.0, 0.70 + grain * 0.45, near) * (1.0 - rockBand(vUv.x) * near * 0.62);

          if (alpha < 0.01) discard;
          gl_FragColor = vec4(color, alpha);
        }
      `,
      transparent: true,
      side:        THREE.DoubleSide,
      depthWrite:  false,
    });

    if (this.options?._texRing)
      this.ringMaterial.uniforms.uTexture.value = this.options._texRing;

    this.ringMesh = new THREE.Mesh(geo, this.ringMaterial);
    this.ringMesh.rotation.x  = Math.PI / 2;
    this.ringMesh.renderOrder = 2;
    this.ringGroup.add(this.ringMesh);

    const { uSunDirection, uCenter, uRadius } = this.ringMaterial.uniforms;
    this.debris = new RingDebris({
      radius: this.radius, inner: innerR, outer: outerR,
      quality: this.options.quality,
      shared: { uSunDirection, uCenter, uRadius },
    });
    this.ringGroup.add(this.debris.group);
    this.ringMesh.onBeforeRender = (renderer, scene, camera) => this.debris.prepare(renderer, camera);
  }

  _onUpdate(time) {
    this.ringMaterial.uniforms.uTime.value = time;
    this.debris.update(time);
  }

  updateSunDirection(sunWorldPos) {
    super.updateSunDirection(sunWorldPos);
    if (!this.ringMaterial) return;

    const u = this.ringMaterial.uniforms;
    u.uSunDirection.value.copy(this.material.uniforms.uSunDirection.value);
    this.mesh.getWorldPosition(u.uCenter.value);
    u.uRadius.value = this.radius * this.bodyGroup.scale.x;
    u.uRingNormal.value.setFromMatrixColumn(this.spinGroup.matrixWorld, 1).normalize();
    this.material.uniforms.uRingNormal.value.copy(u.uRingNormal.value);
  }
}