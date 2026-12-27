import * as THREE from 'three';

/**
 * Navigation — movimento libero ma confinato, sopra OrbitControls.
 *
 *   due dita            → ruota (come trascinare col clic)
 *   maiusc + due dita   → sposta (come trascinare col tasto destro)
 *   pizzico / rotellina → zoom verso il puntatore
 *
 * Il perno non è fisso sul sole: zoomando si sposta verso ciò che si punta,
 * allontanandosi torna da solo al centro del sistema. In ogni caso perno e
 * camera restano dentro LIMITS e fuori da sole e pianeti.
 */
const LIMITS = {
  pivotRadius: 1750,     // appena oltre l'orbita più esterna (1640)
  pivotHeight: 250,
  cameraRadius: 3800,    // le stelle partono da 5000
  sunRadius: 260,        // il sole ha raggio 200
  planetFactor: 1.8,     // distanza minima da un pianeta, in raggi
};
const HOME_DISTANCE = 1900;  // da qui in poi il perno è di nuovo sul sole
const MIN_DISTANCE = 120;

const PINCH_SPEED = 0.01;
const SMOOTHING = 18;        // più alto = più reattivo
const EDGE_SPRING = 9;       // rientro elastico quando si supera il confine
const HOME_SPEED = 5;        // rapidità del ritorno al centro
const GESTURE_GAP = 250;     // ms: entro questo intervallo è lo stesso gesto
const EPS = 1e-5;

export class Navigation {
  constructor(controls, camera, canvas, getPlanets) {
    this.controls = controls;
    this.camera = camera;
    this.canvas = canvas;
    this.getPlanets = getPlanets;

    controls.minDistance = MIN_DISTANCE;
    controls.maxDistance = LIMITS.cameraRadius;
    controls.maxTargetRadius = Infinity;   // i limiti del perno li gestiamo qui

    /* Movimento ancora da applicare, smaltito poco per volta in update() */
    this._theta = 0;
    this._phi = 0;
    this._zoom = 0;                        // logaritmo della scala
    this._home = 0;                        // quota di ritorno verso il sole (0…1)
    this._pan = new THREE.Vector2();
    this._cursor = new THREE.Vector2();    // puntatore in coordinate -1…1

    this._lastTime = -Infinity;
    this._lastIsPad = false;

    this._offset = new THREE.Vector3();
    this._anchor = new THREE.Vector3();
    this._v = new THREE.Vector3();
    this._w = new THREE.Vector3();
    this._spherical = new THREE.Spherical();
    this._plane = new THREE.Plane();
    this._ray = new THREE.Raycaster();

    /* In capture su window: arriva prima del listener di OrbitControls */
    window.addEventListener('wheel', e => this._onWheel(e), { capture: true, passive: false });
    this._setupSafariPinch();
  }

  /* ══════════════════ INPUT ══════════════════ */

  /**
   * I browser non dicono se un evento wheel viene da mouse o touchpad.
   * La rotellina va a scatti (wheelDelta multiplo di 120, un solo asse);
   * il touchpad manda valori piccoli e continui, anche in diagonale.
   */
  _isTouchpad(e) {
    if (e.deltaMode !== 0) return false;

    const sameGesture = e.timeStamp - this._lastTime < GESTURE_GAP;
    this._lastTime = e.timeStamp;
    if (sameGesture) return this._lastIsPad;

    const both = e.deltaX !== 0 && e.deltaY !== 0;
    const delta = e.deltaY || e.deltaX;
    const wheel = e.wheelDeltaY || e.wheelDeltaX || 0;
    const notched = wheel !== 0 && wheel % 120 === 0 && Math.abs(wheel + delta * 3) > 0.5;

    this._lastIsPad = both || !notched;
    return this._lastIsPad;
  }

  _setCursor(e) {
    this._cursor.set(
      (e.clientX / window.innerWidth) * 2 - 1,
      -(e.clientY / window.innerHeight) * 2 + 1
    );
  }

  _onWheel(e) {
    if (e.target !== this.canvas) return;

    /* Blocca anche lo zoom della pagina e lo swipe "indietro" del browser */
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!this.controls.enabled) return;

    if (e.ctrlKey) {
      /* Chrome, Edge, Opera, Firefox: il pizzico arriva come wheel + ctrl */
      this._setCursor(e);
      this._zoom += THREE.MathUtils.clamp(e.deltaY, -50, 50) * PINCH_SPEED;
    } else if (this._isTouchpad(e)) {
      if (e.shiftKey) {
        this._pan.x += e.deltaX;
        this._pan.y += e.deltaY;
        this._pan.clampLength(0, 600);
      } else {
        const k = 2 * Math.PI / this.canvas.clientHeight;   // stessa velocità del trascinamento
        this._theta += e.deltaX * k;
        this._phi += e.deltaY * k;
      }
    } else {
      /* Rotellina: ogni browser usa unità diverse, conta soprattutto il verso */
      const d = e.deltaY || e.deltaX;
      const step = e.deltaMode === 0
        ? THREE.MathUtils.clamp(Math.abs(d) * 0.001, 0.04, 0.14)
        : 0.08;
      this._setCursor(e);
      this._zoom += Math.sign(d) * step;
    }
  }

  /* Safari su Mac: il pizzico arriva come eventi gesture* */
  _setupSafariPinch() {
    if (!('GestureEvent' in window) || navigator.maxTouchPoints > 0) return;
    let last = 1;
    const on = (type, fn) => this.canvas.addEventListener(type, e => { e.preventDefault(); fn(e); }, { passive: false });
    on('gesturestart', () => { last = 1; });
    on('gesturechange', e => {
      if (this.controls.enabled && e.scale > 0) {
        this._setCursor(e);
        this._zoom -= Math.log(e.scale / last);
      }
      last = e.scale || last;
    });
    on('gestureend', () => { });
  }

  /* ══════════════════ MOVIMENTO ══════════════════ */

  /* Da chiamare a ogni frame in navigazione libera, prima di controls.update() */
  update(delta) {
    const f = 1 - Math.exp(-SMOOTHING * delta);

    if (Math.abs(this._theta) + Math.abs(this._phi) > EPS) {
      this._rotate(this._theta * f, this._phi * f);
      this._theta *= 1 - f;
      this._phi *= 1 - f;
    }
    if (this._pan.lengthSq() > EPS) {
      this._translate(this._pan.x * f, this._pan.y * f);
      this._pan.multiplyScalar(1 - f);
    }
    if (Math.abs(this._zoom) > EPS) {
      this._zoomBy(Math.exp(this._zoom * f));
      this._zoom *= 1 - f;
    }

    if (this._home > 0.001) {
      /* Ritorno graduale: perno e camera scorrono insieme */
      const step = this._home * (1 - Math.exp(-HOME_SPEED * delta));
      const move = this._v.copy(this.controls.target).multiplyScalar(-step);
      this.controls.target.add(move);
      this.camera.position.add(move);
      this._home = 1 - (1 - this._home) / (1 - step);
    }

    this._confine(1 - Math.exp(-EDGE_SPRING * delta));
  }

  /* Scarta i movimenti in sospeso (zoom su un pianeta, ritorno alla vista iniziale) */
  stop() {
    this._theta = this._phi = this._zoom = this._home = 0;
    this._pan.set(0, 0);
  }

  _rotate(dTheta, dPhi) {
    const c = this.controls;
    const s = this._spherical.setFromVector3(this._offset.subVectors(this.camera.position, c.target));
    s.theta += dTheta;
    s.phi = THREE.MathUtils.clamp(s.phi + dPhi, c.minPolarAngle, c.maxPolarAngle);
    this.camera.position.copy(c.target).add(this._offset.setFromSpherical(s));
  }

  /* Sposta perno e camera insieme sul piano delle orbite */
  _translate(dx, dy) {
    const { target } = this.controls;
    const dist = this.camera.position.distanceTo(target);
    const k = 2 * dist * Math.tan(this.camera.fov * Math.PI / 360) / this.canvas.clientHeight;

    const right = this._v.setFromMatrixColumn(this.camera.matrix, 0).setY(0).normalize();
    const back = this._w.crossVectors(right, this.camera.up);
    const move = this._offset.copy(right).multiplyScalar(dx * k).addScaledVector(back, dy * k);

    /* Contro il confine ci si ferma: camera e perno fanno solo la parte ammessa */
    const before = this._anchor.copy(target);
    this._limitPivot(target.add(move), dist);
    this.camera.position.add(move.subVectors(target, before));
  }

  /* Riporta il perno nei limiti. Più si è lontani, più è trattenuto vicino al sole */
  _limitPivot(p, dist) {
    const max = LIMITS.pivotRadius
      * THREE.MathUtils.clamp((2 * HOME_DISTANCE - dist) / HOME_DISTANCE, 0, 1);
    const flat = Math.hypot(p.x, p.z);
    if (flat > max) {
      p.x *= max / flat;
      p.z *= max / flat;
    }
    p.y = THREE.MathUtils.clamp(p.y, -LIMITS.pivotHeight, LIMITS.pivotHeight);
    return p;
  }

  _zoomBy(scale) {
    const { target } = this.controls;
    const pos = this.camera.position;
    const dist = pos.distanceTo(target);
    const next = THREE.MathUtils.clamp(dist * scale, MIN_DISTANCE, LIMITS.cameraRadius);
    const k = next / dist;

    if (k < 1) {
      /* Avvicinandosi: il punto sotto il puntatore resta fermo sullo schermo */
      this._home = 0;
      this._findAnchor();
      pos.sub(this._anchor).multiplyScalar(k).add(this._anchor);
      target.sub(this._anchor).multiplyScalar(k).add(this._anchor);
    } else if (k > 1) {
      /* Allontanandosi: prenota il ritorno del perno al sole, completo a HOME_DISTANCE */
      pos.sub(target).multiplyScalar(k).add(target);
      const part = Math.min((next - dist) / Math.max(HOME_DISTANCE - dist, 300), 0.999);
      this._home = Math.min(1 - (1 - this._home) * (1 - part), 0.999);
    }
  }

  /* Cosa c'è sotto il puntatore: un pianeta, il sole o il punto alla distanza del perno */
  _findAnchor() {
    this.camera.updateMatrixWorld();
    this._ray.setFromCamera(this._cursor, this.camera);
    const { ray } = this._ray;

    let best = Infinity;
    const test = (center, radius) => {
      const along = this._v.subVectors(center, ray.origin).dot(ray.direction);
      if (along > 0 && along < best && ray.distanceToPoint(center) < radius) {
        best = along;
        this._anchor.copy(center);
      }
    };
    test(this._w.set(0, 0, 0), 200);
    for (const p of this.getPlanets()) {
      const c = p.getWorldPosition();
      if (c.length() < LIMITS.pivotRadius) test(c, p.radius * 1.5);
    }
    if (best < Infinity) return;

    this.camera.getWorldDirection(this._v);
    this._plane.setFromNormalAndCoplanarPoint(this._v, this.controls.target);
    if (!ray.intersectPlane(this._plane, this._anchor)) this._anchor.copy(this.controls.target);
  }

  /* ══════════════════ CONFINI ══════════════════ */

  _confine(spring) {
    const { target } = this.controls;
    const pos = this.camera.position;

    /* Perno: rientro elastico, spostando anche la camera così non c'è strappo */
    const dist = pos.distanceTo(target);
    const fix = this._limitPivot(this._v.copy(target), dist).sub(target);
    if (fix.lengthSq() > EPS) {
      fix.multiplyScalar(spring);
      target.add(fix);
      pos.add(fix);
    }

    for (const p of this.getPlanets()) {
      this._pushOut(p.getWorldPosition(), p.radius * LIMITS.planetFactor);
    }
    this.keepOutOfSun();

    /* Bordo esterno: accorcia la distanza dal perno, senza ruotare la vista */
    if (pos.length() > LIMITS.cameraRadius) {
      const dir = this._v.subVectors(pos, target).normalize();
      const b = target.dot(dir);
      const reach = Math.sqrt(Math.max(0, b * b - target.lengthSq() + LIMITS.cameraRadius ** 2)) - b;
      pos.copy(target).addScaledVector(dir, reach);
    }
  }

  keepOutOfSun() {
    this._pushOut(this._w.set(0, 0, 0), LIMITS.sunRadius);
  }

  _pushOut(center, radius) {
    const pos = this.camera.position;
    const d = pos.distanceTo(center);
    if (d >= radius) return;
    if (d < 1e-3) pos.set(center.x, center.y + radius, center.z);
    else pos.sub(center).multiplyScalar(radius / d).add(center);
  }
}
