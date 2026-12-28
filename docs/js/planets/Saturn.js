import * as THREE from 'three';
import { Planet }      from './Planet.js';
import { NOISE_GLSL }  from '../shaders/noise.js';
import { PLANET_VERT, PLANET_LIGHT } from '../shaders/chunks.js';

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
    const loader = new THREE.TextureLoader();

    options._texBody = loader.load('./textures/2k_saturn.jpg',
      t => { t.colorSpace = THREE.SRGBColorSpace; });

    options._texRing = loader.load('./textures/2k_saturn_ring_alpha.png',
      t => { t.colorSpace = THREE.SRGBColorSpace; });

    super(scene, {
      ...options,
      atmosphereColor:     0xffdda0,
      atmosphereIntensity: 0.22,   // era 0.45
      atmospherePower:     3.0,
      atmosphereScale:     1.05,
      axialTilt:           27 * Math.PI / 180,
    });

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

          vec3 color = lightPlanet(surface, surface * 0.07, Nw, normalize(vViewDir),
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
      },
      vertexShader: /* glsl */`
        varying vec2 vUv;
        varying vec3 vWorldPos;
        void main() {
          vUv = uv;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */`
        uniform sampler2D uTexture;
        uniform vec3      uSunDirection;
        uniform vec3      uCenter;
        uniform float     uRadius;
        uniform vec3      uRingNormal;
        varying vec2 vUv;
        varying vec3 vWorldPos;

        void main() {
          vec4 ring = texture2D(uTexture, vUv);

          /* Lato illuminato pieno; dall'altro la luce filtra tra i granelli */
          vec3  V     = normalize(cameraPosition - vWorldPos);
          float sameSide = smoothstep(-0.08, 0.08,
            dot(uSunDirection, uRingNormal) * dot(V, uRingNormal));
          float through = pow(max(dot(-V, uSunDirection), 0.0), 6.0);
          float light   = mix(0.50, 0.88, sameSide) + through * 0.55;

          /* Ombra del pianeta: distanza dalla retta punto → sole */
          vec3  rel    = vWorldPos - uCenter;
          float along  = dot(rel, uSunDirection);
          float dist   = length(rel - uSunDirection * along);
          float shadow = (1.0 - smoothstep(uRadius * 0.94, uRadius * 1.04, dist))
                       * step(along, 0.0);

          vec3  color = ring.rgb * vec3(1.0, 0.95, 0.87) * light * (1.0 - shadow * 0.94);
          float alpha = ring.a;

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
    this.spinGroup.add(this.ringMesh);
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