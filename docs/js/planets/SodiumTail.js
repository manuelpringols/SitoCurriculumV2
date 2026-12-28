import * as THREE from 'three';

/**
 * SodiumTail — la scia di Mercurio.
 * Il pianeta non ha aria, ma il sole gli strappa atomi di sodio dal suolo e
 * la luce li spinge via: ne nasce una coda da cometa, sempre opposta al sole.
 */
const COUNTS = { low: 2200, medium: 4500, high: 8000 };

export class SodiumTail {
  constructor(radius, quality = 'high') {
    const n = COUNTS[quality] ?? COUNTS.high;
    const seed = new Float32Array(n * 4), size = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const y = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, r = Math.sqrt(1 - y * y);
      seed.set([Math.cos(a) * r, y, Math.sin(a) * r, Math.random()], i * 4);
      size[i] = 0.18 + Math.random() ** 3 * 0.55;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), radius * 9);

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime:         { value: 0 },
        uSunDirection: { value: new THREE.Vector3(1, 0, 0) },
        uRadius:       { value: radius },
        uPx:           { value: 1 },
      },
      vertexShader: /* glsl */`
        attribute vec4  aSeed;               // punto di partenza, fase
        attribute float aSize;
        uniform vec3  uSunDirection;
        uniform float uTime, uRadius, uPx;
        varying vec4 vColor;
        void main() {
          float life = fract(uTime / 9.0 + aSeed.w);
          vec3  s    = aSeed.xyz;
          float side = dot(s, uSunDirection);
          if (side < 0.0) s -= 2.0 * side * uSunDirection;      // partono dal lato illuminato
          s = normalize(s + uSunDirection * 0.15);

          /* Prima si alzano dal suolo, poi la luce li trascina via accelerando */
          vec3 pos = s * uRadius * (1.0 + life * 0.75)
                   - uSunDirection * uRadius * 7.0 * life * life;
          vec4 wp  = vec4(modelMatrix[3].xyz + pos, 1.0);
          float dist  = distance(wp.xyz, cameraPosition);
          float px    = aSize * 2.0 * uPx / max(dist, 1.0);
          float shown = clamp(px, 1.2, 4.0);
          float fade  = smoothstep(0.12, 0.42, life) * pow(1.0 - life, 1.2);
          vColor = vec4(mix(vec3(1.0, 0.80, 0.42), vec3(1.0, 0.45, 0.13), life),
                        fade * min(px * px / (shown * shown), 1.0) * 0.60);
          gl_Position  = projectionMatrix * viewMatrix * wp;
          gl_PointSize = shown;
        }
      `,
      fragmentShader: /* glsl */`
        varying vec4 vColor;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          gl_FragColor = vec4(vColor.rgb, vColor.a * (1.0 - smoothstep(0.2, 1.0, d)));
        }
      `,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });

    this.points = new THREE.Points(geo, this.material);
    this.points.add(this._buildVeil(radius));

    const buf = new THREE.Vector2();
    this.points.onBeforeRender = (renderer, scene, camera) => {
      renderer.getDrawingBufferSize(buf);
      this.material.uniforms.uPx.value = camera.projectionMatrix.elements[5] * buf.y * 0.5;
    };
  }

  /* Il velo diffuso dentro cui viaggiano i granelli: un foglio sempre girato verso chi guarda */
  _buildVeil(radius) {
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), radius * 9);
    const mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
      uniforms: this.material.uniforms,
      vertexShader: /* glsl */`
        uniform vec3  uSunDirection;
        uniform float uRadius;
        varying vec2  vP;                    // in raggi: x lungo la coda, y di lato
        varying float vFace;
        void main() {
          vec3 c    = modelMatrix[3].xyz;
          vec3 view = normalize(cameraPosition - c);
          vec3 side = cross(uSunDirection, view);
          vFace = length(side);              // vista d'infilata il foglio non avrebbe senso
          side /= max(vFace, 1e-3);
          vP = vec2(mix(-1.6, 8.0, uv.x), (uv.y - 0.5) * 5.0);
          vec3 wp = c + (side * vP.y - uSunDirection * vP.x) * uRadius;
          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }
      `,
      fragmentShader: /* glsl */`
        varying vec2  vP;
        varying float vFace;
        void main() {
          float x = vP.x, w = 0.85 + max(x, 0.0) * 0.10;
          float across = exp(-vP.y * vP.y / (w * w) * 1.6);
          float along  = smoothstep(-1.5, 0.6, x) * exp(-max(x, 0.0) * 0.42) * (1.0 - smoothstep(5.0, 8.0, x));
          vec3  col    = mix(vec3(1.0, 0.66, 0.26), vec3(1.0, 0.36, 0.10), clamp(x / 6.0, 0.0, 1.0));
          float edge   = 1.0 - smoothstep(1.8, 2.5, abs(vP.y));
          gl_FragColor = vec4(col, across * along * edge * smoothstep(0.10, 0.55, vFace) * 0.20);
        }
      `,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    }));
    return mesh;
  }

  update(time, sun) {
    this.material.uniforms.uTime.value = time;
    this.material.uniforms.uSunDirection.value.copy(sun);
  }
}
