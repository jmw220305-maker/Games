// Würfelwerkstatt (nur im Laden): links alle Würfel, in der Mitte die Werkbank mit dem Netz des gewählten Würfels,
// rechts die Aktionen für GENAU die gewählte Fläche (Augenzahl, Prägung, Blei, Entfernen) mit Preis.
// Auswahl → Vorschau (vorher → nachher, inkl. Wahrscheinlichkeit) → Kaufen. Logik: G.workshopActions / G.workshop.
import { h } from '../dom.js';
import * as G from '../../game/index.js';
import { juice, nope, pressable, particles, popIn, time } from '../../fx/index.js';
import { audio } from '../../audio/audio.js';
import { openModal } from '../overlay.js';
import { button } from './button.js';
import { faceTile, dieNet, chanceText } from './inspector.js';
import { money } from '../text.js';

/** Fläche nach einer Aktion (für die Vorschau, ohne den Lauf zu ändern). */
function afterFace(face, a, value) {
  const f = { ...face };
  if (!a) return f;
  if (a.kind === 'value') { if (value != null) f.v = value; }
  else if (a.kind === 'mark') f.mark = a.mark;
  else if (a.id === 'lead') f.weight = G.LEAD_WEIGHT;
  else if (a.id === 'unmark') f.mark = null;
  else if (a.id === 'unlead') delete f.weight;
  return f;
}

function faceLabel(f) {
  const parts = [f.mark === 'star' ? '✦' : f.v > 0 ? `Augen ${f.v}` : 'leer'];
  if (f.mark && f.mark !== 'star') parts.push(G.MARK_INFO[f.mark].name);
  if (f.mark === 'star') parts.push('Stern');
  if (G.isLead(f)) parts.push('Blei');
  return parts.join(' · ');
}

/** Kleiner Aktions-Knopf (Messing-Etikett): Symbol, Name, Preis. */
function actButton({ glyph, name, price, hue, cls = '' }, onClick) {
  const el = h(`button.ws-act${cls}`, { type: 'button', vars: hue != null ? { mh: hue } : {} },
    glyph ? h('span.ws-act-glyph', glyph) : null,
    h('span.ws-act-name', name),
    price != null ? h('span.ws-act-price', money(price)) : null);
  pressable(el, { down: 0.94 });
  el.addEventListener('pointerdown', () => { audio.init(); audio.play('press'); });
  el.addEventListener('click', () => onClick(el));
  return el;
}

export function openWorkshop(app) {
  const run = app.run;
  let dieIdx = 0;
  let faceIdx = 0;
  let actionId = null;
  let value = null;
  let busy = false;
  const root = h('div.ws');
  const diceCol = h('div.ws-dice');
  const bench = h('div.ws-bench');
  const tools = h('div.ws-tools');
  root.append(diceCol, bench, tools);
  const small = () => window.innerWidth < 560 || window.innerHeight < 500;
  const buyBtn = button('Kaufen', { kind: 'gold', size: 'l', onClick: () => buy(), onDenied: (r) => r && setNote(r, true) });
  const note = h('div.ws-note');
  let netCells = [];

  const actions = () => G.workshopActions(run, dieIdx, faceIdx);
  const selected = () => actions().find((a) => a.id === actionId) || null;

  function setNote(t, bad) {
    note.textContent = t;
    note.classList.toggle('ws-note--bad', !!bad);
  }

  function renderDice() {
    diceCol.innerHTML = '';
    run.dice.forEach((die, i) => {
      const chips = h('span.ws-die-faces', ...die.faces.map((f) => h(`span.ws-chip${f.mark ? '.ws-chip--mk' : ''}${G.isLead(f) ? '.ws-chip--lead' : ''}`,
        { vars: f.mark ? { mh: G.MARK_INFO[f.mark].hue } : {} }, f.mark === 'star' ? '✦' : f.v > 0 ? String(f.v) : '·')));
      const meta = [`W${die.sides}`];
      if (die.material) meta.push(G.MATERIAL_INFO[die.material].name);
      const b = h(`button.ws-die${i === dieIdx ? '.ws-die--sel' : ''}`, { type: 'button', dataset: { i: String(i) } },
        h('span.ws-die-head', h('span.insp-die-no', String(i + 1)), h('span.ws-die-meta', meta.join(' · '))), chips);
      pressable(b, { down: 0.95 });
      b.addEventListener('click', () => {
        if (i === dieIdx) return;
        dieIdx = i; faceIdx = 0; actionId = null; value = null;
        audio.play('hold');
        render();
        juice(diceCol.children[i], 0.15);
      });
      diceCol.appendChild(b);
    });
  }

  function renderBench() {
    bench.innerHTML = '';
    const die = run.dice[dieIdx];
    const face = die.faces[faceIdx];
    const size = small() ? 44 : 56;
    const meta = [`Würfel ${dieIdx + 1}`, `W${die.sides}`];
    if (die.material) meta.push(G.MATERIAL_INFO[die.material].name);
    const nl = G.leadCount(die);
    meta.push(`Blei ${nl}/${G.maxLeadFaces(die)}`);
    bench.appendChild(h('div.ws-bench-cap', meta.join(' · ')));
    const net = dieNet(die, {
      size, label: String(dieIdx + 1), isSel: (fi) => fi === faceIdx,
      onFace: (fi) => {
        if (fi === faceIdx) return;
        faceIdx = fi; actionId = null; value = null;
        audio.play('hold');
        render();
        if (netCells[fi]) juice(netCells[fi], 0.25);
      },
    });
    netCells = net.faceEls;
    bench.appendChild(h('div.ws-net', net.el));
    // Vorschau: vorher → nachher
    const a = selected();
    const after = afterFace(face, a, value);
    const ready = a && (a.kind !== 'value' || value != null);
    const ghost = { ...die, faces: die.faces.map((f, k) => (k === faceIdx ? after : f)) };
    const tsize = small() ? 48 : 60;
    const before = h('div.ws-pv', faceTile(face, die, { size: tsize }), h('div.ws-pv-txt', faceLabel(face)), h('div.ws-pv-pct', `fällt zu ${chanceText(die, faceIdx)}`));
    const nextEl = ready
      ? h('div.ws-pv.ws-pv--after', faceTile(after, ghost, { size: tsize }), h('div.ws-pv-txt', faceLabel(after)), h('div.ws-pv-pct', `fällt zu ${chanceText(ghost, faceIdx)}`))
      : h('div.ws-pv.ws-pv--empty', h('div.ws-pv-hole', '?'), h('div.ws-pv-txt', a && a.kind === 'value' ? 'Augenzahl wählen' : 'Aktion wählen'));
    bench.appendChild(h('div.ws-preview', h('div.ws-pv-cap', `Fläche ${faceIdx + 1}`), before, h('div.ws-arrow', '→'), nextEl));
  }

  function renderTools() {
    tools.innerHTML = '';
    const list = actions();
    const uses = run.shop ? run.shop.workshopUses || 0 : 0;
    const by = (id) => list.find((x) => x.id === id);
    const pick = (a, el) => {
      if (!a.enabled && a.reason !== 'Nicht genug Geld') { nope(el); audio.play('deny'); setNote(a.reason, true); return; }
      actionId = a.id;
      if (a.kind !== 'value') value = null;
      audio.play('card_pick', { gain: 0.5 });
      render();
    };
    const mk = (a, opts) => {
      const cls = `${a.id === actionId ? '.ws-act--sel' : ''}${!a.enabled ? (a.reason === 'Nicht genug Geld' ? '.ws-act--poor' : '.ws-act--off') : ''}${opts.cls || ''}`;
      const b = actButton({ ...opts, price: a.price, cls }, (el) => pick(a, el));
      if (!a.enabled) b.title = a.reason;
      return b;
    };
    // Augenzahl
    const va = by('value');
    const valRow = h('div.ws-values');
    const die = run.dice[dieIdx];
    for (let v = 1; v <= die.sides; v++) {
      const cur = die.faces[faceIdx].v === v;
      const b = h(`button.ws-val${actionId === 'value' && value === v ? '.ws-val--sel' : ''}${cur ? '.ws-val--cur' : ''}`, { type: 'button' }, String(v));
      pressable(b, { down: 0.92 });
      b.addEventListener('click', () => {
        if (cur) { nope(b); audio.play('deny'); setNote('Die Fläche zeigt diesen Wert schon', true); return; }
        actionId = 'value'; value = v;
        audio.play('card_pick', { gain: 0.5 });
        render();
      });
      valRow.appendChild(b);
    }
    tools.appendChild(h('div.ws-group', h('div.ws-cap', 'Augenzahl setzen', h('span.ws-cap-price', money(va.price))), valRow));
    // Prägungen
    const grid = h('div.ws-marks');
    for (const a of list.filter((x) => x.kind === 'mark')) {
      const m = G.MARK_INFO[a.mark];
      grid.appendChild(mk(a, { glyph: m.glyph, name: m.name, hue: m.hue, cls: '.ws-act--mark' }));
    }
    tools.appendChild(h('div.ws-group', h('div.ws-cap', 'Prägung', h('span.ws-cap-sub', die.faces[faceIdx].mark ? 'ersetzt die alte' : '')), grid));
    // Blei + Entfernen
    const row = h('div.ws-marks.ws-marks--misc');
    row.appendChild(mk(by('lead'), { glyph: G.LEAD_INFO.glyph, name: 'Blei', cls: '.ws-act--lead' }));
    if (by('unmark')) row.appendChild(mk(by('unmark'), { glyph: '✕', name: 'Prägung ab', cls: '.ws-act--rm' }));
    if (by('unlead')) row.appendChild(mk(by('unlead'), { glyph: '✕', name: 'Blei ab', cls: '.ws-act--rm' }));
    tools.appendChild(h('div.ws-group', h('div.ws-cap', 'Gewicht & Entfernen', h('span.ws-cap-sub', `Blei: fällt 3× so oft`)), row));
    // Kaufen
    const a = selected();
    const ready = a && (a.kind !== 'value' || value != null);
    buyBtn.setLabel(ready ? 'Kaufen' : 'Aktion wählen', ready ? money(a.price) : null);
    buyBtn.setDisabled(!ready, a && a.kind === 'value' ? 'Augenzahl wählen' : 'Wähle eine Aktion');
    buyBtn.classList.toggle('btn--poor', !!(ready && run.money < a.price));
    if (!note.classList.contains('ws-note--bad')) setNote(uses ? `Jede Aktion verteuert die nächsten: derzeit +${money(uses * G.WORKSHOP_STEP)} in diesem Laden.` : 'Jede Aktion verteuert alle weiteren in diesem Laden um $1.');
  }

  function render() {
    if (!run.shop) return;
    renderDice();
    renderBench();
    renderTools();
  }

  async function buy() {
    if (busy) return;
    const a = selected();
    if (!a) return;
    const r = G.workshop(run, { die: dieIdx, face: faceIdx, action: a.id, value });
    if (!r.ok) {
      nope(buyBtn);
      if (netCells[faceIdx]) nope(netCells[faceIdx], 6);
      audio.play('deny');
      setNote(r.reason, true);
      return;
    }
    busy = true;
    note.classList.remove('ws-note--bad');
    app.save();
    audio.play('buy');
    const [mx, my] = app.rv.hud.moneyTarget();
    particles.burst(mx, my, { count: 8, shape: 'coin', speed: [120, 260] });
    app.rv.hud.setMoney(run.money, { tick: true });
    app.afterAction(r.events.filter((e) => e.type !== 'money'), { keepMoney: true });
    actionId = null; value = null;
    render();
    const cell = netCells[faceIdx];
    if (cell) {
      popIn(cell, 260);
      const cr = cell.getBoundingClientRect();
      particles.burst(cr.left + cr.width / 2, cr.top + cr.height / 2, { count: 14, color: a.id === 'lead' ? 'dust' : 'xmult', shape: a.id === 'lead' ? 'dust' : 'spark', speed: [90, 260] });
    }
    juice(bench, 0.12);
    audio.play(a.id === 'lead' ? 'dice_clack' : 'card_flip', { gain: a.id === 'lead' ? 1.4 : 0.6 });
    await time.wait(180);
    busy = false;
  }

  render();
  return new Promise((resolve) => {
    const m = openModal({
      title: 'Würfelwerkstatt',
      sub: 'Würfel wählen → Fläche wählen → Aktion wählen. Jede Änderung gilt für genau diese eine Fläche.',
      content: root,
      cls: 'modal-panel--wide.modal-panel--workshop',
      buttons: [{ label: 'Fertig', kind: 'plain', onClick: (m) => m.close() }],
      onClose: () => resolve(),
      onKey: (e) => {
        if (e.key === 'Enter') { buyBtn.click(); return true; }
        return false;
      },
    });
    // Kaufen + Hinweis in der (klebenden) Knopfleiste: auch im Hochformat ohne Scrollen erreichbar
    const row = m.panel.querySelector('.modal-buttons');
    row.classList.add('ws-bar');
    row.prepend(note);
    row.appendChild(buyBtn);
  });
}
