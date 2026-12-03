// Tooltip-Inhalt für einen Würfel in der Schale: aktuelle Fläche, Prägung, Material, Form, Zustände und ob der
// Würfel gerade zum gehaltenen Muster gehört. Reine Funktion (liest run + heldHand), HTML für showTooltip.
import * as G from '../../game/index.js';
import { esc } from '../dom.js';
import { rich } from '../text.js';

const hoverCapable = () => { try { return matchMedia('(hover: hover)').matches; } catch { return false; } };

function faceChip(face, cur) {
  const m = face.mark ? G.MARK_INFO[face.mark] : null;
  const label = face.mark === 'star' ? '✦' : face.v > 0 ? String(face.v) : '·';
  return `<span class="dt-f${cur ? ' dt-f--cur' : ''}${m ? ' dt-f--mk' : ''}"${m ? ` style="--mh:${m.hue}" title="${esc(m.name)}"` : ''}>${label}</span>`;
}

/**
 * @param {object} run
 * @param {number} i   Würfelindex
 * @param {object|null} hh  G.heldHand(run)
 * → {title, kind, hue, body, foot} | null
 */
export function dieTip(run, i, hh) {
  const die = run.dice[i];
  if (!die) return null;
  const round = run.round;
  const r = round && round.rolled ? round.rolled[i] : null;
  const face = r ? die.faces[r.faceIndex] : null;
  const warden = round && round.wardenId ? G.WARDENS[round.wardenId] : null;
  const mark = face && !r.hidden ? face.mark : null;
  const mi = mark ? G.MARK_INFO[mark] : null;
  const mat = die.material ? G.MATERIAL_INFO[die.material] : null;

  let title;
  if (!r) title = 'Würfel liegt bereit';
  else if (r.hidden) title = 'Fläche: ?';
  else if (mark === 'star') title = 'Fläche: ✦ Stern';
  else if (r.v <= 0) title = 'Fläche: leer';
  else title = `Fläche: ${r.v}`;

  const lines = [];
  // Prägung der aktuellen Fläche
  if (r && r.hidden) lines.push('<div class="dt-row dt-muted">Verdeckt – Prägung unbekannt. Die Augen zählen trotzdem.</div>');
  else if (mi) lines.push(`<div class="dt-row"><span class="dt-ic" style="--mh:${mi.hue}">${esc(mi.glyph)}</span><span><b class="kw kw-name">${esc(mi.name)}</b> – ${rich(mi.desc)}</span></div>`);
  else if (r) lines.push(`<div class="dt-row dt-muted">${r.v > 0 ? 'Keine Prägung auf dieser Fläche.' : 'Leere Fläche: keine Augen, bildet keine Hand.'}</div>`);
  // Material
  if (mat) lines.push(`<div class="dt-row"><span class="dt-ic" style="--mh:${mat.hue}">${esc(mat.glyph)}</span><span><b class="kw kw-name">${esc(mat.name)}</b> <span class="dt-muted">(Material)</span> – ${rich(mat.desc)}</span></div>`);
  // Form + alle Flächen
  const faces = die.faces.map((f, fi) => faceChip(f, r && !r.hidden && fi === r.faceIndex)).join('');
  lines.push(`<div class="dt-row dt-form"><span class="dt-w">W${die.sides}</span><span class="dt-faces">${faces}</span></div>`);

  // Zustände
  const st = [];
  if (r) {
    if (r.shackled) st.push('<span class="dt-st dt-st--bad">⛓ gefesselt</span> wird beim Nachwürfeln immer mitgeworfen');
    const wild = mark === 'star' || (face && r.v === 1 && run.talismans.some((t) => t.id === 'fate' && !t.disabled));
    if (warden && warden.leaden && !wild && (r.v === 1 || r.v === 2)) st.push(`<span class="dt-st dt-st--bad">geschwächt</span> ${esc(warden.name)}: 1 und 2 zählen nicht`);
    if (warden && warden.grudge && (round.flags.grudged || []).includes(die.id)) st.push(`<span class="dt-st dt-st--bad">geschwächt</span> ${esc(warden.name)}: keine Augen-Punkte mehr`);
    if (r.nudged) st.push(`<span class="dt-st">gestupst ${r.nudged > 0 ? '+' : '−'}${Math.abs(r.nudged)}</span> Fläche ${face.v}, zählt als ${r.v}`);
    if (r.hidden && warden) st.push(`<span class="dt-st">verdeckt</span> ${esc(warden.name)}`);
    if (r.held) st.push('<span class="dt-st dt-st--held">gehalten</span>');
  }
  if (st.length) lines.push(`<div class="dt-states">${st.map((x) => `<div>${x}</div>`).join('')}</div>`);

  // Muster
  let foot = '';
  if (r) {
    const inPat = hh && hh.handId && hh.dice.includes(i);
    if (inPat && hh.allowed) foot = `<b class="dt-ok" style="--hh:${G.HANDS[hh.handId].hue}">✓ zählt für ${esc(hh.name)}</b>`;
    else if (inPat) foot = `<b class="kw kw-bad">✕ ${esc(hh.name)} ist nicht erlaubt</b>`;
    else if (r.held) {
      const why = hh && hh.handId === 'scatter' ? 'bei der Streuung wertet nur der höchste Würfel' : hh && hh.handId ? `nicht Teil von ${esc(hh.name)}` : 'bildet keine Hand';
      foot = `<b class="kw kw-bad">Gehalten, zählt aber nicht</b> – ${why}`;
    } else foot = hoverCapable() ? `Klicken oder Taste <b>${i + 1}</b>: halten` : 'Antippen: halten';
  }

  return {
    title,
    kind: `Würfel ${i + 1} · W${die.sides}${mat ? ` · ${mat.name}` : ''}`,
    hue: mi ? mi.hue : mat ? mat.hue : 40,
    body: lines.join(''),
    foot,
  };
}
