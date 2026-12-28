import * as THREE from 'three';

/**
 * Caricamento delle texture dei pianeti.
 *
 * Usa fetch invece di <img src>: i browser rimandano le immagini delle schede
 * in secondo piano, e i pianeti restavano neri. Se la rete inciampa riprova.
 * Ogni texture espone userData.ready, una Promise risolta quando è pronta.
 */
const pending = [];
let done = 0;
let notify = () => {};

const wait = ms => new Promise(r => setTimeout(r, ms));

async function fetchImage(url) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
      const local = URL.createObjectURL(await res.blob());
      try {
        return await new Promise((resolve, reject) => {
          const img = new Image();
          img.onload  = () => resolve(img);
          img.onerror = () => reject(new Error(`${url}: immagine non valida`));
          img.src = local;
        });
      } finally {
        URL.revokeObjectURL(local);
      }
    } catch (e) {
      if (attempt >= 3) throw e;
      await wait(800 * 2 ** attempt);
    }
  }
}

/* Tinta unita usata se un'immagine non arriva proprio: meglio di un pianeta nero */
function flatImage(color) {
  const c = document.createElement('canvas');
  c.width = c.height = 1;
  const g = c.getContext('2d');
  g.fillStyle = color;
  g.fillRect(0, 0, 1, 1);
  return c;
}

export function loadTexture(file, fallback = '#8a8078') {
  const tex = new THREE.Texture();
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;       // nitide anche verso il bordo; three.js la limita al massimo della GPU

  tex.userData.ready = fetchImage(`./textures/${file}`)
    .catch(e => {
      console.warn('[Texture]', String(e));
      return flatImage(fallback);
    })
    .then(img => {
      tex.image = img;
      tex.needsUpdate = true;
      done++;
      notify(done, pending.length);
    });

  pending.push(tex.userData.ready);
  return tex;
}

/* Risolta quando tutte le texture richieste finora sono arrivate */
export function texturesReady(onProgress = () => {}) {
  notify = onProgress;
  notify(done, pending.length);
  return Promise.all(pending);
}
