/**
 * Chunk GLSL condivisi: vertex shader pianeti e atmosfera Fresnel.
 */

/* ─── Vertex shader pianeti ─── */
export const PLANET_VERT = /* glsl */`
  uniform vec3 uSunDirection;
  varying vec3 vAxis;        // asse di rotazione, nel mondo
  varying vec3 vSunLocal;    // direzione del sole, vista dal pianeta
  varying vec3 vWorldNormal;
  varying vec3 vWorldPosition;
  varying vec3 vLocalPosition;
  varying vec3 vViewDir;
  varying vec2 vUv;

  void main() {
    vUv             = uv;
    vLocalPosition  = position;

    vec4 worldPos   = modelMatrix * vec4(position, 1.0);
    vWorldPosition  = worldPos.xyz;
    vWorldNormal    = normalize(mat3(modelMatrix) * normal);
    vAxis           = normalize(mat3(modelMatrix) * vec3(0.0, 1.0, 0.0));
    vSunLocal       = normalize(uSunDirection * mat3(modelMatrix));

    vec4 mvPos      = viewMatrix * worldPos;
    vViewDir        = normalize(cameraPosition - vWorldPosition);

    gl_Position     = projectionMatrix * mvPos;
  }
`;

/* ─── Luce solare condivisa da tutti i pianeti con atmosfera ───
   surface: colore del suolo · night: colore del lato notte già pronto
   atm: colore atmosfera · limbPow/limbMin: scurimento al bordo
   sun: 1 = in piena luce, 0 = in ombra (anelli di Saturno)            */
export const PLANET_LIGHT = /* glsl */`
  vec3 lightPlanet(vec3 surface, vec3 night, vec3 N, vec3 V, vec3 L,
                   vec3 atm, float limbPow, float limbMin, float sun) {
    float ndl = dot(N, L);
    float ndv = clamp(dot(N, V), 0.0, 1.0);

    float dayMix = smoothstep(-0.14, 0.32, ndl) * sun;
    /* Sole basso = luce calda, che schiarisce salendo verso mezzogiorno */
    vec3  tint   = mix(vec3(1.0, 0.56, 0.30), vec3(1.0, 0.97, 0.91), smoothstep(-0.05, 0.42, ndl));
    vec3  day    = surface * tint * (0.13 + max(ndl, 0.0) * 0.69);
    vec3  color  = mix(night * vec3(0.85, 0.95, 1.20), day, dayMix);

    color *= mix(limbMin, 1.0, pow(ndv, limbPow));

    /* Velo d'atmosfera al bordo: solo dove arriva il sole, più forte in controluce */
    float fres    = pow(1.0 - ndv, 3.5);
    float forward = pow(max(dot(-V, L), 0.0), 5.0);
    color += atm * fres * smoothstep(-0.35, 0.45, ndl) * (0.30 + forward * 1.1);
    /* Filo di luce anche sul bordo in ombra: stacca il pianeta dal cielo nero */
    color += atm * fres * (1.0 - dayMix) * 0.10;

    return color;
  }
`;

/* ─── Rilievo ricavato dalla texture: chiaro = alto, scuro = basso ───
   Inclina la normale, così crateri e montagne prendono luce e ombra    */
export const PLANET_RELIEF = /* glsl */`
  varying vec3 vAxis;
  float reliefHeight(sampler2D tex, vec2 uv) {
    return sqrt(dot(texture2D(tex, uv).rgb, vec3(0.30, 0.59, 0.11)));
  }
  vec3 reliefNormal(sampler2D tex, vec2 uv, vec3 N, float amount) {
    vec2  e = vec2(1.5 / 2048.0, 1.5 / 1024.0);
    float dx = reliefHeight(tex, uv + vec2(e.x, 0.0)) - reliefHeight(tex, uv - vec2(e.x, 0.0));
    float dy = reliefHeight(tex, uv + vec2(0.0, e.y)) - reliefHeight(tex, uv - vec2(0.0, e.y));
    vec3  east  = cross(vAxis, N);
    float polar = length(east);                       // ai poli la texture è schiacciata
    east /= max(polar, 1e-3);
    vec3  north = cross(N, east);
    return normalize(N - (east * dx + north * dy) * amount * smoothstep(0.05, 0.45, polar));
  }
`;

/* ─── Vertex shader atmosfera (billboard centrato sul pianeta) ─── */
export const ATMOSPHERE_VERT = /* glsl */`
  uniform vec3 uSunDirection;
  varying vec2 vUv;
  varying vec3 vSunView;
  void main() {
    vUv = uv;
    /* Il billboard vive nello spazio camera: anche il sole va portato lì */
    vSunView = (viewMatrix * vec4(uSunDirection, 0.0)).xyz;

    /* Billboard always-facing-camera, rispetta la scala del bodyGroup */
    vec3 right   = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up      = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 wCenter = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    float scale  = length(vec3(modelMatrix[0][0], modelMatrix[1][0], modelMatrix[2][0]));
    vec3 wPos    = wCenter + right * position.x * scale + up * position.y * scale;
    gl_Position  = projectionMatrix * viewMatrix * vec4(wPos, 1.0);
  }
`;

export const ATMOSPHERE_FRAG = /* glsl */`
  uniform vec3  uColor;
  uniform float uIntensity;
  uniform float uPlanetFrac;
  varying vec2  vUv;
  varying vec3  vSunView;
  void main() {
    vec2  c = vUv - 0.5;
    float d = length(c) * 2.0;
    if (d > 1.0) discard;

    /* Massimo sul bordo del pianeta, poi si dissolve verso lo spazio */
    float h    = max(d - uPlanetFrac, 0.0) / (1.0 - uPlanetFrac);
    float glow = smoothstep(uPlanetFrac - 0.04, uPlanetFrac, d)
               * exp(-h * 5.0) * (1.0 - smoothstep(0.6, 1.0, h));

    /* Quanto sole riceve questo punto del bordo */
    vec3  S       = normalize(vSunView);
    float lit     = dot(c / max(length(c), 1e-4), S.xy);
    float day     = smoothstep(-0.25, 0.75, lit);
    float forward = pow(max(-S.z, 0.0), 3.0);      // sole dietro: anello acceso
    float light   = 0.05 + day + forward * 0.8;

    /* Tinta calda dove il giorno sfuma nella notte */
    vec3 col = mix(vec3(1.0, 0.45, 0.18), uColor, smoothstep(0.05, 0.65, day + forward * 0.5));

    gl_FragColor = vec4(col, glow * light * uIntensity * 0.75);
  }
`;
