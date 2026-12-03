// Würfel: Erzeugen, Werfen, Flächen.
import { next, weighted, pick, int, chance } from '../core/rng.js';
// (pick wird für Materialien verwendet)
import { MARKS, LEAD_WEIGHT, maxLeadFaces } from './constants.js';

export function nextUid(run, prefix) {
  run.nextUid = (run.nextUid || 0) + 1;
  return `${prefix}${run.nextUid}`;
}

export function makeDie(run, sides = 6, opts = {}) {
  const faces = [];
  for (let v = 1; v <= sides; v++) faces.push({ v, mark: null });
  const die = { id: nextUid(run, 'd'), sides, faces, material: opts.material || null };
  if (opts.src) die.src = opts.src;
  return die;
}

/** Würfel, die gegen das Würfellimit zählen (Phantom und Talisman-Würfel nicht). */
export function countedDice(run) {
  return run.dice.filter((d) => d.material !== 'phantom' && !d.src).length;
}

/** Gewicht einer Fläche (Standard 1, Blei = LEAD_WEIGHT). */
export function faceWeight(face) {
  return face && Number.isFinite(face.weight) && face.weight > 0 ? face.weight : 1;
}
export const isLead = (face) => faceWeight(face) > 1;
export const leadCount = (die) => die.faces.filter(isLead).length;

export function faceWeights(die) {
  return die.faces.map(faceWeight);
}

/** Wahrscheinlichkeit (0..1), dass Fläche fi oben liegt. */
export function faceChance(die, fi) {
  const w = faceWeights(die);
  const total = w.reduce((a, b) => a + b, 0);
  return total > 0 ? w[fi] / total : 0;
}

/** Fläche fi mit Blei beschweren → Fehlertext | null (ändert nichts bei Fehler). */
export function leadError(die, fi) {
  const f = die.faces[fi];
  if (!f) return 'Fläche wählen';
  if (isLead(f)) return 'Diese Fläche ist schon aus Blei';
  const max = maxLeadFaces(die);
  if (leadCount(die) >= max) return `Höchstens ${max} Bleiflächen je W${die.sides}`;
  return null;
}
export function setLead(die, fi, on = true) {
  if (on) die.faces[fi].weight = LEAD_WEIGHT;
  else delete die.faces[fi].weight;
}

/** Altstand: Material 'lead' (ganzer Würfel) → Bleifläche auf der höchsten Fläche. Idempotent. */
export function migrateDie(die) {
  if (!die || !Array.isArray(die.faces)) return die;
  if (die.material === 'lead') {
    die.material = null;
    let hi = -1;
    let hiIdx = 0;
    die.faces.forEach((f, i) => { if (f.v > hi) { hi = f.v; hiIdx = i; } });
    if (die.faces[hiIdx] && !isLead(die.faces[hiIdx])) die.faces[hiIdx].weight = LEAD_WEIGHT;
  }
  return die;
}

/** → faceIndex */
export function rollFaceIndex(stream, die) {
  const w = faceWeights(die);
  return weighted(stream, w.map((x, i) => [i, x]));
}

export function faceOf(run, rolled, i) {
  const r = rolled[i];
  const die = run.dice.find((d) => d.id === r.dieId);
  return die ? die.faces[r.faceIndex] : null;
}

export function dieOfRolled(run, r) {
  return run.dice.find((d) => d.id === r.dieId) || null;
}

/** Gegenseite: Flächenindex gespiegelt (Standardwürfel: v → Seiten+1−v). */
export function oppositeFaceIndex(die, faceIndex) {
  return die.faces.length - 1 - faceIndex;
}

/** Zufälliger besonderer Würfel (Würfelbeutel). */
export function randomSpecialDie(run, stream) {
  const sides = weighted(stream, [[6, 75], [4, 15], [8, 10]]);
  const die = makeDie(run, sides);
  const n = int(stream, 1, 3);
  const idxs = die.faces.map((_, i) => i);
  for (let k = 0; k < n && idxs.length; k++) {
    const j = Math.floor(next(stream) * idxs.length);
    const fi = idxs.splice(j, 1)[0];
    die.faces[fi].mark = weighted(stream, MARKS.map((m) => [m, m === 'star' ? 1 : 3]));
  }
  if (chance(stream, 0.25)) die.material = pick(stream, ['bone', 'prism', 'crystal']);
  // Bleiflächen (früher Material): 30 % ein Würfel mit 1 Bleifläche, bevorzugt auf einer geprägten Fläche
  if (chance(stream, 0.3)) {
    const marked = die.faces.map((f, i) => (f.mark ? i : -1)).filter((i) => i >= 0);
    const pool = marked.length && chance(stream, 0.6) ? marked : die.faces.map((_, i) => i);
    die.faces[pick(stream, pool)].weight = LEAD_WEIGHT;
  }
  return die;
}
