import * as THREE from 'three';

/**
 * Touchpad — gesti da portatile sopra OrbitControls.
 *   due dita  → ruota (come trascinare col clic)
 *   pizzico   → zoom
 * La rotellina del mouse non viene toccata: resta a OrbitControls (zoom).
 */
const PINCH_SPEED = 0.01;
const SMOOTHING = 18;        // più alto = più reattivo
const GESTURE_GAP = 250;     // ms: entro questo intervallo è lo stesso gesto

export class Touchpad {
  constructor(controls, camera, canvas) {
    this.controls = controls;
    this.camera = camera;
    this.canvas = canvas;

    this._theta = 0;          // rotazione ancora da applicare
    this._phi = 0;
    this._zoom = 0;           // logaritmo della scala ancora da applicare
    this._lastTime = -Infinity;
    this._lastIsPad = false;
    this._offset = new THREE.Vector3();
    this._spherical = new THREE.Spherical();

    /* In capture su window: arriva prima del listener di OrbitControls */
    window.addEventListener('wheel', e => this._onWheel(e), { capture: true, passive: false });
    this._setupSafariPinch();
  }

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

  _onWheel(e) {
    if (e.target !== this.canvas) return;

    const pinch = e.ctrlKey;          // Chrome, Edge, Opera, Firefox: pizzico = wheel + ctrl
    if (!pinch && !this._isTouchpad(e)) return;

    /* Blocca anche lo zoom della pagina e lo swipe "indietro" del browser */
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!this.controls.enabled) return;

    if (pinch) {
      this._zoom += THREE.MathUtils.clamp(e.deltaY, -50, 50) * PINCH_SPEED;
    } else {
      const k = 2 * Math.PI / this.canvas.clientHeight;   // stessa velocità del trascinamento
      this._theta += e.deltaX * k;
      this._phi += e.deltaY * k;
    }
  }

  /* Safari su Mac: il pizzico arriva come eventi gesture* */
  _setupSafariPinch() {
    if (!('GestureEvent' in window) || navigator.maxTouchPoints > 0) return;
    let last = 1;
    const on = (type, fn) => this.canvas.addEventListener(type, e => { e.preventDefault(); fn(e); }, { passive: false });
    on('gesturestart', () => { last = 1; });
    on('gesturechange', e => {
      if (this.controls.enabled && e.scale > 0) this._zoom -= Math.log(e.scale / last);
      last = e.scale || last;
    });
    on('gestureend', () => { });
  }

  /* Da chiamare a ogni frame, prima di controls.update() */
  update(delta) {
    if (!this.controls.enabled) {
      this._theta = this._phi = this._zoom = 0;
      return;
    }
    if (Math.abs(this._theta) + Math.abs(this._phi) + Math.abs(this._zoom) < 1e-5) return;

    const f = 1 - Math.exp(-SMOOTHING * delta);
    const c = this.controls;
    const s = this._spherical.setFromVector3(
      this._offset.subVectors(this.camera.position, c.target)
    );

    s.theta += this._theta * f;
    s.phi = THREE.MathUtils.clamp(s.phi + this._phi * f, c.minPolarAngle, c.maxPolarAngle);
    s.radius = THREE.MathUtils.clamp(s.radius * Math.exp(this._zoom * f), c.minDistance, c.maxDistance);
    this.camera.position.copy(c.target).add(this._offset.setFromSpherical(s));

    this._theta *= 1 - f;
    this._phi *= 1 - f;
    this._zoom *= 1 - f;
  }
}
