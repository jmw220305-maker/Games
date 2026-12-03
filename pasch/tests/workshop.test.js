// Blei pro Fläche (Face.weight), Bleiguss, Migration alter Stände und die Würfelwerkstatt im Laden.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../src/game/index.js';
import { makeStream } from '../src/core/rng.js';
import { rollFaceIndex, randomSpecialDie, migrateDie } from '../src/game/dice.js';
import { addConsumable } from '../src/game/inventory.js';
import { roundRun, giveTalisman } from './helpers.js';

function shopRun(seed = 'werk', money = 100) {
  const run = roundRun({ seed, values: [6, 6, 6, 6, 6], target: 1 });
  G.scoreThrow(run);
  assert.ok(G.cashOut(run).ok);
  run.money = money;
  return run;
}
const act = (run, id, die = 0, face = 0) => G.workshopActions(run, die, face).find((a) => a.id === id);

test('Blei: Gewicht je Fläche, Wurfverteilung, Wahrscheinlichkeit', () => {
  const run = G.newRun({ seed: 'blei' });
  const die = run.dice[0];
  die.faces[2].weight = G.LEAD_WEIGHT;
  assert.deepEqual(G.faceWeights(die), [1, 1, 3, 1, 1, 1]);
  assert.equal(G.faceChance(die, 2), 3 / 8);
  assert.equal(G.faceChance(die, 0), 1 / 8);
  const s = makeStream(12345);
  const n = 40000;
  let hits = 0;
  for (let k = 0; k < n; k++) if (rollFaceIndex(s, die) === 2) hits++;
  assert.ok(Math.abs(hits / n - 3 / 8) < 0.015, `Bleifläche ${hits / n}`);
  // Obergrenze: floor(Seiten/2) → alle Bleiflächen zusammen höchstens 75 %
  assert.equal(G.maxLeadFaces({ sides: 4, faces: [1, 2, 3, 4] }), 2);
  assert.equal(G.maxLeadFaces(die), 3);
  assert.equal(G.maxLeadFaces({ sides: 8, faces: Array(8) }), 4);
  die.faces[0].weight = 3;
  die.faces[1].weight = 3;
  assert.equal(G.faceChance(die, 0) + G.faceChance(die, 1) + G.faceChance(die, 2), 0.75);
});

test('Bleiguss: eine gewählte Fläche, Material bleibt, nicht doppelt, Obergrenze, auch Phantom', () => {
  const run = G.newRun({ seed: 'guss' });
  run.limits.consumables = 9;
  run.dice[1].material = 'crystal';
  const use = (target) => G.useConsumable(run, addConsumable(run, 't_lead').uid, target);
  let r = use({ die: 1, face: 4 });
  assert.ok(r.ok, r.reason);
  assert.equal(run.dice[1].material, 'crystal');
  assert.equal(run.dice[1].faces[4].weight, 3);
  assert.equal(run.dice[1].faces.filter((f) => f.weight > 1).length, 1, 'nur die gewählte Fläche');
  const fc = r.events.find((e) => e.type === 'faceChange');
  assert.equal(fc.faceIndex, 4);
  assert.equal(fc.chance, 3 / 8);
  const before = run.consumables.length;
  r = use({ die: 1, face: 4 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /schon aus Blei/);
  assert.equal(run.consumables.length, before + 1, 'Fehlschlag verbraucht nichts');
  run.consumables = [];
  assert.ok(use({ die: 1, face: 0 }).ok);
  assert.ok(use({ die: 1, face: 1 }).ok);
  r = use({ die: 1, face: 2 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /Höchstens 3 Bleiflächen/);
  run.consumables = [];
  run.dice[2].material = 'phantom';
  assert.ok(use({ die: 2, face: 5 }).ok, 'Phantom-Flächen dürfen Blei bekommen');
  assert.equal(run.dice[2].material, 'phantom');
});

test('Blei überlebt Meißel, Former, Glasbruch; Prisma/Kristall lassen Phantom in Ruhe', () => {
  const run = G.newRun({ seed: 'combo' });
  run.limits.consumables = 9;
  const use = (id, target) => G.useConsumable(run, addConsumable(run, id).uid, target);
  run.dice[0].faces[5].weight = 3;
  assert.ok(use('t_chisel', { die: 0, face: 5, value: 1 }).ok);
  assert.deepEqual(run.dice[0].faces[5], { v: 1, mark: null, weight: 3 });
  assert.ok(use('t_shaper', { die: 0 }).ok);
  assert.deepEqual(G.faceWeights(run.dice[0]), [1, 1, 1, 1, 1, 3, 1, 1], 'neue Flächen 7/8 ohne Blei, Blei wandert nicht');
  run.dice[3].material = 'phantom';
  let r = use('m_prism', { die: 3 });
  assert.equal(r.ok, false);
  assert.equal(run.dice[3].material, 'phantom');
  r = use('m_crystal', { die: 3 });
  assert.equal(r.ok, false);
  // Glas zerspringt → Fläche leer, Blei bleibt
  const rr = roundRun({ seed: 'glas', values: [6, 6, 1, 2, 3], marks: ['glass', 'glass'], held: [0, 1] });
  rr.dice[0].faces[5].weight = 3;
  let shattered = false;
  for (let k = 0; k < 40 && !shattered; k++) {
    rr.rng.chance = { s: 1000 + k };
    const copy = G.loadRun(G.serializeRun(rr));
    const res = G.scoreThrow(copy);
    if (res.result.steps.some((s) => s.type === 'shatter' && s.dieIndex === 0)) {
      shattered = true;
      assert.equal(copy.dice[0].faces[5].v, 0);
      assert.equal(copy.dice[0].faces[5].weight, 3);
    }
  }
  assert.ok(shattered, 'Glas ist in 40 Versuchen einmal zersprungen');
});

test('Bleifuß: je gewerteter Bleifläche, nicht je Würfel', () => {
  const run = roundRun({ values: [6, 6, 6, 2, 3], held: [0, 1, 2], talismans: ['leadfoot'] });
  run.dice[0].faces[5].weight = 3;
  run.dice[1].faces[0].weight = 3; // Würfel 1 hat Blei, zeigt aber eine normale Fläche
  const res = G.scoreThrow(run);
  const lf = res.result.steps.filter((s) => s.source.kind === 'talisman' && s.type === 'chips');
  assert.equal(lf.length, 1);
  assert.equal(lf[0].dieIndex, 0);
});

test('Migration: Material „lead“ → Bleifläche auf der höchsten Fläche (Schale, offener Würfelbeutel)', () => {
  const run = G.newRun({ seed: 'alt' });
  run.dice[0].material = 'lead';
  run.dice[1].material = 'lead';
  run.dice[1].faces[0].v = 9; // höchste Fläche ist Index 0
  run.pack = { packId: 'p_dice', picksLeft: 1, returnPhase: 'shop', choices: [{ kind: 'die', id: 'die', price: 0, sold: false, die: { id: 'dx', sides: 4, material: 'lead', faces: [1, 2, 3, 4].map((v) => ({ v, mark: null })) } }] };
  run.shop = { offers: [], packs: [], voucher: null, rerollCost: 5, rerolls: 0, freeRerolls: 0, sale: false };
  const old = JSON.parse(JSON.stringify(run));
  const loaded = G.loadRun(JSON.stringify(old));
  assert.equal(loaded.dice[0].material, null);
  assert.deepEqual(G.faceWeights(loaded.dice[0]), [1, 1, 1, 1, 1, 3]);
  assert.deepEqual(G.faceWeights(loaded.dice[1]), [3, 1, 1, 1, 1, 1]);
  assert.deepEqual(G.faceWeights(loaded.pack.choices[0].die), [1, 1, 1, 3]);
  assert.equal(loaded.shop.workshopUses, 0);
  // idempotent
  const again = G.loadRun(G.serializeRun(loaded));
  assert.deepEqual(again.dice, loaded.dice);
  assert.equal(migrateDie({ id: 'x', sides: 6, material: 'bone', faces: [] }).material, 'bone');
});

test('Würfelbeutel: kein Blei-Material mehr, Bleiflächen kommen vor', () => {
  const run = G.newRun({ seed: 'beutel' });
  const s = makeStream(99);
  let lead = 0;
  for (let k = 0; k < 400; k++) {
    const d = randomSpecialDie(run, s);
    assert.notEqual(d.material, 'lead');
    const n = d.faces.filter((f) => f.weight > 1).length;
    assert.ok(n <= G.maxLeadFaces(d));
    if (n) lead++;
  }
  assert.ok(lead > 60 && lead < 180, `Würfel mit Blei: ${lead}`);
  assert.equal(G.MATERIAL_INFO.lead, undefined);
});

test('Werkstatt: Aktionsliste, Preise, Gründe', () => {
  const run = shopRun();
  const list = G.workshopActions(run, 0, 5);
  const ids = list.map((a) => a.id);
  assert.deepEqual(ids, ['value', 'mark:gold', 'mark:ruby', 'mark:azure', 'mark:star', 'mark:echo', 'mark:glass', 'mark:stone', 'mark:clover', 'lead']);
  assert.deepEqual(act(run, 'value', 0, 5).values, [1, 2, 3, 4, 5]);
  assert.equal(act(run, 'value').price, G.WORKSHOP_PRICES.value);
  assert.equal(act(run, 'mark:star').price, G.WORKSHOP_PRICES.mark.star);
  assert.equal(act(run, 'lead').price, G.WORKSHOP_PRICES.lead);
  assert.ok(list.every((a) => a.enabled));
  run.dice[0].faces[0].mark = 'ruby';
  run.dice[0].faces[0].weight = 3;
  assert.equal(act(run, 'mark:ruby').enabled, false);
  assert.match(act(run, 'mark:ruby').reason, /Schon Rubin/);
  assert.match(act(run, 'mark:gold').label, /ersetzt Rubin/);
  assert.equal(act(run, 'unmark').price, 1);
  assert.equal(act(run, 'unlead').price, 1);
  assert.equal(act(run, 'lead').enabled, false);
  run.money = 2;
  assert.equal(act(run, 'value').enabled, false);
  assert.equal(act(run, 'value').reason, 'Nicht genug Geld');
  assert.equal(act(run, 'unmark').enabled, true);
  // nur im Laden, gültige Indizes
  assert.deepEqual(G.workshopActions(run, 9, 0), []);
  assert.deepEqual(G.workshopActions(run, 0, 9), []);
  const r2 = G.newRun({ seed: 'x' });
  assert.deepEqual(G.workshopActions(r2, 0, 0), []);
  assert.match(G.workshop(r2, { die: 0, face: 0, action: 'lead' }).reason, /nur im Laden/);
});

test('Werkstatt: alle Aktionen wirken auf genau eine Fläche, Geld, Events', () => {
  const run = shopRun('alle', 200);
  const snap = () => JSON.stringify(run.dice.map((d, i) => (i === 0 ? d.faces.filter((_, k) => k !== 2) : d)));
  const others = snap();
  let r = G.workshop(run, { die: 0, face: 2, action: 'value', value: 6 });
  assert.ok(r.ok, r.reason);
  assert.equal(run.dice[0].faces[2].v, 6);
  assert.equal(r.price, G.WORKSHOP_PRICES.value);
  assert.deepEqual(r.events[0], { type: 'money', amount: -G.WORKSHOP_PRICES.value, reason: 'Werkstatt' });
  const fc = r.events[1];
  assert.equal(fc.type, 'faceChange');
  assert.deepEqual(fc.before, { v: 3, mark: null, weight: 1 });
  assert.equal(fc.v, 6);
  r = G.workshop(run, { die: 0, face: 2, action: 'mark:ruby' });
  assert.ok(r.ok);
  assert.equal(run.dice[0].faces[2].mark, 'ruby');
  r = G.workshop(run, { die: 0, face: 2, action: 'mark:star' });
  assert.ok(r.ok);
  assert.equal(run.dice[0].faces[2].mark, 'star');
  r = G.workshop(run, { die: 0, face: 2, action: 'lead' });
  assert.ok(r.ok);
  assert.equal(run.dice[0].faces[2].weight, 3);
  assert.equal(r.events[1].chance, 3 / 8);
  r = G.workshop(run, { die: 0, face: 2, action: 'unmark' });
  assert.ok(r.ok);
  assert.equal(run.dice[0].faces[2].mark, null);
  r = G.workshop(run, { die: 0, face: 2, action: 'unlead' });
  assert.ok(r.ok);
  assert.equal(run.dice[0].faces[2].weight, undefined);
  assert.equal(snap(), others, 'andere Flächen und Würfel unverändert');
  assert.equal(run.shop.workshopUses, 6);
  assert.equal(run.stats.workshopUses, 6);
  // ungültig
  assert.equal(G.workshop(run, { die: 0, face: 2, action: 'value', value: 6 }).ok, false, 'gleicher Wert');
  assert.equal(G.workshop(run, { die: 0, face: 2, action: 'value', value: 7 }).ok, false, 'zu groß');
  assert.equal(G.workshop(run, { die: 0, face: 2, action: 'unmark' }).ok, false, 'keine Prägung da');
  assert.equal(G.workshop(run, { die: 0, face: 2, action: 'mark:foo' }).ok, false);
  assert.equal(run.shop.workshopUses, 6, 'Fehlschläge zählen nicht');
  // W8 nach Former: Werte bis 8
  run.dice[1].sides = 8;
  run.dice[1].faces.push({ v: 7, mark: null }, { v: 8, mark: null });
  assert.ok(G.workshop(run, { die: 1, face: 0, action: 'value', value: 8 }).ok);
});

test('Werkstatt: Preissteigerung je Aktion, Reset im nächsten Laden, Feilscher, kein Ausverkauf, zu wenig Geld', () => {
  const run = shopRun('preis', 100);
  const m0 = run.money;
  const prices = [];
  for (let k = 0; k < 4; k++) {
    const r = G.workshop(run, { die: k, face: 0, action: 'mark:gold' });
    assert.ok(r.ok, r.reason);
    prices.push(r.price);
  }
  assert.deepEqual(prices, [5, 6, 7, 8]);
  assert.equal(run.money, m0 - 26);
  assert.equal(act(run, 'unmark').price, 1 + 4, 'auch Entfernen wird teurer');
  // nächster Laden: zurück auf Grundpreis
  assert.ok(G.leaveShop(run).ok);
  assert.ok(G.startBlind(run).ok);
  assert.ok(G.beginThrow(run).ok);
  run.round.score = run.round.target;
  run.round.rolled.forEach((r) => (r.held = true));
  G.scoreThrow(run);
  assert.equal(run.phase, 'cashout');
  assert.ok(G.cashOut(run).ok);
  assert.equal(run.shop.workshopUses, 0);
  assert.equal(act(run, 'mark:gold', 4).price, 5);
  // Feilscher −25 %, Ausverkauf wirkt NICHT
  run.vouchers.push('v_haggle');
  run.shop.sale = true;
  assert.equal(act(run, 'mark:star', 4).price, Math.floor(9 * 0.75));
  assert.equal(act(run, 'value', 4).price, Math.floor(G.WORKSHOP_PRICES.value * 0.75));
  // zu wenig Geld
  run.money = 1;
  const r = G.workshop(run, { die: 4, face: 0, action: 'mark:ruby' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'Nicht genug Geld');
  assert.equal(run.money, 1);
  assert.equal(run.dice[4].faces[0].mark, null);
});

test('Werkstatt: Obergrenze Blei wie Bleiguss, Phantom bearbeitbar, Speichern/Laden', () => {
  const run = shopRun('grenze', 200);
  for (let f = 0; f < 3; f++) assert.ok(G.workshop(run, { die: 0, face: f, action: 'lead' }).ok);
  const r = G.workshop(run, { die: 0, face: 3, action: 'lead' });
  assert.equal(r.ok, false);
  assert.match(r.reason, /Höchstens 3/);
  run.dice[1].material = 'phantom';
  assert.ok(G.workshop(run, { die: 1, face: 0, action: 'mark:echo' }).ok);
  const loaded = G.loadRun(G.serializeRun(run));
  assert.equal(loaded.shop.workshopUses, 4);
  assert.deepEqual(G.faceWeights(loaded.dice[0]), [3, 3, 3, 1, 1, 1]);
  assert.equal(act(loaded, 'value', 2, 0).price, G.WORKSHOP_PRICES.value + 4);
  // nicht während eines offenen Beutels
  loaded.phase = 'pack';
  assert.equal(G.workshop(loaded, { die: 2, face: 0, action: 'value', value: 2 }).ok, false);
});
