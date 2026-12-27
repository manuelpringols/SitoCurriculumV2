/**
 * Ordine di disegno dello sfondo.
 *
 * Three.js disegna prima gli oggetti opachi, poi i trasparenti. Il cielo
 * (stelle, nebulose, Via Lattea) usa blending additivo ma è marcato
 * transparent: false, così finisce tra gli opachi e viene disegnato per primo:
 *   cielo → lente del buco nero (che lo deforma) → sole, pianeti, bagliori
 */
export const ORDER_SKY = -10;
export const ORDER_LENS = -5;
