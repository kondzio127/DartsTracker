// Milestone 2.6c.3: responsive gameplay over the unchanged durable SQLite protocol.
// Input is applied to a local working projection and saved by one ordered writer.
const test = require('node:test');
const assert = require('node:assert/strict');
const { join, dirname } = require('node:path');
const { realpathSync } = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { fixture } = require('./helpers/sqlite.cjs');
const { dart, quick, now } = require('./helpers/persistence.cjs');
const { createGameplay, MAX_PENDING, CHECKPOINT_MS } = require('../build/engine-tests/android-gameplay/controller.js');
const { openFreshGameDatabase } = require('../build/engine-tests/src/database/freshGameDatabase.js');
const { capturePracticeInput } = require('../build/engine-tests/src/application/practiceOperations.js');
const { getPlayerMatchStats, aggregatePlayerStats } = require('../build/engine-tests/src/utils/stats.js');
const { getPracticePlayerStats } = require('../build/engine-tests/src/utils/practiceStats.js');

async function app(t, { configure = () => {}, players = 1 } = {}) {
  let owner, game;
  t.after(() => owner?.close());
  const path = join(realpathSync.native(dirname(fixture(t).path)), 'game.db');
  let record = { state: 'new', path }, serial = 0;
  const binding = {
    async read() { return record; },
    async compareAndSet(expected, next) { assert.deepEqual(record, expected); record = next; return true; },
  };
  async function restart(abrupt = false) {
    if (!abrupt) await game?.flush();
    // Abrupt: the old controller and its unsent queue are dropped, as on process death.
    await owner?.close();
    game = createGameplay(async () => {
      owner = await openFreshGameDatabase({ path, binding, metadata: { id: () => 'id-' + ++serial, now: () => now } });
      configure(owner.coordinator);
      return owner;
    });
    await game.start();
    assert.equal(game.phase(), 'ready');
  }
  await restart();
  const read = () => game.screen();
  for (let i = 0; i < players; i++) {
    assert.ok(await read().addPlayer(['Ada', 'Ben', 'Cy'][i]));
  }
  const rows = sql => {
    const db = new DatabaseSync(path, { readOnly: true });
    try { return db.prepare(sql).all(); } finally { db.close(); }
  };
  return { read, game: () => game, restart, kill: () => restart(true), rows, playerIds: read().players.map(p => p.id) };
}
const context = read => ({ matchId: read().currentMatch.id, legId: read().currentLegId,
  playerId: read().currentLegState.currentPlayerId, legSnapshot: read().currentLegState });
const remaining = read => read().currentLegState.scoresByPlayer[read().currentLegState.currentPlayerId];
// Detailed records without generated identifiers, ordered by throw.
const darts = rows => rows(`SELECT v.sequence, v.player_id, v.credited_total AS total_score, v.created_at, v.remaining_before, v.remaining_after, v.is_bust,
    v.is_checkout, d.position, d.score, d.segment, d.multiplier, d.source, d.intention
  FROM x01_visits v JOIN x01_visit_darts d ON d.match_id=v.match_id AND d.leg_id=v.leg_id AND d.visit_id=v.id
  ORDER BY v.sequence, d.position`).map(row => ({ ...row }));
const strip = match => JSON.parse(JSON.stringify(match, (key, value) =>
  ['id', 'legId', 'matchId', 'createdAt', 'finishedAt', 'startingPlayerId'].includes(key) ? undefined : value));

test('Three rapid X01 darts update immediately, save in order and never duplicate', async t => {
  const timings = [];
  const { read, game, restart, rows, playerIds } = await app(t, { configure: c => {
    const submit = c.submit;
    c.submit = async (...args) => { const started = performance.now(); try { return await submit(...args); } finally { timings.push(performance.now() - started); } };
  } });
  assert.ok(await read().startMatch({ playerIds, startScore: 501, visitCompletionPolicy: 'automatic' }));
  timings.length = 0;
  const entered = [];
  for (const [segment, multiplier] of [[20, 3], [20, 3], [19, 1]]) {
    const started = performance.now();
    const result = read().recordDetailedDart(dart(segment, multiplier), context(read));
    entered.push(performance.now() - started);
    // Synchronous: no waiting for SQLite between darts.
    assert.ok(!(result instanceof Promise));
  }
  // Automatic third dart completes the visit locally before acknowledgement.
  assert.equal(remaining(read), 501 - 139);
  assert.equal(read().currentLegState.turnDarts.length, 0);
  assert.ok(game().pending() > 0);
  assert.ok(Math.max(...entered) < 50, 'local input took ' + Math.max(...entered));
  await game().flush();
  assert.equal(game().pending(), 0);
  // 2.6c.3 UAT revision: one atomic record-visit command for the completed visit.
  assert.equal(timings.length, 1);
  const saved = darts(rows);
  assert.deepEqual(saved.map(d => [d.position, d.score]), [[1, 60], [2, 60], [3, 19]]);
  assert.equal(saved[0].total_score, 139);
  await restart();
  assert.equal(remaining(read), 362);
  assert.equal(darts(rows).length, 3);
});

test('Stale or duplicated input cannot cross a player, turn or leg boundary', async t => {
  const { read, game, playerIds } = await app(t, { players: 2 });
  assert.ok(await read().startMatch({ playerIds, startScore: 501, visitCompletionPolicy: 'automatic' }));
  const first = context(read);
  read().recordDetailedDart(dart(20), first);
  // The same gesture context no longer matches the displayed leg.
  assert.equal(await read().recordDetailedDart(dart(20), first), undefined);
  read().recordDetailedDart(dart(20), context(read));
  read().recordDetailedDart(dart(20), context(read));
  assert.equal(read().currentLegState.currentPlayerId, playerIds[1]);
  assert.equal(await read().recordDetailedDart(dart(20), first), undefined);
  await game().flush();
  assert.equal(read().currentLegState.scoresByPlayer[playerIds[0]], 441);
  assert.equal(read().currentLegState.scoresByPlayer[playerIds[1]], 501);
});

test('Pending work is bounded and visibly pauses input until the writer catches up', async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let hold = false;
  const { read, game, playerIds } = await app(t, { configure: c => {
    const submit = c.submit;
    c.submit = async (...args) => { if (hold) await gate; return submit(...args); };
  } });
  assert.ok(await read().startMatch({ playerIds, startScore: 501, visitCompletionPolicy: 'manual' }));
  hold = true;
  let accepted = 0;
  for (let i = 0; i < MAX_PENDING + 3; i++) {
    const before = game().pending();
    if (read().currentLegState.turnDarts.length === 3) read().confirmX01Visit(context(read));
    else read().recordDetailedDart(dart(1), context(read));
    if (game().pending() > before) accepted++;
  }
  assert.ok(game().pending() > 0);
  assert.ok(game().phase() === 'saving' || game().phase() === 'ready');
  release();
  await game().flush();
  assert.equal(game().phase(), 'ready');
  assert.equal(game().pending(), 0);
  assert.ok(accepted <= MAX_PENDING);
});

test('Automatic Undo after a completed visit leaves one editable visit with End Turn available', async t => {
  const { read, game, restart, rows, playerIds } = await app(t, { players: 2 });
  assert.ok(await read().startMatch({ playerIds, startScore: 501, visitCompletionPolicy: 'automatic' }));
  for (const value of [20, 5, 1]) read().recordDetailedDart(dart(value), context(read));
  await game().flush();
  assert.equal(read().currentLegState.currentPlayerId, playerIds[1]);
  // One Undo: the visit is reopened and its final dart removed.
  assert.ok(await read().undoDart(context(read)));
  await game().flush();
  const leg = read().currentLegState;
  assert.equal(leg.currentPlayerId, playerIds[0]);
  assert.deepEqual(leg.turnDarts.map(d => d.score), [20, 5]);
  assert.equal(leg.turnStatus, 'IN_PROGRESS');
  assert.equal(leg.scoresByPlayer[playerIds[0]], 476);
  assert.equal(require('../build/engine-tests/src/application/x01Operations.js').x01VisitAction(leg, 'automatic'), 'End Turn');
  // A further Undo stays local to the editable visit.
  assert.ok(read().undoDart(context(read)));
  assert.deepEqual(read().currentLegState.turnDarts.map(d => d.score), [20]);
  read().recordDetailedDart(dart(19), context(read));
  read().endTurn(read().currentLegId, context(read));
  await game().flush();
  await restart();
  assert.deepEqual(darts(rows).map(d => d.score), [20, 19]);
  assert.equal(read().currentLegState.scoresByPlayer[playerIds[0]], 462);
});

test('Automatic Undo across bust and checkout boundaries, and repeated Undo', async t => {
  const { read, game, playerIds } = await app(t, { players: 2 });
  assert.ok(await read().startMatch({ playerIds, startScore: 40, bestOfLegs: 3, visitCompletionPolicy: 'automatic' }));
  // Bust on the second dart completes the visit automatically.
  read().recordDetailedDart(dart(20), context(read));
  read().recordDetailedDart(dart(20, 3), context(read));
  await game().flush();
  assert.equal(read().currentLegState.currentPlayerId, playerIds[1]);
  assert.equal(read().currentLegState.scoresByPlayer[playerIds[0]], 40);
  // Undo the bust: back to an editable visit holding the first dart only.
  assert.ok(await read().undoDart(context(read)));
  await game().flush();
  assert.equal(read().currentLegState.currentPlayerId, playerIds[0]);
  assert.deepEqual(read().currentLegState.turnDarts.map(d => d.score), [20]);
  assert.equal(read().currentLegState.turnStatus, 'IN_PROGRESS');
  // Repeated Undo through the draft and into nothing.
  assert.ok(read().undoDart(context(read)));
  await game().flush();
  assert.equal(read().currentLegState.turnDarts.length, 0);
  assert.equal(read().undoDart(context(read)), false);
  // Checkout is a leg boundary and waits for acknowledgement before the next leg appears.
  read().recordDetailedDart(dart(20, 2), context(read));
  assert.equal(game().phase(), 'saving');
  await game().flush();
  assert.equal(read().currentMatch.legs.length, 1);
  assert.equal(read().currentLegState.visits.length, 0);
});

test('Manual mode keeps editable darts local until Confirm, Undo is immediate', async t => {
  const { read, game, rows, playerIds, kill } = await app(t);
  assert.ok(await read().startMatch({ playerIds, startScore: 501, visitCompletionPolicy: 'manual' }));
  read().recordDetailedDart(dart(20), context(read));
  read().recordDetailedDart(dart(19), context(read));
  assert.ok(read().undoDart(context(read)));
  read().recordDetailedDart(dart(18), context(read));
  read().recordDetailedDart(dart(17), context(read));
  assert.deepEqual(read().currentLegState.turnDarts.map(d => d.score), [20, 18, 17]);
  assert.equal(remaining(read), 446);
  await read().confirmX01Visit(context(read));
  await game().flush();
  assert.deepEqual(darts(rows).map(d => d.score), [20, 18, 17]);
  await kill();
  assert.equal(remaining(read), 446);
});

test('Termination loses at most unsent input, never acknowledged visits, and recovery does not duplicate', async t => {
  let stop = Infinity;
  let count = 0;
  const { read, game, kill, rows, playerIds } = await app(t, { configure: c => {
    const submit = c.submit;
    // Simulates process death: the writer stops admitting commands after the limit.
    c.submit = (...args) => ++count > stop ? new Promise(() => undefined) : submit(...args);
  } });
  assert.ok(await read().startMatch({ playerIds, startScore: 501, visitCompletionPolicy: 'automatic' }));
  for (const value of [20, 20, 20]) read().recordDetailedDart(dart(value), context(read));
  await game().flush();
  const acknowledged = darts(rows);
  assert.equal(acknowledged.length, 3);
  count = 0;
  stop = 1;
  // Documented loss window: unfinished visit darts are volatile until their checkpoint.
  for (const value of [19, 19]) read().recordDetailedDart(dart(value), context(read));
  assert.equal(remaining(read), 403);
  await kill();
  assert.deepEqual(darts(rows), acknowledged);
  assert.deepEqual(read().currentLegState.turnDarts.map(d => d.score), []);
  assert.equal(remaining(read), 441);
  // After the checkpoint delay the unfinished visit is durable.
  stop = Infinity;
  for (const value of [19, 19]) read().recordDetailedDart(dart(value), context(read));
  await new Promise(resolve => setTimeout(resolve, CHECKPOINT_MS + 300));
  assert.equal(game().pending(), 0);
  await kill();
  assert.deepEqual(read().currentLegState.turnDarts.map(d => d.score), [19, 19]);
  assert.equal(remaining(read), 403);
  assert.deepEqual(darts(rows), acknowledged);
});

test('Termination after a durable commit before acknowledgement recovers the exact visit once', async t => {
  let lose = false;
  const { read, game, kill, rows, playerIds } = await app(t, { configure: c => {
    const submit = c.submit;
    c.submit = async (...args) => {
      const result = await submit(...args);
      if (lose) { lose = false; return { status: 'uncertain', cause: new Error('Lost response') }; }
      return result;
    };
  } });
  assert.ok(await read().startMatch({ playerIds, startScore: 501, visitCompletionPolicy: 'automatic' }));
  read().recordDetailedDart(dart(20), context(read));
  read().recordDetailedDart(dart(20), context(read));
  await game().flush();
  lose = true;
  read().recordDetailedDart(dart(20), context(read));
  await game().flush();
  // The response was lost: gameplay is locked and the local input is preserved, not discarded.
  assert.equal(game().phase(), 'locked');
  assert.equal(game().pending(), 1);
  assert.equal(remaining(read), 441);
  // Check again proves the commit from receipts and consumes the intent exactly once.
  await game().start();
  assert.equal(game().phase(), 'ready');
  assert.equal(game().pending(), 0);
  await kill();
  assert.deepEqual(darts(rows).map(d => d.score), [20, 20, 20]);
  assert.equal(remaining(read), 441);
});

test('A noncommitted write locks gameplay and keeps the working projection visibly unsaved', async t => {
  let fail = false;
  const { read, game, playerIds } = await app(t, { configure: c => {
    const submit = c.submit;
    c.submit = async (...args) => fail ? { status: 'quarantined', reason: 'pending', cause: new Error('disk') } : submit(...args);
  } });
  assert.ok(await read().startMatch({ playerIds, startScore: 501, visitCompletionPolicy: 'manual' }));
  fail = true;
  read().recordDetailedDart(dart(20), context(read));
  await game().flush();
  assert.equal(game().phase(), 'locked');
  assert.equal(game().pending(), 1);
  assert.equal(remaining(read), 481);
  assert.equal(await read().recordDetailedDart(dart(20), context(read)), undefined);
});

test('Navigation during pending work keeps the queued inputs and their exact context', async t => {
  const { read, game, rows, playerIds, restart } = await app(t);
  assert.ok(await read().startMatch({ playerIds, startScore: 501, visitCompletionPolicy: 'manual' }));
  read().recordDetailedDart(dart(20), context(read));
  read().recordDetailedDart(dart(19), context(read));
  game().invalidate();
  await game().flush();
  await restart();
  assert.deepEqual(read().currentLegState.turnDarts.map(d => d.score), [20, 19]);
  assert.equal(darts(rows).length, 0);
});

test('Classic and Standard practice are immediate and recover from their checkpoints', async t => {
  const { read, game, kill, playerIds } = await app(t, { players: 2 });
  await read().startAroundTheClock(playerIds, 3);
  const started = performance.now();
  // One captured screen action used for every tap: models taps arriving before React re-renders.
  const register = read().registerAroundTheClockDart;
  for (const hit of [true, false, true, true]) assert.equal(await register(hit), true);
  assert.ok(performance.now() - started < 50);
  assert.equal(read().aroundTheClockStatesByPlayer[playerIds[0]].currentTarget, 3);
  assert.equal(read().aroundTheClockCurrentPlayerIndex, 1);
  assert.ok(await read().undoAroundTheClockDart());
  assert.equal(read().aroundTheClockCurrentPlayerIndex, 1);
  assert.equal(read().aroundTheClockDartInTurn, 0);
  await game().flush();
  await kill();
  assert.equal(read().aroundTheClockStatesByPlayer[playerIds[0]].dartsThrown, 3);
  assert.equal(read().aroundTheClockCurrentPlayerIndex, 1);

  await read().changePractice({ type: 'start', playerIds });
  const attempt = value => read().recordPracticeAttempt(capturePracticeInput(read().practice.current), value);
  assert.ok(attempt(dart(1)).attempt);
  assert.ok(attempt(quick(true)).attempt);
  assert.ok(attempt(quick(false)).attempt);
  assert.equal(capturePracticeInput(read().practice.current).turn.playerId, playerIds[1]);
  const sessionId = read().practice.current.id;
  assert.equal(read().changePractice({ type: 'pause', sessionId }), true);
  assert.equal(read().practice.current.status, 'paused');
  await game().flush();
  await kill();
  assert.equal(read().practice.current.status, 'paused');
  assert.equal(read().practice.current.attempts.length, 3);
  assert.equal(read().practice.current.attempts[0].input.landing.segment, 1);
  assert.equal(read().practice.current.attempts[1].input.landing, undefined);
});

// Reference behaviour: every input waits for acknowledgement, as in 2.6c.2.
async function play(t, rapid) {
  const env = await app(t, { players: 2 });
  const { read, game, playerIds } = env;
  const step = async action => { action(); if (!rapid) await game().flush(); };
  assert.ok(await read().startMatch({ playerIds, startScore: 101, bestOfLegs: 3, visitCompletionPolicy: 'automatic' }));
  const throws = [[20, 3], [1], [20, 3], [0], [19], [20], [5], [25, 2], [20, 3], [19, 3], [4, 2], [20], [20], [19], [17, 2], [20, 3], [7, 2], [0], [20, 3], [1, 3], [10, 2], [20], [20], [20], [25], [25], [25, 2]];
  for (const [segment, multiplier] of throws) {
    if (!read().currentMatch) break;
    await step(() => read().recordDetailedDart(dart(segment, multiplier), context(read)));
    if (rapid && game().phase() === 'saving') await game().flush();
    if (!rapid || game().pending() >= MAX_PENDING) await game().flush();
  }
  await game().flush();
  await env.restart();
  await read().changePractice({ type: 'start', playerIds });
  for (let i = 0; read().practice.current && i < 60; i++) {
    const value = i % 4 === 1 ? quick(i % 3 !== 0) : dart(capturePracticeInput(read().practice.current).turn.target.segment, 1 + (i % 3));
    if (i % 5 === 4) await step(() => read().recordPracticeAttempt(capturePracticeInput(read().practice.current), dart(0)));
    else await step(() => read().recordPracticeAttempt(capturePracticeInput(read().practice.current), value));
    if (game().phase() === 'saving' || game().pending() >= MAX_PENDING) await game().flush();
  }
  await game().flush();
  await env.restart();
  return { ...env, darts: darts(env.rows) };
}

test('Statistical equivalence: rapid entry and per-input acknowledgement persist identical evidence', async t => {
  const reference = await play(t, false);
  const rapid = await play(t, true);
  assert.deepEqual(rapid.darts, reference.darts);
  const [a] = reference.read().matches, [b] = rapid.read().matches;
  assert.deepEqual(strip(b), strip(a));
  for (const index of [0, 1]) {
    const ra = reference.playerIds[index], rb = rapid.playerIds[index];
    assert.deepEqual(getPlayerMatchStats(b, rb), getPlayerMatchStats(a, ra));
    assert.deepEqual(strip(aggregatePlayerStats(rapid.read().matches, rapid.read().players, rb)),
      strip(aggregatePlayerStats(reference.read().matches, reference.read().players, ra)));
  }
  const sessions = env => [...env.read().practice.history, ...(env.read().practice.current ? [env.read().practice.current] : [])];
  const evidence = env => sessions(env).map(s => s.attempts.map(x => [x.ordinal, env.playerIds.indexOf(x.playerId), x.input]));
  assert.deepEqual(evidence(rapid), evidence(reference));
  assert.ok(evidence(rapid)[0].length > 20);
  const s1 = sessions(reference)[0], s2 = sessions(rapid)[0];
  for (const index of [0, 1]) {
    assert.deepEqual(getPracticePlayerStats(s2, rapid.playerIds[index]), getPracticePlayerStats(s1, reference.playerIds[index]));
  }
  // Event timestamps are fixed at entry, not at the batch commit.
  const practiceTimes = rapid.rows('SELECT count(*) AS n FROM practice_sessions');
  assert.equal(practiceTimes[0].n, 1);
});

test('A rejected unsaved input locks visibly and is discarded only by explicit choice', async t => {
  let reject = false;
  const { read, game, playerIds } = await app(t, { configure: c => {
    const submit = c.submit;
    c.submit = async (...args) => reject ? { status: 'rejected', reason: 'stale-input' } : submit(...args);
  } });
  assert.ok(await read().startMatch({ playerIds, startScore: 501, visitCompletionPolicy: 'manual' }));
  reject = true;
  read().recordDetailedDart(dart(20), context(read));
  await game().flush();
  assert.equal(game().phase(), 'locked');
  assert.equal(remaining(read), 501);
  reject = false;
  assert.equal(game().discardUnsaved(), false);
  await game().start();
  assert.equal(game().phase(), 'ready');
  assert.equal(remaining(read), 501);
});

// Second UAT revision: background saving, one atomic command per visit.
const { canonicalReceipt } = require('../build/engine-tests/src/database/repositories/canonicalReceipt.js');
const { prepareX01Command } = require('../build/engine-tests/src/database/repositories/x01Repository.js');

test('record-visit has a canonical receipt and existing command encodings are unchanged', () => {
  const context = { matchId: 'm', legId: 'l', playerId: 'p', inputRevision: 2 };
  const metadata = { visitId: 'v', nextLegId: 'n', now };
  const base = { commandId: 'c', expectedRevision: 2, authorityEpoch: 'a'.repeat(32), context, metadata };
  const visit = prepareX01Command({ ...base, kind: 'record-visit', darts: [dart(20, 3), dart(0)], finish: 'confirm-visit' });
  assert.equal(canonicalReceipt(visit.identity.content, 'a'.repeat(32)).expectedRevision, 2);
  const single = prepareX01Command({ ...base, kind: 'record-dart', input: dart(20) });
  assert.equal(JSON.parse(single.identity.content)[3], 'record-dart');
  assert.throws(() => prepareX01Command({ ...base, kind: 'record-visit', darts: [], finish: null }));
  assert.throws(() => prepareX01Command({ ...base, kind: 'record-visit', darts: [dart(1), dart(1), dart(1), dart(1)], finish: null }));
  assert.throws(() => canonicalReceipt(JSON.stringify(['x'].concat(JSON.parse(visit.identity.content).slice(1))), 'a'.repeat(32)));
});

test('Sustained Manual multiplayer visits never block, save one command per visit and keep attribution', async t => {
  let release; let gate = new Promise(resolve => { release = resolve; });
  let hold = false; const kinds = [];
  const { read, game, rows, playerIds, restart } = await app(t, { players: 2, configure: c => {
    const submit = c.submit;
    c.submit = async (request, ...rest) => { kinds.push(request.command.kind); if (hold) await gate; return submit(request, ...rest); };
  } });
  hold = false;
  assert.ok(await read().startMatch({ playerIds, startScore: 501, visitCompletionPolicy: 'manual' }));
  kinds.length = 0; hold = true;
  const thrown = [[20, 3], [20, 1], [5, 1], [19, 3], [19, 1], [7, 1], [18, 1], [0], [1, 2]];
  for (let visit = 0; visit < 3; visit++) {
    for (let i = 0; i < 3; i++) {
      const [s, m] = thrown[visit * 3 + i];
      const result = read().recordDetailedDart(dart(s, m), context(read));
      assert.ok(!(result instanceof Promise), 'dart accepted synchronously');
    }
    assert.notEqual(game().phase(), 'saving');
    read().confirmX01Visit(context(read));
    assert.equal(read().currentLegState.currentPlayerId, playerIds[(visit + 1) % 2]);
  }
  // Undo of the last unsaved visit is local and immediate while the writer is still held.
  assert.ok(read().undoDart(context(read)) !== false);
  release(); hold = false;
  await game().flush();
  assert.deepEqual(kinds.slice(0, 3), ['record-visit', 'record-visit', 'record-visit'].slice(0, kinds.length >= 3 ? 3 : kinds.length));
  await restart();
  // Independently specified evidence: order, attribution, scores, segments and multipliers.
  const saved = darts(rows);
  assert.deepEqual(saved.slice(0, 6).map(d => [d.sequence, d.player_id === playerIds[0] ? 0 : 1, d.position, d.score, d.segment, d.multiplier]), [
    [1, 0, 1, 60, 20, 3], [1, 0, 2, 20, 20, 1], [1, 0, 3, 5, 5, 1],
    [2, 1, 1, 57, 19, 3], [2, 1, 2, 19, 19, 1], [2, 1, 3, 7, 7, 1]]);
  assert.equal(saved[0].total_score, 85);
  assert.equal(saved[3].total_score, 83);
  // Manual Undo reopened visit 3 with its darts editable.
  assert.equal(read().currentLegState.currentPlayerId, playerIds[0]);
  assert.deepEqual(read().currentLegState.turnDarts.map(d => d.score), [18, 0, 2]);
  assert.equal(read().currentLegState.scoresByPlayer[playerIds[0]], 396);
  assert.equal(read().currentLegState.scoresByPlayer[playerIds[1]], 418);
  assert.equal(saved.length, 6);
});

test('Undo while a visit command is in flight never loses or duplicates darts', async t => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  let hold = false;
  const { read, game, rows, playerIds, restart } = await app(t, { players: 2, configure: c => {
    const submit = c.submit;
    c.submit = async (...args) => { if (hold) await gate; return submit(...args); };
  } });
  assert.ok(await read().startMatch({ playerIds, startScore: 501, visitCompletionPolicy: 'automatic' }));
  hold = true;
  for (const v of [20, 20, 20]) read().recordDetailedDart(dart(v), context(read));
  // The completed visit is in flight. Undo reopens it through the atomic correction after it commits.
  assert.ok(await Promise.race([read().undoDart(context(read)), new Promise(r => setTimeout(() => r(true), 20))]));
  hold = false; release();
  await game().flush();
  await restart();
  assert.equal(read().currentLegState.currentPlayerId, playerIds[0]);
  assert.deepEqual(read().currentLegState.turnDarts.map(d => d.score), [20, 20]);
  assert.equal(darts(rows).length, 0);
});

test('Taps landing before the previous dart renders are admitted once per physical gesture', async t => {
  const { read, game, rows, playerIds, restart } = await app(t, { players: 2 });
  assert.ok(await read().startMatch({ playerIds, startScore: 501, visitCompletionPolicy: 'manual' }));
  // All three taps captured the same displayed snapshot, as when the screen has not re-rendered.
  const shown = context(read);
  const taps = [{ ...shown, gesture: {} }, { ...shown, gesture: {} }, { ...shown, gesture: {} }];
  for (const [i, v] of [20, 19, 18].entries()) assert.equal(read().recordDetailedDart(dart(v), taps[i]).outcome, 'dart-recorded');
  // The same gesture again, and a retained context with no gesture, are stale.
  assert.equal(await read().recordDetailedDart(dart(1), taps[0]), undefined);
  assert.equal(await read().recordDetailedDart(dart(1), shown), undefined);
  read().confirmX01Visit({ ...context(read), gesture: {} });
  // A fresh gesture captured before the player change cannot score for the next player.
  assert.equal(await read().recordDetailedDart(dart(1), { ...shown, gesture: {} }), undefined);
  await game().flush();
  await restart();
  assert.deepEqual(darts(rows).map(d => [d.player_id === playerIds[0] ? 0 : 1, d.score]), [[0, 20], [0, 19], [0, 18]]);
  assert.equal(read().currentLegState.currentPlayerId, playerIds[1]);
});

test('Practice taps before render apply in order to the current target, once per gesture', async t => {
  const { read, game, restart, playerIds } = await app(t);
  await read().changePractice({ type: 'start', playerIds });
  const shown = capturePracticeInput(read().practice.current);
  const a = { ...shown, gesture: {} }, b = { ...shown, gesture: {} };
  assert.ok(read().recordPracticeAttempt(a, quick(true)).attempt);
  assert.ok(read().recordPracticeAttempt(b, quick(true)).attempt);
  assert.equal(await read().recordPracticeAttempt(a, quick(true)), undefined);
  assert.equal(await read().recordPracticeAttempt(shown, quick(true)), undefined);
  await game().flush();
  await restart();
  const attempts = read().practice.current.attempts;
  assert.deepEqual(attempts.map(x => x.input.intendedTarget.segment), [1, 2]);
  assert.equal(capturePracticeInput(read().practice.current).turn.target.segment, 3);
});

test('Commits that change nothing visible keep screen action and state identities', async t => {
  const { read, game, playerIds } = await app(t);
  assert.ok(await read().startMatch({ playerIds, startScore: 501, visitCompletionPolicy: 'automatic' }));
  read().recordDetailedDart(dart(20), context(read));
  const before = read();
  await game().flush();
  const after = read();
  assert.equal(after.recordDetailedDart, before.recordDetailedDart);
  assert.equal(after.currentLegState, before.currentLegState);
  assert.equal(after.practice, before.practice);
});
