// Balance-Bot: spielt N Läufe headless und meldet Statistiken.
//   node tools/sim.mjs --runs 300 --seed S --cup wood --stake 1 [--verbose]
// Exportiert playRun() für Tests.
import * as G from '../src/game/index.js';
import { makeStream, hashSeed, next } from '../src/core/rng.js';
import { faceWeights } from '../src/game/dice.js';
import { handsInThrow, computeScore } from '../src/game/scoring.js';

const { HANDS, TALISMANS, CONSUMABLES, WARDENS } = G;

// ------------------------------------------------------------------ Bewertung

function botRand(bot) {
  return next(bot.rng);
}

function sampleFace(bot, die) {
  const w = faceWeights(die);
  const tot = w.reduce((a, b) => a + b, 0);
  let r = botRand(bot) * tot;
  for (let i = 0; i < w.length; i++) {
    r -= w[i];
    if (r < 0) return i;
  }
  return w.length - 1;
}

/** Logik-Wert einer Fläche (wie scoring.rolledValues). */
function logicValue(run, die, face, v, warden, fate) {
  if (face.mark === 'star' || (fate && v === 1)) return { v: 0, wild: true };
  if (warden && warden.leaden && (v === 1 || v === 2)) return { v: 0, wild: false };
  return { v, wild: false };
}

function handAllowed(run, handId) {
  const round = run.round;
  const w = round.wardenId ? WARDENS[round.wardenId] : null;
  if (w && w.noRepeat && round.playedHands.includes(handId)) return false;
  if (w && w.fixation && round.playedHands.length && !G.contains(handId, round.playedHands[0])) return false;
  if (w && w.fixation && !round.playedHands.length && !G.contains(handId, 'pair')) return false;
  return true;
}

/** grobe Wertschätzung je Hand: Basis + Augen, mal Multi, plus Talisman-Vorlieben */
function approxBest(run, bot, values, wild, wildMax) {
  const found = G.detectHands(values, wild, { wildMax });
  let best = 0;
  for (const f of found) {
    if (!handAllowed(run, f.handId)) continue;
    const b = G.handBase(f.handId, run.handLevels[f.handId] || 1);
    const pips = f.dice.reduce((a, i) => a + f.values[i], 0);
    const bias = bot.handBias[f.handId] || 0;
    const val = (b.chips + pips + bias * 10) * (b.mult + bias);
    if (val > best) best = val;
  }
  return best;
}

function currentLogic(run) {
  const round = run.round;
  const w = round.wardenId ? WARDENS[round.wardenId] : null;
  const fate = run.talismans.some((t) => t.id === 'fate' && !t.disabled);
  const values = [];
  const wild = [];
  let wildMax = 6;
  round.rolled.forEach((r, i) => {
    const die = run.dice[i];
    wildMax = Math.max(wildMax, die.sides);
    const lv = logicValue(run, die, die.faces[r.faceIndex], r.v, w, fate);
    values.push(lv.v);
    wild.push(lv.wild);
  });
  return { values, wild, wildMax, w, fate };
}

function evalHold(run, bot, hold, base, samples) {
  const { values, wild, wildMax, w, fate } = base;
  let total = 0;
  for (let s = 0; s < samples; s++) {
    const v2 = values.slice();
    const w2 = wild.slice();
    for (let i = 0; i < v2.length; i++) {
      if (hold[i]) continue;
      const die = run.dice[i];
      const fi = sampleFace(bot, die);
      const lv = logicValue(run, die, die.faces[fi], die.faces[fi].v, w, fate);
      v2[i] = lv.v;
      w2[i] = lv.wild;
    }
    total += approxBest(run, bot, v2, w2, wildMax);
  }
  return total / samples;
}

function holdCandidates(run, base) {
  const n = base.values.length;
  const { values, wild } = base;
  const cands = [];
  const mk = (pred) => values.map((v, i) => wild[i] || pred(v, i));
  const shackled = run.round.rolled.map((r) => r.shackled);
  const distinct = [...new Set(values.filter((v) => v > 0))];
  for (const v of distinct) cands.push(mk((x) => x === v));
  // zwei häufigste Werte
  const cnt = {};
  for (const v of values) if (v > 0) cnt[v] = (cnt[v] || 0) + 1;
  const pairs = Object.entries(cnt).filter(([, c]) => c >= 2).map(([v]) => +v).sort((a, b) => b - a);
  if (pairs.length >= 2) cands.push(mk((x) => x === pairs[0] || x === pairs[1]));
  // Straßenfenster
  const maxS = Math.max(...run.dice.map((d) => d.sides));
  for (const len of [4, 5]) {
    for (let s = 1; s + len - 1 <= maxS; s++) {
      const used = new Set();
      cands.push(values.map((v, i) => {
        if (wild[i]) return true;
        if (v >= s && v < s + len && !used.has(v)) {
          used.add(v);
          return true;
        }
        return false;
      }));
    }
  }
  cands.push(mk((x) => x > 0 && x % 2 === 0));
  cands.push(mk((x) => x > 0 && x % 2 === 1));
  cands.push(mk(() => false));
  // gefesselte Würfel können nicht gehalten werden
  return cands.map((c) => c.map((h, i) => h && !shackled[i])).filter((c) => c.some((h, i) => !h) || n === 0);
}

function bestScoreNow(run) {
  let hands = G.throwHands(run).filter((h) => h.allowed);
  const w = run.round.wardenId ? WARDENS[run.round.wardenId] : null;
  if (w && w.fixation && !run.round.playedHands.length && run.round.score + 0 < run.round.target) {
    // Fixierung: eine leicht wiederholbare Hand festlegen (Paar ist fast immer enthalten)
    const pair = hands.find((h) => h.handId === 'pair');
    if (pair) {
      const r = G.previewScore(run, 'pair');
      if (r && r.total < run.round.target - run.round.score) return { handId: 'pair', dice: pair.dice, total: r.total };
    }
  }
  let best = null;
  for (const h of hands.slice(0, 5)) {
    const r = G.previewScore(run, h.handId);
    if (r && (!best || r.total > best.total)) best = { handId: h.handId, dice: h.dice, total: r.total };
  }
  return best;
}

function playThrow(run, bot) {
  let res = G.beginThrow(run);
  if (!res.ok) throw new Error('beginThrow: ' + res.reason);
  const round = run.round;
  for (let guard = 0; guard < 20; guard++) {
    const now = bestScoreNow(run);
    if (!now) break;
    const need = round.target - round.score;
    if (now.total >= need || round.rerollsLeft <= 0) break;
    const base = currentLogic(run);
    const curApprox = Math.max(1, approxBest(run, bot, base.values, base.wild, base.wildMax));
    let bestHold = null;
    let bestEv = -1;
    for (const c of holdCandidates(run, base)) {
      const ev = evalHold(run, bot, c, base, bot.samples);
      if (ev > bestEv) {
        bestEv = ev;
        bestHold = c;
      }
    }
    // Nachwurf lohnt? Bei knappem Budget nur bei deutlicher Verbesserung.
    const throwsLeft = round.throwsLeft;
    const behind = now.total * throwsLeft < need;
    const perThrow = round.rerollsLeft / Math.max(1, throwsLeft);
    const threshold = behind || perThrow >= 0.5 ? 1.0 : 1.1;
    if (!bestHold || bestEv < curApprox * threshold) break;
    round.rolled.forEach((r, i) => {
      if (!!r.held !== !!bestHold[i]) G.toggleHold(run, i);
    });
    res = G.reroll(run);
    if (!res.ok) break;
  }
  const now = bestScoreNow(run);
  if (bot.snapshots) {
    bot.snapshots.push({
      rolled: JSON.parse(JSON.stringify(round.rolled)), dieIds: run.dice.map((d) => d.id), rerollsUsed: round.rerollsUsedThisThrow,
      throwsUsed: round.throwsUsed, throwsLeft: round.throwsLeft, rerollsLeft: round.rerollsLeft, kind: round.kind,
    });
    if (bot.snapshots.length > 24) bot.snapshots.shift();
  }
  // Die Hand wird aus den gehaltenen Würfeln gebildet: genau die Würfel der gewünschten Hand halten
  // (mit Klebrigen Fingern zusätzlich alle übrigen – sie zählen nicht, geben aber Punkte).
  if (now) holdForHand(run, now);
  res = G.scoreThrow(run, now ? now.handId : undefined);
  if (!res.ok) throw new Error('scoreThrow: ' + res.reason);
  return res;
}

function holdForHand(run, now) {
  const sticky = run.talismans.some((t) => t.id === 'sticky' && !t.disabled);
  run.round.rolled.forEach((r, i) => {
    const want = now.dice.includes(i) || sticky;
    if (!!r.held !== want) G.toggleHold(run, i);
  });
}

// ------------------------------------------------------------------ Laden

// Wert eines Talisman-Satzes: die letzten echten Würfe des Bots neu werten (leichte Kopie des Runs).
function lightClone(run) {
  return {
    ...run,
    rng: { ...run.rng, chance: { ...run.rng.chance } },
    dice: JSON.parse(JSON.stringify(run.dice)),
    talismans: JSON.parse(JSON.stringify(run.talismans)),
    stats: { ...run.stats },
  };
}

const PASSIVE_GAIN = {
  stamina: 1.22, tower: 1.08, sixth_sense: 1.18, second_wind: 1.06, hoard: 1.04, loaded: 0.94, stocking: 1.03, rebate: 1.02,
  // Teil 2: Wirkung außerhalb der Wertung bzw. begrenzte Lebensdauer
  piggy: 1.03, gold_vein: 1.01, ward_seal: 1.08, regular: 1.03, rummage: 1.04, compound: 1.04, star_throne: 1.3,
  time_loop: 1.2, fuse: 0.55,
};
const GROWTH_GAIN = { tally: 1.1, spirit: 1.15, tally_board: 1.05, momentum: 1.03, snowball: 1.12, milestone: 1.25, astronomer: 1.15, jinx: 1.03, shard_collector: 1.05 };

function configScore(run, bot, talismans) {
  const snaps = bot.snapshots.filter((sn) => sn.dieIds.length === run.dice.length);
  if (!snaps.length) return 1;
  let total = 0;
  for (const sn of snaps) {
    const base = lightClone(run);
    base.talismans = talismans.map((t) => JSON.parse(JSON.stringify(t)));
    base.dice.forEach((d, i) => {
      if (base.dice[i].id !== sn.dieIds[i]) return;
    });
    base.round = {
      kind: sn.kind || 'small', wardenId: null, target: 1e12, score: 0, throwsLeft: sn.throwsLeft || 1, rerollsLeft: sn.rerollsLeft === undefined ? 1 : sn.rerollsLeft,
      rolled: sn.rolled.map((r, i) => ({ ...r, faceIndex: Math.min(r.faceIndex, base.dice[i].faces.length - 1) })),
      rerollsUsedThisThrow: sn.rerollsUsed, rerollsUsed: sn.rerollsUsed, throwsUsed: sn.throwsUsed, playedHands: [], lastHandRank: -1,
      flags: { grudged: [], rebate: 0 },
    };
    base.round.rolled.forEach((r, i) => { r.v = base.dice[i].faces[r.faceIndex].v + (r.nudged || 0); });
    const hands = handsInThrow(base).slice(0, 3);
    let best = 0;
    const sticky = talismans.some((t) => t.id === 'sticky');
    for (const h of hands) {
      const c = lightClone(base);
      c.round = { ...base.round, flags: { grudged: [], rebate: 0 }, rolled: base.round.rolled.map((r, i) => ({ ...r, held: sticky || h.dice.includes(i) })) };
      const r = computeScore(c, h);
      if (r.total > best) best = r.total;
    }
    total += best;
  }
  let score = total / snaps.length;
  for (const t of talismans) score *= (PASSIVE_GAIN[t.id] || 1) * (t.state && Object.keys(t.state).length && GROWTH_GAIN[t.id] && !(t.state.n > 0) ? GROWTH_GAIN[t.id] : 1);
  return Math.max(1, score);
}

function fakeTalisman(id) {
  return { uid: 'eval-' + id, id, state: JSON.parse(JSON.stringify(TALISMANS[id].init || {})), disabled: false };
}

/** bester Gewinnfaktor, wenn Talisman id dazukommt (ggf. als Ersatz). → {gain, replace:uid|null} */
function talismanGain(run, bot, id) {
  const cur = run.talismans.slice();
  if (bot.fast) {
    // schnelle Heuristik (Tests): Preis als Stärke
    const val = (x) => (TALISMANS[x] ? TALISMANS[x].price : 0);
    if (cur.length < run.limits.talismans) return { gain: 1.1, replace: null };
    const worst = cur.slice().sort((a, b) => val(a.id) - val(b.id))[0];
    return val(id) >= val(worst.id) + 3 ? { gain: 1.2, replace: worst.uid } : { gain: 1, replace: null };
  }
  const now = configScore(run, bot, cur);
  if (cur.length < run.limits.talismans) {
    return { gain: configScore(run, bot, [...cur, fakeTalisman(id)]) / now, replace: null };
  }
  let best = { gain: 0, replace: null };
  cur.forEach((t, i) => {
    const next = cur.slice();
    next[i] = fakeTalisman(id);
    const g = configScore(run, bot, next) / now;
    if (g > best.gain) best = { gain: g, replace: t.uid };
  });
  return best;
}

// Positionsabhängige Talismane (Nachahmer, Leuchtturm, Dirigent) an die beste Stelle schieben.
const POSITIONAL = new Set(['copycat', 'lighthouse', 'conductor', 'grand_hall']);
function arrangeTalismans(run, bot) {
  if (bot.fast || !run.talismans.some((t) => POSITIONAL.has(t.id))) return;
  for (const t of run.talismans.filter((x) => POSITIONAL.has(x.id))) {
    const from = run.talismans.indexOf(t);
    let best = { score: configScore(run, bot, run.talismans), to: from };
    for (let to = 0; to < run.talismans.length; to++) {
      if (to === from) continue;
      const order = run.talismans.slice();
      order.splice(from, 1);
      order.splice(to, 0, t);
      const sc = configScore(run, bot, order);
      if (sc > best.score * 1.001) best = { score: sc, to };
    }
    if (best.to !== from) G.moveTalisman(run, from, best.to);
  }
}

function mainHand(run) {
  let best = 'pair';
  let bestN = -1;
  for (const [h, n] of Object.entries(run.handPlays)) {
    if (h === 'scatter') continue;
    const v = n * (HANDS[h].rank + 2);
    if (v > bestN) {
      bestN = v;
      best = h;
    }
  }
  return best;
}

function faceTargets(run, count) {
  // höchste Augen ohne Prägung auf verschiedenen Würfeln
  const out = [];
  const cands = [];
  run.dice.forEach((d, di) => d.faces.forEach((f, fi) => {
    if (!f.mark && f.v > 0) cands.push({ die: di, face: fi, v: f.v });
  }));
  cands.sort((a, b) => b.v - a.v || a.die - b.die);
  const used = new Set();
  for (const c of cands) {
    if (out.length >= count) break;
    if (used.has(c.die)) continue;
    used.add(c.die);
    out.push({ die: c.die, face: c.face });
  }
  return out;
}

const RUN_HANDS = new Set(['smallrun', 'bigrun', 'skyladder']);
/** Wunsch-Augenzahl des Bots für einen Würfel: höchste Seite; bei Straßen-Haupthand keine (→ null). */
function wantValue(run, die) {
  if (RUN_HANDS.has(mainHand(run))) return null;
  return die.sides;
}
/** Bleiziel: Fläche mit der Wunsch-Augenzahl auf einem Würfel ohne Blei (Bot beschwert höchstens 1 Fläche je Würfel). */
function leadTarget(run) {
  for (let di = 0; di < run.dice.length; di++) {
    const d = run.dice[di];
    const want = wantValue(run, d);
    if (want == null || G.leadCount(d)) continue;
    const fi = d.faces.findIndex((f) => f.v === want && f.mark !== 'star');
    if (fi >= 0) return { die: di, face: fi };
  }
  return null;
}

/** Werkstatt-Heuristik: (1) schwache Fläche (1/2) auf die Wunsch-Augenzahl, (2) Blei auf die Wunsch-Fläche,
 *  (3) Rubin/Azur auf die Wunsch-Fläche. Nur mit Geld über der Reserve (nach Talismankäufen). */
function useWorkshop(run, bot, reserve) {
  if (!bot.workshop) return;
  for (let guard = 0; guard < 6; guard++) {
    const plans = [];
    run.dice.forEach((d, di) => {
      const want = wantValue(run, d);
      if (want == null) return;
      const fi = d.faces.findIndex((f) => f.v > 0 && f.v <= 2 && !f.mark);
      if (fi >= 0 && d.faces.filter((f) => f.v === want).length < 3) plans.push({ die: di, face: fi, action: 'value', value: want, pri: 3 });
      const wf = d.faces.findIndex((f) => f.v === want && f.mark !== 'star');
      if (wf >= 0 && !G.leadCount(d)) plans.push({ die: di, face: wf, action: 'lead', pri: 2 });
      if (wf >= 0 && !d.faces[wf].mark) plans.push({ die: di, face: wf, action: 'mark:ruby', pri: 1 });
    });
    plans.sort((a, b) => b.pri - a.pri || a.die - b.die);
    let done = false;
    for (const p of plans) {
      const a = G.workshopActions(run, p.die, p.face).find((x) => x.id === p.action);
      if (!a || !a.enabled || run.money - a.price < reserve + 4) continue;
      if (G.workshop(run, p).ok) { bot.workshopSpent = (bot.workshopSpent || 0) + a.price; done = true; break; }
    }
    if (!done) return;
  }
}

/** Ziel für ein Verbrauchsgut wählen; null = nicht benutzen (verkaufen). */
function chooseTarget(run, id) {
  const def = CONSUMABLES[id];
  if (def.kind === 'star') return { target: null };
  switch (id) {
    case 't_stone':
    case 't_shaper':
    case 't_nudge':
    case 't_flip':
      return null;
    case 't_chisel': {
      for (let di = 0; di < run.dice.length; di++) {
        const d = run.dice[di];
        const fi = d.faces.findIndex((f) => f.v > 0 && f.v <= 2 && f.mark !== 'star');
        if (fi >= 0) return { target: { die: di, face: fi, value: d.sides } };
      }
      return null;
    }
    case 't_mirror': {
      for (let di = 0; di < run.dice.length; di++) {
        const d = run.dice[di];
        let hi = -1;
        let lo = -1;
        d.faces.forEach((f, fi) => {
          if (hi < 0 || f.v > d.faces[hi].v) hi = fi;
          if (lo < 0 || f.v < d.faces[lo].v) lo = fi;
        });
        if (d.faces[hi].v > d.faces[lo].v + 2) return { target: { faces: [{ die: di, face: hi }, { die: di, face: lo }] } };
      }
      return null;
    }
    case 't_lead': {
      const t = leadTarget(run);
      return t ? { target: t } : null;
    }
    case 'm_prism':
    case 'm_crystal': {
      const di = run.dice.findIndex((d) => !d.material);
      return di >= 0 ? { target: { die: di } } : null;
    }
    case 'm_star': {
      for (let di = 0; di < run.dice.length; di++) {
        const fi = run.dice[di].faces.findIndex((f) => f.v === 1 && f.mark !== 'star');
        if (fi >= 0) return { target: { die: di, face: fi } };
      }
      return null;
    }
    case 't_coin':
    case 'm_phantom':
      return { target: null };
    case 'm_wish':
      return run.money <= 6 ? { target: null } : null;
    case 't_seer':
      return run.consumables.length < run.limits.consumables ? { target: null } : null;
    case 'm_double':
    case 'm_soul':
      return run.talismans.length < run.limits.talismans ? { target: null } : null;
    default: {
      if (def.target && (def.target.type === 'face' || def.target.type === 'faces')) {
        const fs = faceTargets(run, def.target.count || 1);
        if (!fs.length) return null;
        return { target: def.target.type === 'face' ? fs[0] : { faces: fs } };
      }
      return null;
    }
  }
}

function useInventory(run) {
  for (const c of [...run.consumables]) {
    const t = chooseTarget(run, c.id);
    if (t) {
      const r = G.useConsumable(run, c.uid, t.target);
      if (!r.ok) G.sell(run, { kind: 'consumable', uid: c.uid });
    } else if (run.phase === 'shop' || run.phase === 'blinds') {
      G.sell(run, { kind: 'consumable', uid: c.uid });
    }
  }
}

function handlePack(run, bot) {
  const pack = run.pack;
  const choices = pack.choices.map((o, i) => ({ o, i })).filter((x) => !x.o.sold);
  let pick = null;
  if (choices[0] && choices[0].o.kind === 'talisman') {
    let best = null;
    for (const c of choices) {
      const g = talismanGain(run, bot, c.o.id);
      if (!best || g.gain > best.g.gain) best = { c, g };
    }
    if (best && best.g.gain >= (best.g.replace ? 1.12 : 1.0)) {
      if (best.g.replace) G.sell(run, { kind: 'talisman', uid: best.g.replace });
      pick = { i: best.c.i };
    }
  } else if (choices[0] && choices[0].o.kind === 'die') {
    const score = (d) => d.faces.filter((f) => f.mark && f.mark !== 'stone').length + (d.material ? 1 : 0) - (d.sides !== 6 ? 1 : 0);
    choices.sort((a, b) => score(b.o.die) - score(a.o.die));
    const plain = run.dice.findIndex((d) => !d.src && !d.material && d.faces.every((f) => !f.mark));
    if (plain >= 0 && score(choices[0].o.die) > 0) pick = { i: choices[0].i, target: { die: plain } };
  } else {
    const main = mainHand(run);
    const ranked = choices.map((x) => {
      const def = CONSUMABLES[x.o.id];
      let v = 1;
      if (def.kind === 'star') v = def.hand === main ? 10 : HANDS[def.hand].rank >= 1 && HANDS[def.hand].rank <= 6 ? 4 : 1;
      if (def.kind === 'mystic') v = { m_soul: 9, m_crystal: 7, m_prism: 6, m_star: 6, m_double: 5, m_phantom: 5, m_wish: 3 }[def.id] || 2;
      if (def.kind === 'tool') v = { t_glass: 6, t_ruby: 5, t_chisel: 5, t_echo: 5, t_azure: 4, t_coin: 4, t_gold: 3, t_mirror: 3, t_clover: 3, t_lead: 3, t_seer: 3 }[def.id] || 0;
      return { ...x, v };
    });
    ranked.sort((a, b) => b.v - a.v);
    for (const x of ranked) {
      const def = CONSUMABLES[x.o.id];
      if (def.kind === 'star') {
        pick = { i: x.i };
        break;
      }
      const t = chooseTarget(run, x.o.id);
      if (t) {
        pick = { i: x.i, target: t.target };
        break;
      }
    }
  }
  if (pick) {
    const r = G.pickFromPack(run, pick.i, pick.target);
    if (r.ok) return;
  }
  G.skipPack(run);
}

function handleShop(run, bot) {
  useInventory(run);
  const reserve = run.ante <= 1 ? 0 : Math.min(bot.reserve, 5 * run.ante);
  for (let guard = 0; guard < 30; guard++) {
    if (run.phase !== 'shop') return;
    let acted = false;
    const s = run.shop;
    // Privileg
    if (s.voucher && !s.voucher.sold && run.money >= s.voucher.price + reserve && bot.vouchers.includes(s.voucher.id)) {
      if (G.buy(run, { section: 'voucher', index: 0 }).ok) acted = true;
    }
    // Talismane (nach echtem Nutzen)
    s.offers.forEach((o, i) => {
      if (acted || o.sold || o.kind !== 'talisman') return;
      if (run.money < o.price) return;
      const g = talismanGain(run, bot, o.id);
      const need = g.replace ? 1.12 : 1.03;
      if (g.gain < need) return;
      if (g.replace) G.sell(run, { kind: 'talisman', uid: g.replace });
      if (G.buy(run, i).ok) acted = true;
    });
    if (acted) continue;
    // Sternbilder für die Haupthand
    const main = mainHand(run);
    s.offers.forEach((o, i) => {
      if (acted || o.sold || o.kind !== 'consumable') return;
      const def = CONSUMABLES[o.id];
      const want = def.kind === 'star' ? def.hand === main || bot.anyStar || (run.ante >= 2 && G.contains(main, def.hand) && run.money - o.price >= 10) : chooseTarget(run, o.id) !== null;
      if (want && run.money - o.price >= reserve && run.consumables.length < run.limits.consumables) {
        if (G.buy(run, i).ok) {
          acted = true;
          useInventory(run);
        }
      }
    });
    if (acted) continue;
    // Beutel
    s.packs.forEach((o, i) => {
      if (acted || o.sold) return;
      const p = G.PACKS[o.id];
      const want = p.kind === 'talisman' ? true : p.kind !== 'dice' || bot.dicePacks;
      if (want && run.money - o.price >= reserve + 2) {
        const r = G.buy(run, { section: 'packs', index: i });
        if (r.ok) {
          acted = true;
          while (run.phase === 'pack') handlePack(run, bot);
        }
      }
    });
    if (acted) continue;
    // Neu mischen, wenn Platz und Geld
    const slotFree = run.talismans.length < run.limits.talismans;
    if (s.freeRerolls > 0 || (slotFree && run.money >= s.rerollCost + reserve + 6) || (run.ante >= 2 && run.money >= s.rerollCost + bot.richAt)) {
      if (G.shopReroll(run).ok) continue;
    }
    break;
  }
  useWorkshop(run, bot, reserve);
  useInventory(run);
  arrangeTalismans(run, bot);
}

// ------------------------------------------------------------------ Lauf

export function playRun(seed, opts = {}) {
  const run = G.newRun({ seed, cup: opts.cup || 'wood', stake: opts.stake || 1 });
  const bot = {
    rng: makeStream(hashSeed(`bot:${seed}`)),
    samples: opts.samples || (opts.fast ? 4 : 10),
    reserve: opts.reserve === undefined ? 15 : opts.reserve,
    vouchers: ['v_cup', 'v_cup2', 'v_hand', 'v_slot', 'v_slot2', 'v_interest', 'v_haggle', 'v_sixth', 'v_shop'],
    anyStar: false,
    dicePacks: true,
    handBias: {},
    snapshots: [],
    fast: !!opts.fast,
    richAt: opts.richAt === undefined ? 22 : opts.richAt,
    workshop: opts.workshop !== false,
  };
  const log = [];
  const trace = { anteMoney: {}, anteBest: {}, anteThrows: {} };
  let steps = 0;
  const owned = new Map(); // id → Einsatz des ersten Besitzes
  while (steps++ < 5000) {
    for (const t of run.talismans) if (!owned.has(t.id)) owned.set(t.id, run.ante);
    // Talisman-Vorlieben grob aktualisieren
    bot.handBias = {};
    for (const t of run.talismans) {
      if (t.id === 'ladder' || t.id === 'chain') bot.handBias.smallrun = (bot.handBias.smallrun || 0) + 3;
      if (t.id === 'triad') bot.handBias.triple = (bot.handBias.triple || 0) + 3;
      if (t.id === 'pentagram') bot.handBias.pasch = (bot.handBias.pasch || 0) + 10;
      const BIAS = { highway: ['bigrun', 6], footpath: ['smallrun', 3], topping_out: ['fullhouse', 5], gang_of_four: ['quad', 5],
        double_decker: ['twopair', 3], cadence: ['parity', 4], loner: ['scatter', 2] };
      if (BIAS[t.id]) bot.handBias[BIAS[t.id][0]] = (bot.handBias[BIAS[t.id][0]] || 0) + BIAS[t.id][1];
    }
    switch (run.phase) {
      case 'blinds': {
        if (run.vouchers.includes('v_ban') && run.wardenRerolledAnte !== run.ante && ['wall', 'abyss', 'lonely'].includes(run.wardens.current)) G.rerollWarden(run);
        trace.anteMoney[run.ante] = trace.anteMoney[run.ante] ?? run.money;
        const r = G.startBlind(run);
        if (!r.ok) throw new Error('startBlind: ' + r.reason);
        break;
      }
      case 'round': {
        const r = playThrow(run, bot);
        if (r.result.cleared === false && run.phase === 'lost') bot.lostAnte = run.ante;
        trace.anteBest[run.ante] = Math.max(trace.anteBest[run.ante] || 0, r.result.total);
        trace.anteThrows[run.ante] = (trace.anteThrows[run.ante] || []);
        trace.anteThrows[run.ante].push(r.result.total);
        break;
      }
      case 'cashout':
        G.cashOut(run);
        break;
      case 'shop':
        handleShop(run, bot);
        if (run.phase === 'shop') G.leaveShop(run);
        break;
      case 'pack':
        handlePack(run, bot);
        break;
      case 'won':
      case 'lost':
        return { run, won: run.phase === 'won', ante: run.ante, trace, log, owned: [...owned.keys()], ownedAt: Object.fromEntries(owned), workshopSpent: bot.workshopSpent || 0 };
      default:
        throw new Error('Unbekannte Phase ' + run.phase);
    }
  }
  throw new Error('Lauf hängt fest');
}

// ------------------------------------------------------------------ CLI

function parseArgs(argv) {
  const a = { runs: 200, seed: 'SIM', cup: 'wood', stake: 1, verbose: false, byTalisman: false, minRuns: 5 };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--runs') a.runs = +argv[++i];
    else if (k === '--seed') a.seed = argv[++i];
    else if (k === '--cup') a.cup = argv[++i];
    else if (k === '--stake') a.stake = +argv[++i];
    else if (k === '--samples') a.samples = +argv[++i];
    else if (k === '--verbose') a.verbose = true;
    else if (k === '--by-talisman') a.byTalisman = true;
    else if (k === '--min-runs') a.minRuns = +argv[++i];
    else if (k === '--no-workshop') a.workshop = false;
  }
  return a;
}

function main() {
  const a = parseArgs(process.argv);
  const t0 = process.hrtime.bigint();
  const reached = {};
  let wins = 0;
  const wardenLoss = {};
  const blindLoss = { small: 0, big: 0, warden: 0 };
  const anteThrows = {};
  const anteMoney = {};
  const talismanWins = {};
  const talismanSeen = {};
  const ownedRuns = {};
  const ownedWins = {};
  const ownedAnte = {};
  const firstAnte = {};
  const finals = [];
  let wsSpent = 0;
  let wsUses = 0;
  for (let i = 0; i < a.runs; i++) {
    const seed = `${a.seed}-${i}`;
    const r = playRun(seed, { cup: a.cup, stake: a.stake, samples: a.samples, workshop: a.workshop });
    wsSpent += r.workshopSpent || 0;
    wsUses += r.run.stats.workshopUses || 0;
    reached[r.ante] = (reached[r.ante] || 0) + 1;
    if (r.won) wins++;
    else {
      const lt = r.run.stats.lostTo;
      if (lt) {
        blindLoss[lt.blind] = (blindLoss[lt.blind] || 0) + 1;
        if (lt.wardenId) wardenLoss[lt.wardenId] = (wardenLoss[lt.wardenId] || 0) + 1;
      }
    }
    for (const [ante, list] of Object.entries(r.trace.anteThrows)) {
      (anteThrows[ante] = anteThrows[ante] || []).push(...list);
    }
    for (const [ante, m] of Object.entries(r.trace.anteMoney)) (anteMoney[ante] = anteMoney[ante] || []).push(m);
    finals.push({ ante: r.ante, won: r.won });
    for (const id of r.owned) {
      (firstAnte[id] = firstAnte[id] || []).push(r.ownedAt[id]);
      ownedRuns[id] = (ownedRuns[id] || 0) + 1;
      if (r.won) ownedWins[id] = (ownedWins[id] || 0) + 1;
      ownedAnte[id] = (ownedAnte[id] || 0) + r.ante;
    }
    for (const t of r.run.talismans) {
      talismanSeen[t.id] = (talismanSeen[t.id] || 0) + 1;
      if (r.won) talismanWins[t.id] = (talismanWins[t.id] || 0) + 1;
    }
    if (a.verbose) {
      console.log(`${seed}: ${r.won ? 'SIEG' : 'Niederlage'} Einsatz ${r.ante} ${r.won ? '' : JSON.stringify(r.run.stats.lostTo)} | $${r.run.money} | ${r.run.talismans.map((t) => t.id).join(',')} | best ${r.run.stats.bestThrow}`);
    }
  }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const pct = (n) => `${((100 * n) / a.runs).toFixed(1)} %`;
  console.log(`\nPasch-Sim: ${a.runs} Läufe, Becher ${a.cup}, Stufe ${a.stake}, Seed ${a.seed} (${(ms / 1000).toFixed(1)} s)`);
  console.log(`Siegquote: ${pct(wins)}`);
  console.log(`Werkstatt: ${a.workshop === false ? 'aus' : `Ø ${(wsUses / a.runs).toFixed(1)} Aktionen, Ø $${(wsSpent / a.runs).toFixed(1)} je Lauf`}`);
  console.log('Endstation (Einsatz, bei dem verloren wurde bzw. 8 = gewonnen/verloren in 8):');
  for (const k of Object.keys(reached).sort((x, y) => x - y)) console.log(`  Einsatz ${k}: ${reached[k]} (${pct(reached[k])})`);
  let survived = a.runs;
  const keys = Object.keys(reached).map(Number).sort((x, y) => x - y);
  console.log('Einsatz geschafft:');
  for (let ante = 1; ante <= 8; ante++) {
    const lostHere = ante === 8 ? a.runs - wins - keys.filter((k) => k < 8).reduce((s, k) => s + reached[k], 0) : reached[ante] || 0;
    survived -= lostHere;
    console.log(`  ${ante}: ${pct(survived)}`);
  }
  console.log('Niederlagen nach Partie:', blindLoss);
  console.log('Niederlagen nach Wächter:', Object.entries(wardenLoss).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k}:${v}`).join(' '));
  console.log('Punkte je Wurf (Median / Mittel) und Geld zu Beginn je Einsatz:');
  for (const ante of Object.keys(anteThrows).sort((x, y) => x - y)) {
    const l = anteThrows[ante].slice().sort((x, y) => x - y);
    const med = l[Math.floor(l.length / 2)];
    const mean = l.reduce((s, x) => s + x, 0) / l.length;
    const m = anteMoney[ante] || [];
    const mm = m.length ? m.reduce((s, x) => s + x, 0) / m.length : 0;
    console.log(`  Einsatz ${ante}: ${Math.round(med)} / ${Math.round(mean)}  (Ziel Basis ${G.anteBase(+ante)})  $${mm.toFixed(1)}`);
  }
  if (a.verbose || a.byTalisman) {
    const base = wins / a.runs;
    console.log(`Je Talisman (irgendwann besessen): Läufe / Siegquote / Ø End-Einsatz (gesamt ${(100 * base).toFixed(1)} %), min. ${a.minRuns} Läufe:`);
    // Erwartete Siegquote eines Laufs, der Einsatz e erreicht hat (fairer Vergleich: späte Käufe überleben länger)
    const winFrom = (e) => {
      const reach = finals.filter((f) => f.ante >= e);
      return reach.length ? reach.filter((f) => f.won).length / reach.length : 0;
    };
    const rows = Object.keys(ownedRuns).filter((id) => ownedRuns[id] >= a.minRuns)
      .map((id) => {
        const exp = firstAnte[id].reduce((acc, e) => acc + winFrom(e), 0) / firstAnte[id].length;
        const wr = (ownedWins[id] || 0) / ownedRuns[id];
        return { id, n: ownedRuns[id], wr, ante: ownedAnte[id] / ownedRuns[id], exp, lift: exp > 0 ? wr / exp : 0 };
      })
      .sort((x, y) => y.lift - x.lift);
    console.log('  (Lift = Siegquote mit Talisman ÷ Siegquote aller Läufe, die den Einsatz des ersten Besitzes erreicht haben)');
    for (const r of rows) console.log(`  ${r.id.padEnd(16)} ${String(r.n).padStart(4)}  ${(100 * r.wr).toFixed(1).padStart(5)} %  ${r.ante.toFixed(2)}  erw. ${(100 * r.exp).toFixed(1).padStart(5)} %  Lift ${r.lift.toFixed(2)}${r.lift > 1.6 && r.n >= 20 ? '  <-- Ausreißer?' : ''}`);
    const never = G.TALISMAN_IDS.filter((id) => !ownedRuns[id]);
    if (never.length) console.log('  nie besessen:', never.join(' '));
  }
  if (a.verbose) {
    console.log('Talismane am Ende (Anzahl / davon Siege):');
    for (const [id, n] of Object.entries(talismanSeen).sort((x, y) => y[1] - x[1])) console.log(`  ${id}: ${n} / ${talismanWins[id] || 0}`);
  }
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isMain) main();

/** Für Experimente: einen Wurf mit der Bot-Strategie spielen. */
export function playThrowExport(run, opts = {}) {
  const bot = { rng: makeStream(hashSeed(`exp:${run.seed}:${run.round.throwsLeft}`)), samples: opts.samples || 10, handBias: {} };
  return playThrow(run, bot);
}
