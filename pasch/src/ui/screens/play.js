// Spiel-Bildschirm (Phase 'round'): Schale, Halten bildet die Hand (Live-Anzeige + Muster-Markierung),
// Wurf beginnen / Nachwürfeln / Werten, Würfel-Tooltips.
import { h } from '../dom.js';
import * as G from '../../game/index.js';
import { createTray } from '../components/tray.js';
import { button } from '../components/button.js';
import { attachTooltip, refreshTooltip, hideTooltip } from '../tooltip.js';
import { dieTip } from '../components/dietip.js';
import { juice, nope, time, banner, popup, background, shake, popIn, particles, flash, bigHit } from '../../fx/index.js';
import { audio } from '../../audio/audio.js';
import { playScore } from '../scoreplayer.js';
import { T, fmt, rich } from '../text.js';
import { hint, closeHint } from '../overlay.js';

export function createPlay(app) {
  const trayWrap = h('div.play-tray');
  // Muster-Leiste unter der Schale: Klammer unter den Muster-Würfeln + Handname, sonst Hinweistext
  const patBracket = h('div.pat-bracket');
  const patLabel = h('div.pat-label');
  const patInfo = h('div.pat-info');
  const patBar = h('div.pat-bar', patBracket, patLabel, patInfo);
  const bBegin = button(T.beginThrow, { kind: 'go', size: 'l', key: 'Leertaste', onClick: () => beginThrow() });
  const bReroll = button(T.reroll, { kind: 'blue', size: 'l', key: 'Leertaste', onClick: () => reroll(), onDenied: (r) => r && app.toast(r) });
  const bScore = button(T.score, { kind: 'hot', size: 'l', key: 'Enter', onClick: () => score(), onDenied: (r) => r && app.toast(r) });
  const buttons = h('div.play-buttons', bBegin, bReroll, bScore);
  const note = h('div.play-note');
  const el = h('section.sub.sub-play', note, trayWrap, patBar, buttons);

  const tray = createTray(trayWrap, { maxSize: 96, minSize: 34 });
  tray.onLand = (i, imp) => { audio.play('dice_clack', { gain: Math.min(2, imp || 0.6), pan: panOf(i) }); };
  tray.onBounce = (i, imp) => { audio.play('dice_clack', { gain: Math.min(1.2, (imp || 0.4) * 0.6), pan: panOf(i) }); };
  tray.onLaunch = () => { audio.play('dice_rattle'); };
  tray.onDieClick((i) => toggleHold(i));
  const tipped = new WeakSet();
  /** Tooltips an (neu erzeugte) Würfel hängen: Hover (Maus) bzw. Langdruck 350 ms (Touch; kurzes Tippen hält). */
  function wireTips() {
    for (let i = 0; i < tray.count; i++) {
      const d = tray.die(i);
      if (!d || tipped.has(d.el)) continue;
      tipped.add(d.el);
      attachTooltip(d.el, () => {
        const idx = Number(d.el.dataset.index);
        if (busy || app.busy || d.rolling || !app.run || app.run.phase !== 'round' || el.classList.contains('play--scoring')) return null;
        return dieTip(app.run, idx, cur);
      }, { keepOnPress: true, delay: 280 });
    }
  }
  new ResizeObserver(() => placePattern()).observe(trayWrap);

  function panOf(i) { return tray.count > 1 ? (i / (tray.count - 1) - 0.5) * 0.6 : 0; }

  let cur = null; // G.heldHand(run) – Hand der gehaltenen Würfel
  let busy = false;
  let entered = false;

  const run = () => app.run;
  const round = () => (app.run ? app.run.round : null);

  // ------------------------------------------------------------------ Anzeige
  function refreshButtons() {
    const r = round();
    const rolled = !!(r && r.rolled);
    bBegin.style.display = rolled ? 'none' : '';
    bReroll.style.display = rolled ? '' : 'none';
    bScore.style.display = rolled ? '' : 'none';
    if (!r) return;
    bBegin.setDisabled(busy || r.throwsLeft <= 0, 'Keine Würfe mehr');
    const allHeld = rolled && r.rolled.every((x) => x.held && !x.shackled);
    bReroll.setLabel(T.reroll, `(${r.rerollsLeft})`);
    bReroll.setDisabled(busy || r.rerollsLeft <= 0 || allHeld, r.rerollsLeft <= 0 ? 'Keine Nachwürfe mehr' : allHeld ? 'Alle Würfel sind gehalten' : 'Gerade nicht');
    const fz = rolled && G.mustFizzle(app.run);
    const hh = rolled ? G.heldHand(app.run) : null;
    const can = fz || !!(hh && hh.handId && hh.allowed);
    bScore.setLabel(fz ? T.fizzle : T.score, null);
    bScore.setDisabled(busy || !can, busy ? 'Gerade nicht' : !hh ? HOLD_HINT : hh.reason || HOLD_HINT);
    bScore.classList.toggle('btn--ready', !busy && can);
    el.classList.toggle('play--idle', !rolled);
    el.classList.toggle('play--last', isLastThrow());
    tray.setInteractive(rolled && !busy);
  }

  /** letzter Wurf der Partie und Ziel noch offen → Spannung */
  function isLastThrow() {
    const r = round();
    return !!(r && app.run.phase === 'round' && r.throwsLeft === 1 && r.score < r.target);
  }

  const HOLD_HINT = 'Halte Würfel, um eine Hand zu bilden';

  /**
   * Hand der gehaltenen Würfel neu bestimmen und anzeigen: Scorebox (Name, Stufe, Basis Punkte × Multi),
   * Muster-Markierung auf den Würfeln und Klammer + Handname unter der Schale. quiet: ohne Sound/juice.
   */
  function refreshHand(quiet) {
    const r = round();
    const sb = app.rv.hud.sb;
    const prev = cur;
    if (!r || !r.rolled) {
      cur = null;
      sb.setIdle();
      markDice(null);
      return;
    }
    const hh = G.heldHand(app.run);
    const fz = G.mustFizzle(app.run);
    cur = hh;
    markDice(hh, !quiet && hh && hh.handId && (!prev || prev.handId !== hh.handId));
    const key = (x) => (x && x.handId ? `${x.handId}:${x.allowed}` : x ? 'none' : '');
    const changed = key(prev) !== key(hh);
    if (hh && hh.handId && hh.allowed) {
      sb.setHand(hh.name, hh.level, { pop: changed && !quiet });
      sb.set(hh.base.chips, hh.base.mult, changed && !quiet ? { bump: 'both', amount: 0.15 } : {});
      if (changed && !quiet) {
        const up = !prev || !prev.handId || !prev.allowed || hh.rank > prev.rank;
        audio.play(up ? 'card_flip' : 'card_pick', { gain: up ? 0.55 : 0.4, pitch: up ? Math.min(9, hh.rank * 1.5) : -2 });
      }
    } else if (fz) {
      sb.setHand('Fehlwurf', null, { bad: true });
      sb.set(0, 0);
    } else if (hh && hh.handId) {
      sb.setHand(hh.name, null, { bad: true });
      sb.set(hh.base.chips, hh.base.mult);
      if (changed && !quiet) audio.play('deny', { gain: 0.5 });
    } else {
      sb.setPrompt('Halte Würfel', 'für eine Hand');
    }
  }

  /** Würfel-Klassen (Muster / zählt nicht) und Muster-Leiste setzen. */
  function markDice(hh, pulse) {
    const pat = new Set(hh && hh.handId ? hh.dice : []);
    const ok = !!(hh && hh.allowed);
    const hue = hh && hh.handId ? G.HANDS[hh.handId].hue : 0;
    for (let i = 0; i < tray.count; i++) {
      const d = tray.die(i);
      if (!d) continue;
      const r = round() && round().rolled ? round().rolled[i] : null;
      const inPat = pat.has(i);
      d.el.classList.toggle('die--pattern', inPat && ok);
      d.el.classList.toggle('die--pattern-bad', inPat && !ok);
      d.el.classList.toggle('die--nocount', !!(r && r.held && !inPat));
      if (inPat) d.el.style.setProperty('--pat-hue', String(hue));
      if (inPat && pulse) d.juice(0.14);
    }
    // Leiste
    const fz = round() && round().rolled ? G.mustFizzle(app.run) : false;
    patBar.style.setProperty('--hue', String(hue));
    patBar.classList.toggle('pat-bar--on', !!(hh && hh.handId));
    patBar.classList.toggle('pat-bar--bad', !!(hh && hh.handId && !ok));
    const wasLabel = patLabel.textContent;
    if (hh && hh.handId) {
      patLabel.innerHTML = '';
      patLabel.append(h('span.pl-name', hh.name), h('span.pl-n', hh.dice.length === 1 ? '1 Würfel' : `${hh.dice.length} Würfel`));
      if (pulse || wasLabel === '') popIn(patLabel, 220);
    } else patLabel.textContent = '';
    let info = '';
    if (!round() || !round().rolled) info = '';
    else if (fz) info = '<b class="kw kw-bad">Keine erlaubte Hand im Wurf</b> – nur ein Fehlwurf ist möglich.';
    else if (!hh) info = `${HOLD_HINT} – tippe sie an (Tasten <b>1–7</b>).`;
    else if (!hh.handId) info = `<b class="kw kw-bad">${hh.reason}</b>`;
    else if (!ok) info = `<b class="kw kw-bad">${hh.reason || 'Nicht erlaubt'}</b> – halte andere Würfel.`;
    else if (hh.blocked) info = `<span class="kw-bad">${G.HANDS[hh.blocked].name} ist verboten</span> – es zählt ${hh.name}.`;
    else if (hh.heldNotScoring.length) info = `<span class="pi-dim">${hh.heldNotScoring.length === 1 ? '1 gehaltener Würfel zählt' : `${hh.heldNotScoring.length} gehaltene Würfel zählen`} nicht</span>`;
    patInfo.innerHTML = info;
    placePattern();
  }

  /** Klammer unter die Muster-Würfel legen (Positionen relativ zur Leiste). */
  function placePattern() {
    const hh = cur;
    if (!hh || !hh.handId || !hh.dice.length || !patBar.isConnected) { patBracket.style.display = 'none'; patLabel.style.left = '50%'; return; }
    const br = patBar.getBoundingClientRect();
    if (!br.width) return;
    const xs = hh.dice.map((i) => { const rr = tray.getDieRect(i); return rr ? rr.left + rr.width / 2 - br.left : 0; });
    const x0 = Math.min(...xs), x1 = Math.max(...xs);
    patBracket.style.display = '';
    patBracket.style.left = `${x0}px`;
    patBracket.style.width = `${Math.max(0, x1 - x0)}px`;
    patBracket.innerHTML = xs.map((x) => `<i class="pat-tick" style="left:${x - x0}px"></i>`).join('');
    const mid = (x0 + x1) / 2;
    const lw = patLabel.offsetWidth || 80;
    patLabel.style.left = `${Math.max(lw / 2 + 4, Math.min(br.width - lw / 2 - 4, mid))}px`;
  }

  function syncDice() {
    const r = round();
    tray.setDice(app.run.dice, r && r.rolled ? r.rolled : null);
    if (!(r && r.rolled)) for (let i = 0; i < tray.count; i++) { tray.setHeld(i, false); tray.die(i).setShackled(false); }
    tray.clearHighlight();
    wireTips();
  }

  // ------------------------------------------------------------------ Aktionen
  async function beginThrow() {
    if (busy) return;
    const r0 = round();
    if (!r0 || r0.rolled) return;
    const res = G.beginThrow(app.run);
    if (!res.ok) { app.toast(res.reason); return; }
    busy = true;
    closeHint();
    refreshButtons();
    app.save();
    const r = round();
    hideTooltip();
    for (let i = 0; i < tray.count; i++) { tray.setHeld(i, false); tray.die(i).setShackled(false); }
    cur = null;
    markDice(null);
    tray.clearHighlight();
    if (isLastThrow() && r.throwsUsed > 0) {
      // letzter Wurf: kurzer Spannungsmoment vor dem Wurf
      audio.play('tension');
      audio.music.duck(4, 700);
      shake.add(0.12);
      juice(app.rv.hud.throwsEl.parentElement, 0.35);
      el.classList.add('play--idle'); // alte Augen bleiben gedimmt, bis die Würfel fliegen
      await banner('Letzter Wurf!', { kind: 'lose', sub: `Noch ${fmt(Math.max(0, r.target - r.score))} Punkte`, hold: 380 });
      el.classList.remove('play--idle');
    }
    audio.play('roll_start');
    const vals = r.rolled.map((x) => ({ v: x.v, faceIndex: x.faceIndex, hidden: x.hidden }));
    await tray.roll(null, vals);
    r.rolled.forEach((x, i) => tray.die(i).setShackled(!!x.shackled));
    if (r.rolled.some((x) => x.shackled)) audio.play('hold', { pitch: -5 });
    busy = false;
    afterRoll(true);
    app.tutorial('hold', () => hint(tray.el, 'Tippe Würfel an (oder Tasten <b>1–7</b>), um sie zu <b>halten</b>. Die gehaltenen Würfel bilden deine <b>Hand</b> – nur die Würfel des Musters werten.', { side: 'above' }));
  }

  async function reroll() {
    if (busy) return;
    const r = round();
    if (!r || !r.rolled) return;
    const res = G.reroll(app.run);
    if (!res.ok) { nope(bReroll); audio.play('deny'); app.toast(res.reason); return; }
    busy = true;
    closeHint();
    refreshButtons();
    app.save();
    const evRoll = res.events.find((e) => e.type === 'roll');
    const idx = evRoll ? evRoll.dice : [];
    const vals = idx.map((i) => ({ v: r.rolled[i].v, faceIndex: r.rolled[i].faceIndex, hidden: r.rolled[i].hidden }));
    hideTooltip();
    for (const i of idx) tray.setHeld(i, false); // Fessel: gefesselte Würfel fliegen mit
    app.rv.hud.update({ bump: true, keepScore: true, keepMoney: true });
    audio.play('roll_start', { gain: 0.8 });
    // nur noch 1–2 Würfel offen, der Rest gehalten: das ist der Moment – Spannungs-Würfel + Anstieg
    const heldN = r.rolled.length - idx.length;
    const tense = idx.length >= 1 && idx.length <= 2 && heldN >= 3;
    if (tense) audio.play('tension', { gain: 0.8 });
    await tray.roll(idx, vals, { forceSuspense: tense });
    for (const e of res.events) {
      if (e.type === 'flip') {
        const x = r.rolled[e.die];
        popup(...topOf(e.die), 'Gewendet!', { kind: 'info' });
        audio.play('card_flip');
        await tray.turn(e.die, x.v, { faceIndex: x.faceIndex, hidden: x.hidden });
      } else if (e.type === 'money') {
        const [x, y] = topOf(0);
        popup(app.rv.hud.moneyTarget()[0], app.rv.hud.moneyTarget()[1] - 20, e.amount, { kind: 'money' });
        audio.play(e.amount < 0 ? 'deny' : 'coin');
        void x; void y;
      }
    }
    app.afterAction(res.events.filter((e) => e.type !== 'roll' && e.type !== 'flip'), { tickMoney: true });
    busy = false;
    afterRoll(true);
  }

  function topOf(i) {
    const rr = tray.getDieRect(i);
    return rr ? [rr.left + rr.width / 2, rr.top - 10] : [window.innerWidth / 2, window.innerHeight / 2];
  }

  function toggleHold(i) {
    if (busy) return;
    const r = round();
    if (!r || !r.rolled || !r.rolled[i]) return;
    const res = G.toggleHold(app.run, i);
    if (!res.ok) {
      const d = tray.die(i);
      if (d) d.resist();
      nope(d.el);
      audio.play('deny');
      app.toast(res.reason);
      return;
    }
    const held = r.rolled[i].held;
    tray.setHeld(i, held);
    audio.play(held ? 'hold' : 'unhold');
    // kurzes „Klack“: Würfel tippt beim Anheben/Absetzen auf den Filz
    audio.play('dice_clack', { gain: held ? 0.35 : 0.6, pan: panOf(i) });
    if (tray.die(i)) tray.die(i).juice(held ? 0.12 : 0.08);
    app.save();
    refreshHand();
    refreshButtons();
    refreshTooltip(tray.dieEl(i));
    const tut = (app.profile && app.profile.tutorial) || {};
    if (cur && cur.handId && cur.allowed && !tut.score) app.tutorial('score', () => hint(bScore, 'Halte die Würfel deiner Hand und werte sie: <b>Werten</b> zählt nur die Würfel des Musters. Jede Wertung kostet einen Wurf – erreiche das <b>Ziel</b>, bevor die Würfe ausgehen.', { side: 'above' }));
    else app.tutorial('reroll', () => hint(bReroll, '<b>Nachwürfeln</b> wirft alle nicht gehaltenen Würfel neu. Der Vorrat an Nachwürfen gilt für die ganze Partie.', { side: 'above' }));
  }

  function afterRoll(quiet) {
    const r = round();
    if (r && r.rolled) r.rolled.forEach((x, i) => tray.setHeld(i, !!x.held));
    refreshHand(quiet);
    refreshButtons();
    app.rv.hud.update({ keepScore: true, keepMoney: true });
  }

  async function score() {
    if (busy) return;
    const r = round();
    if (!r || !r.rolled) return;
    const fz = G.mustFizzle(app.run);
    const before = r.rolled.map((x) => ({ ...x }));
    if (!fz && !(cur && cur.handId && cur.allowed)) {
      nope(bScore); audio.play('deny');
      app.toast(cur && cur.reason ? cur.reason : HOLD_HINT);
      if (cur) for (const i of cur.dice) if (tray.die(i)) tray.die(i).resist();
      return;
    }
    const res = G.scoreThrow(app.run);
    if (!res.ok) { nope(bScore); audio.play('deny'); app.toast(res.reason); return; }
    hideTooltip();
    busy = true;
    closeHint();
    app.busy = true;
    app.rv.belt.setLocked(true);
    refreshButtons();
    patBar.classList.add('pat-bar--used');
    app.save();
    // verdeckte Würfel aufdecken
    const reveal = before.map((x, i) => (x.hidden ? i : -1)).filter((i) => i >= 0);
    if (reveal.length) {
      audio.play('card_flip');
      await Promise.all(reveal.map((i) => tray.turn(i, before[i].v, { faceIndex: before[i].faceIndex, hidden: false })));
      await time.wait(200);
    }
    for (let i = 0; i < tray.count; i++) tray.setHeld(i, false);
    cur = null;
    markDice(null);
    el.classList.add('play--scoring');
    app.rv.hud.update({ keepScore: true, keepMoney: true, bump: true });
    try { await playScore(app, res.result); } catch (err) { console.error(err); }
    patBar.classList.remove('pat-bar--used');
    el.classList.remove('play--scoring');
    // Folge-Ereignisse
    const evs = res.events;
    for (const e of evs) {
      if (e.type === 'talismanBreak') await app.rv.belt.breakCard(e.uid);
    }
    app.afterAction(evs, { tickMoney: false });
    tray.clearHighlight();
    app.rv.hud.sb.flames(0);
    busy = false;
    app.busy = false;
    app.rv.belt.setLocked(false);
    const won = evs.some((e) => e.type === 'roundWon');
    const lost = evs.some((e) => e.type === 'roundLost');
    el.classList.toggle('play--over', won || lost);
    const extra = evs.find((e) => e.type === 'extraThrow');
    if (won) {
      const runWon = evs.some((e) => e.type === 'runWon');
      el.classList.remove('play--last');
      if (runWon) {
        await celebrateRun();
      } else {
        audio.play('round_won');
        await banner(T.roundWon, { kind: 'win', sub: `${fmt(app.run.round.score)} von ${fmt(app.run.round.target)}`, hold: 900 });
      }
      app.rv.go(app.run.phase);
      return;
    }
    if (lost) {
      await defeat();
      app.rv.go('lost');
      return;
    }
    if (extra) {
      const el2 = app.rv.belt.cardEl(extra.uid);
      if (el2) juice(el2, 0.5);
      audio.play('level_up');
      await banner('Zweiter Atem!', { kind: 'info', sub: 'Ein weiterer Wurf', hold: 700 });
    }
    syncDice();
    refreshHand(true);
    refreshButtons();
    app.rv.hud.update({ bump: true });
    if (app.settings.autoThrow && round() && round().throwsLeft > 0) {
      await time.wait(260);
      if (app.run && app.run.phase === 'round' && !round().rolled && app.rv.stageName === 'play') beginThrow();
    }
  }

  // ------------------------------------------------------------------ Sieg & Niederlage
  /** Partie-Sieg (Einsatz 8): Feuerwerk, Goldblitz, großer Banner – der Moment des Laufs. */
  async function celebrateRun() {
    app.wonFanfare = true; // Spielende-Bildschirm spielt die Fanfare nicht noch einmal
    audio.play('run_won');
    audio.music.duck(6, 1600);
    background.setPalette('win');
    background.pulse(1);
    bigHit({ hitstop: 90, trauma: 0.55, flashAlpha: 0.35 });
    particles.confetti(90);
    const W = window.innerWidth, H = window.innerHeight;
    const cols = ['#ffd166', '#ff5fa2', '#3ee6c4', '#c77dff', '#7fb8ff', '#f4ecd8'];
    for (let k = 0; k < 7; k++) {
      time.wait(140 + k * 210).then(() => {
        const x = W * (0.15 + Math.random() * 0.7), y = H * (0.12 + Math.random() * 0.35);
        particles.burst(x, y, { count: 34, color: [cols[k % cols.length], '#ffffff'], shape: 'spark', speed: [220, 620], life: [0.6, 1.1], gravity: 380 });
        particles.ring(x, y, { radius: 110, color: cols[k % cols.length], life: 0.5 });
        audio.play('coin', { pitch: k * 2, gain: 0.7 });
        shake.add(0.12);
      });
    }
    time.wait(900).then(() => particles.confetti(60));
    await banner(T.runWon, { kind: 'win', sub: `Alle ${G.ANTES_TO_WIN} Einsätze geschafft!`, hold: 1700 });
  }

  /** Niederlage: kurzer, harter Schnitt – Würfel „sterben“, Welt entsättigt, roter Blitz. */
  async function defeat() {
    audio.play('round_lost');
    audio.music.duck(8, 1400);
    background.setPalette('lose');
    bigHit({ hitstop: 80, trauma: 0.5, flashAlpha: 0 });
    flash('#ff2244', 0.28, 260);
    for (let i = 0; i < tray.count; i++) {
      const d = tray.die(i);
      if (!d) continue;
      d.setDebuffed(true);
      time.wait(i * 60).then(() => { d.resist(); d.juice(0.2); });
    }
    const veil = h('div.fx-defeat');
    document.body.appendChild(veil);
    void veil.offsetWidth;
    veil.classList.add('fx-defeat--on');
    const r = app.run.round;
    await banner(T.runLost, { kind: 'lose', sub: `${fmt(r ? r.score : 0)} von ${fmt(r ? r.target : 0)} Punkten`, hold: 900 });
    veil.classList.remove('fx-defeat--on');
    setTimeout(() => veil.remove(), 400);
    for (let i = 0; i < tray.count; i++) if (tray.die(i)) tray.die(i).setDebuffed(false);
  }

  // ------------------------------------------------------------------ Werkzeug-Folgen (vom App-Controller)
  async function onConsumableEvents(events) {
    const r = round();
    if (!r) return;
    for (const e of events) {
      if (e.type === 'nudge' || e.type === 'flip') {
        const x = r.rolled && r.rolled[e.die];
        if (x) {
          audio.play('card_flip');
          popup(...topOf(e.die), e.type === 'nudge' ? 'Gestupst!' : 'Gewendet!', { kind: 'info' });
          await tray.turn(e.die, x.v, { faceIndex: x.faceIndex, hidden: x.hidden });
        }
      }
    }
    tray.setDice(app.run.dice, r.rolled || null);
    if (r.rolled) r.rolled.forEach((x, i) => { tray.setHeld(i, !!x.held); tray.die(i).setShackled(!!x.shackled); });
    wireTips();
    for (const e of events) {
      if (e.type === 'faceChange' || e.type === 'dieChange') {
        const i = app.run.dice.findIndex((d) => d.id === e.dieId);
        if (i >= 0 && tray.die(i)) tray.die(i).juice(0.4);
      }
      if (e.type === 'gainDie') {
        const i = app.run.dice.findIndex((d) => d.id === e.dieId);
        if (i >= 0 && tray.die(i)) popIn(tray.die(i).el, 300);
      }
    }
    refreshHand();
    refreshButtons();
  }

  // ------------------------------------------------------------------ Lebenszyklus
  return {
    el, tray,
    get busy() { return busy; },
    async enter() {
      entered = true;
      const r = round();
      syncDice();
      cur = null;
      refreshHand(true);
      refreshButtons();
      const w = r && r.wardenId ? G.WARDENS[r.wardenId] : null;
      app.mood(w ? 'warden' : 'round');
      background.setIntensity(0.15);
      if (r && !r.rolled && r.throwsUsed === 0 && r.score === 0) {
        busy = true;
        refreshButtons();
        await time.wait(120);
        if (w) {
          audio.play('warden_reveal');
          shake.add(0.3);
          await banner(w.name, { kind: 'warden', sub: w.desc, hold: 1100 });
        } else {
          audio.play('whoosh');
          await banner(r.kind === 'small' ? 'Kleine Partie' : 'Große Partie', { kind: 'info', sub: `Ziel: ${fmt(r.target)} Punkte`, hold: 650 });
        }
        busy = false;
        refreshButtons();
        if (app.settings.autoThrow && app.rv.stageName === 'play') beginThrow();
        else app.tutorial('begin', () => hint(bBegin, '<b>Wurf beginnen</b> wirft alle Würfel. Taste: <b>Leertaste</b>.', { side: 'above' }));
      }
      tray.layout();
    },
    leave() { entered = false; closeHint(); hideTooltip(); el.classList.remove('play--over', 'play--last'); },
    refresh() { if (entered) { refreshHand(true); refreshButtons(); } },
    onConsumableEvents,
    onKey(e) {
      if (busy) return false;
      const r = round();
      if (!r) return false;
      if (e.key === ' ' || e.key === 'r' || e.key === 'R') {
        if (e.repeat) return true;
        if (!r.rolled) beginThrow(); else if (bReroll.getAttribute('aria-disabled') === 'true') { nope(bReroll); audio.play('deny'); } else reroll();
        return true;
      }
      if (e.key === 'Enter') { if (r.rolled && !e.repeat) score(); return true; }
      if (/^[1-7]$/.test(e.key)) { toggleHold(Number(e.key) - 1); return true; }
      return false;
    },
  };
}
