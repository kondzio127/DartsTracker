// Adapted from the six independent final review probes. Real file-backed SQLite.
const test = require('node:test');
const assert = require('node:assert/strict');
const { join, dirname } = require('node:path');
const { realpathSync } = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { fixture } = require('./helpers/sqlite.cjs');
const { dart, quick, now } = require('./helpers/persistence.cjs');
const { createGameplay, MAX_PENDING } = require('../build/engine-tests/android-gameplay/controller.js');
const { openFreshGameDatabase } = require('../build/engine-tests/src/database/freshGameDatabase.js');
const { capturePracticeInput } = require('../build/engine-tests/src/application/practiceOperations.js');

async function app(t, { configure = () => {}, players = 1, feedback, instrument } = {}) {
  let owner, game;
  t.after(() => owner?.close());
  const file = fixture(t);
  const path = join(realpathSync.native(dirname(file.path)), 'game.db');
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
      owner = await openFreshGameDatabase({ path, binding,
        connect: instrument && (uri => { const db = file.open(uri); instrument(db); return db; }),
        metadata: { id: () => 'id-' + ++serial, now: () => now } });
      configure(owner.coordinator);
      return owner;
    }, feedback);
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
const play = (read, ...segments) => {
  for (const n of segments) assert.ok(read().recordDetailedDart(dart(n), context(read)));
};
const attempt = (read, input = quick(false)) =>
  read().recordPracticeAttempt(capturePracticeInput(read().practice.current), input);

for (const prefix of [[], [1], [1, 2]]) {
  test('Automatic bust Undo restores editable draft after restart, prior darts ' + prefix.length, async t => {
    const { read, game, playerIds, rows, restart } = await app(t, { players: 2 });
    await read().startMatch({ playerIds, startScore: 40, visitCompletionPolicy: 'automatic' });
    play(read, ...prefix);
    read().recordDetailedDart(dart(20, 3), context(read));
    await game().flush();
    assert.equal(read().currentLegState.currentPlayerId, playerIds[1]);
    assert.ok(read().undoDart(context(read)));
    await game().flush();
    for (const reopen of [false, true]) {
      if (reopen) await restart();
      const leg = read().currentLegState;
      assert.equal(game().phase(), 'ready');
      assert.equal(leg.currentPlayerId, playerIds[0]);
      assert.equal(leg.turnStatus, 'IN_PROGRESS');
      assert.deepEqual(leg.turnDarts.map(d => d.score), prefix);
      assert.equal(remaining(read), 40 - prefix.reduce((a, b) => a + b, 0));
      assert.deepEqual(darts(rows), []);
    }
    play(read, 4);
    await restart();
    assert.deepEqual(read().currentLegState.turnDarts.map(d => d.score), prefix.length === 2 ? [] : [...prefix, 4]);
    if (prefix.length === 2) assert.deepEqual(darts(rows).map(d => d.score), [1, 2, 4]);
  });
}

for (const retry of [true, false]) {
  test('Check again after thrown submission requires explicit ' + (retry ? 'retry' : 'discard'), async t => {
    let fail = false;
    const sent = [];
    const { read, game, playerIds, restart } = await app(t, { configure(c) {
      const submit = c.submit;
      c.submit = async (req, lease) => {
        if (req.command.kind === 'record-dart') sent.push(req);
        if (fail) throw Error('Injected pre-submit failure');
        return submit(req, lease);
      };
    } });
    await read().startMatch({ playerIds, startScore: 501, visitCompletionPolicy: 'automatic' });
    fail = true;
    play(read, 20);
    await game().flush();
    assert.equal(game().phase(), 'locked');
    assert.equal(game().discardUnsaved(), false);
    fail = false;
    await game().start();
    await game().start();
    await game().flush();
    assert.equal(remaining(read), 501);
    assert.equal(sent.length, 1);
    assert.equal(game().canRetry(), true);
    if (retry) {
      assert.ok(game().retryUnsaved());
      await game().flush();
      assert.deepEqual(sent, [sent[0], sent[0]]);
    } else {
      assert.ok(game().discardUnsaved());
      await game().start();
    }
    await restart();
    assert.equal(remaining(read), retry ? 481 : 501);
  });
}

for (const players of [1, 2]) {
  test('Unused practice gesture expires after returning to same player, players ' + players, async t => {
    const { read, game, playerIds } = await app(t, { players });
    await read().changePractice({ type: 'start', playerIds });
    const old = { ...capturePracticeInput(read().practice.current), gesture: {} };
    for (let i = 0; i < players * 3; i++) {
      assert.ok(await attempt(read));
      await game().flush();
    }
    assert.equal(await read().recordPracticeAttempt(old, quick(true)), undefined);
    assert.equal(read().practice.current.attempts.length, players * 3);
  });
}

test('Full queue retains one pause across navigation, lost response and reopening', async t => {
  let release, hold = false, pauses = 0;
  const gate = new Promise(r => { release = r; });
  const { read, game, playerIds, restart } = await app(t, { configure(c) {
    const submit = c.submit;
    c.submit = async (...args) => {
      if (args[0].command.kind === 'pause') pauses++;
      if (!hold) return submit(...args);
      hold = false;
      await gate;
      await submit(...args);
      throw Error('Lost response');
    };
  } });
  await read().changePractice({ type: 'start', playerIds });
  hold = true;
  for (let i = 0; i < MAX_PENDING; i++) assert.ok(await attempt(read));
  const sessionId = read().practice.current.id;
  for (let i = 0; i < 5; i++) assert.equal(await read().changePractice({ type: 'pause', sessionId }), i === 0);
  assert.equal(game().pending(), MAX_PENDING);
  game().invalidate();
  release();
  await game().flush();
  assert.equal(game().phase(), 'locked');
  await game().start();
  await game().flush();
  assert.equal(pauses, 1);
  assert.equal(read().practice.current.status, 'paused');
  await restart();
  assert.equal(read().practice.current.status, 'paused');
  assert.equal(read().practice.current.attempts.length, 9);
  assert.ok(await read().changePractice({ type: 'resume', sessionId }));
  assert.ok(await attempt(read));
  await restart();
  assert.equal(read().practice.current.attempts.length, 10);
});

for (const scenario of ['solo', 'multiplayer', 'checkpoint', 'correction']) {
  test('Rejected prefix cannot rebase ' + scenario + ' work', async t => {
    let reject = false, release;
    const gate = new Promise(r => { release = r; });
    const { read, game, rows, playerIds } = await app(t, { players: scenario === 'multiplayer' ? 2 : 1, configure(c) {
      const submit = c.submit;
      c.submit = async (...args) => {
        if (!reject) return submit(...args);
        await gate;
        reject = false;
        return { status: 'rejected', reason: 'injected' };
      };
    } });
    await read().startMatch({ playerIds, startScore: 501, visitCompletionPolicy: 'automatic' });
    if (scenario === 'correction') {
      play(read, 20);
      await game().flush();
    }
    reject = true;
    if (scenario === 'checkpoint') {
      play(read, 20);
      void game().flush();
      play(read, 20, 20);
    } else if (scenario === 'correction') {
      assert.ok(read().undoDart(context(read)));
    } else play(read, 20, 20, 20);
    play(read, 1, 2, 3);
    release();
    await game().flush();
    assert.equal(game().phase(), 'locked');
    await game().start();
    await game().flush();
    assert.equal(game().phase(), 'locked');
    assert.ok(game().pending() >= 2);
    assert.deepEqual(darts(rows), []);
    assert.ok(game().discardUnsaved());
    await game().start();
    assert.equal(remaining(read), scenario === 'correction' ? 481 : 501);
    assert.equal(read().currentLegState.currentPlayerId, playerIds[0]);
  });
}

test('Detailed landing cannot change intended target, rapid Quick follows progression', async t => {
  const messages = [];
  const { read, restart, playerIds } = await app(t, { feedback: msg => messages.push(msg) });
  await read().changePractice({ type: 'start', playerIds });
  const shown = capturePracticeInput(read().practice.current);
  const tap = input => read().recordPracticeAttempt({ ...shown, gesture: {} }, input);
  assert.ok(await tap(dart(1)));
  assert.equal(await tap(dart(1)), undefined);
  assert.match(messages[0], /Target changed/);
  assert.ok(await tap(quick(true)));
  assert.ok(await tap(quick(false)));
  await restart();
  assert.deepEqual(read().practice.current.attempts.map(a => [a.playerId, a.input]), [
    dart(1), quick(true), quick(false)
  ].map((input, i) => [playerIds[0], { ...input, intendedTarget: { kind: 'any-ring', segment: i + 1 } }]));
});

test('Same-shaped snapshots expire at local Undo and navigation in both games', async t => {
  const { read, game, playerIds } = await app(t);
  await read().startMatch({ playerIds, startScore: 501, visitCompletionPolicy: 'automatic' });
  await read().changePractice({ type: 'start', playerIds });
  for (const navigate of [false, true]) {
    const x = { ...context(read), gesture: {} };
    const p = { ...capturePracticeInput(read().practice.current), gesture: {} };
    if (navigate) game().invalidate();
    else {
      play(read, 1);
      assert.ok(read().undoDart(context(read)));
      await attempt(read);
      await read().changePractice({ type: 'undo', sessionId: p.displayed.id });
      await game().flush();
    }
    assert.equal(await read().recordDetailedDart(dart(3), x), undefined);
    assert.equal(await read().recordPracticeAttempt(p, quick(true)), undefined);
  }
});

for (const lost of ['record-visit', 'undo-visit']) {
  test('Lost ' + lost + ' response reconciles exactly once', async t => {
    let count = 0;
    const { read, game, rows, playerIds, restart } = await app(t, { players: 2, configure(c) {
      const submit = c.submit;
      c.submit = async (...args) => {
        const result = await submit(...args);
        if (args[0].command.kind === lost && ++count === 1) throw Error('Lost response');
        return result;
      };
    } });
    await read().startMatch({ playerIds, startScore: 501, visitCompletionPolicy: 'automatic' });
    play(read, 20, 19, 18);
    if (lost === 'undo-visit') {
      await game().flush();
      assert.ok(read().undoDart(context(read)));
    } else play(read, 1, 2, 3);
    await game().flush();
    assert.equal(game().phase(), 'locked');
    assert.equal(game().discardUnsaved(), false);
    await game().start();
    await game().flush();
    assert.equal(game().phase(), 'ready');
    assert.equal(game().pending(), 0);
    await restart();
    if (lost === 'record-visit') {
      assert.equal(count, 2);
      assert.deepEqual(darts(rows).map(d => [d.player_id, d.score, d.position]), [20,19,18,1,2,3]
        .map((n, i) => [playerIds[Math.floor(i / 3)], n, i % 3 + 1]));
    } else {
      assert.equal(count, 1);
      assert.deepEqual(darts(rows), []);
      assert.deepEqual(read().currentLegState.turnDarts.map(d => d.score), [20, 19]);
      assert.equal(remaining(read), 462);
    }
  });
}

test('A different durable command at the next revision cannot settle a lost batch', async t => {
  const { read, game, rows, playerIds } = await app(t, { configure(c) {
    const submit = c.submit;
    c.submit = async (req, lease) => {
      if (req.command.kind !== 'record-visit') return submit(req, lease);
      const other = { ...req, command: { ...req.command, commandId: 'different-id' } };
      await submit(other, lease);
      throw Error('Lost response');
    };
  } });
  await read().startMatch({ playerIds, startScore: 501, visitCompletionPolicy: 'automatic' });
  play(read, 20, 20, 20, 1, 2, 3);
  await game().flush();
  await game().start();
  assert.equal(game().phase(), 'locked');
  assert.equal(game().pending(), 2);
  assert.equal(game().canRetry(), false);
  assert.equal(game().discardUnsaved(), false);
  assert.deepEqual(darts(rows).map(d => d.score), [20, 20, 20]);
});

for (const moment of ['before prepare', 'after prepare', 'after gameplay']) {
  test('Real coordinator interruption ' + moment, async t => {
    let armed = false, transaction = false;
    const { read, game, playerIds, rows, restart } = await app(t, { instrument(db) {
      const run = db.runAsync, exec = db.execAsync;
      db.runAsync = (sql, params) => {
        const target = moment === 'after gameplay' ? 'INSERT INTO command_receipts' : 'INSERT INTO pending_game_command';
        if (armed && sql.startsWith(target)) transaction = true;
        return run(sql, params);
      };
      db.execAsync = async sql => {
        if (sql !== 'COMMIT' || !transaction) return exec(sql);
        armed = transaction = false;
        if (moment !== 'before prepare') await exec(sql);
        throw Error('Interrupted ' + moment);
      };
    } });
    await read().startMatch({ playerIds, startScore: 501, visitCompletionPolicy: 'automatic' });
    armed = true;
    play(read, 1, 2, 3);
    await game().flush();
    assert.equal(armed, false);
    if (moment !== 'after gameplay') {
      assert.equal(game().phase(), 'locked');
      await game().start();
      assert.equal(darts(rows).length, 0);
      if (moment === 'after prepare') {
        assert.equal(game().phase(), 'retry');
        assert.equal(game().discardUnsaved(), false);
        await game().start(); // Retry operation button for the prepared journal entry
      } else assert.ok(game().retryUnsaved());
    } else if (game().phase() === 'locked') await game().start();
    await game().flush();
    assert.equal(game().phase(), 'ready');
    await restart();
    assert.deepEqual(darts(rows).map(d => d.score), [1, 2, 3]);
    assert.equal(remaining(read), 495);
  });
}

for (const policy of ['manual', 'automatic']) for (const size of [1, 2, 3]) {
  test('Immediate checkout correction ' + policy + ', darts ' + size, async t => {
    const { read, game, rows, playerIds, restart } = await app(t, { players: size === 1 ? 1 : 2 });
    const score = (...args) => read().recordDetailedDart(dart(...args), context(read));
    const finish = async () => {
      await score(size === 1 ? 20 : size === 2 ? 10 : 5, 2);
      if (policy === 'manual') await read().confirmX01Visit(context(read));
      await game().flush();
      assert.equal(game().phase(), 'ready');
    };
    await read().startMatch({ playerIds, startScore: 40, visitCompletionPolicy: policy });
    const { matchId, legId } = context(read);
    if (size > 1) await score(20);
    if (size > 2) await score(10);
    await finish();
    const ticket = read().checkout;
    assert.ok(ticket?.final);
    assert.equal(await read().undoCheckout({ ...ticket }), false);
    const undo = read().undoCheckout(ticket);
    assert.equal(await read().undoCheckout(ticket), false);
    assert.equal(await undo, true);
    await game().flush();
    assert.equal(read().currentMatch.id, matchId);
    assert.equal(read().currentLegId, legId);
    assert.equal(read().currentMatch.visitCompletionPolicy, policy);
    assert.equal(read().matches[0].status, 'IN_PROGRESS');
    assert.equal(read().matches[0].legs.length, 0);
    assert.equal(read().currentLegWins[playerIds[0]], 0);
    assert.equal(read().currentLegState.currentPlayerId, playerIds[0]);
    assert.equal(remaining(read), [0, 40, 20, 10][size]);
    const prefix = [20, 10].slice(0, size - 1);
    assert.deepEqual(read().currentLegState.turnDarts.map(d => d.score), prefix);
    await restart();
    assert.deepEqual(read().currentLegState.turnDarts.map(d => d.score), prefix);
    await finish();
    assert.equal(await read().undoCheckout(ticket), false);
    assert.equal(read().matches.length, 1);
    assert.equal(read().matches[0].legs.length, 1);
    assert.deepEqual(darts(rows).map(d => d.score), [...prefix, [0, 40, 20, 10][size]]);
    const stats = require('../build/engine-tests/src/utils/stats.js').aggregatePlayerStats(read().matches, read().players, playerIds[0]);
    assert.equal(stats.recordedDarts.count, size);
    assert.equal(stats.checkouts.overall.successes, 1);
    assert.equal(stats.legsWon, 1);
    const fresh = read().checkout;
    read().dismissCheckout(fresh);
    assert.equal(await read().undoCheckout(fresh), false);
    await restart();
    assert.equal(read().checkout, undefined);
    assert.equal(await read().undoCheckout(fresh), false);
  });
}

test('Correct previous leg only until first new gameplay, restore previous wins and opponent balance', async t => {
  const { read, game, playerIds, rows } = await app(t, { players: 2 });
  await read().startMatch({ playerIds, startScore: 40, bestOfLegs: 3 });
  const first = read().currentLegId;
  const win = () => read().recordDetailedDart(dart(20, 2), context(read));
  await win();
  assert.equal(read().checkout.final, false);
  assert.ok(await read().undoCheckout(read().checkout));
  assert.equal(read().currentLegId, first);
  await win();
  const old = read().checkout;
  play(read, 1, 2, 3);
  assert.equal(await read().undoCheckout(old), false);
  await win();
  assert.equal(read().matches[0].legs.length, 2);
  assert.ok(await read().undoCheckout(read().checkout));
  await game().flush();
  assert.equal(read().currentLegState.scoresByPlayer[playerIds[1]], 34);
  assert.equal(read().currentLegState.currentPlayerId, playerIds[0]);
  assert.equal(read().currentLegWins[playerIds[0]], 1);
  assert.deepEqual(darts(rows).map(d => d.score).sort((a,b) => a-b), [1,2,3,40]);
});

test('Lost undo-checkout acknowledgement restores only the winning prefix once', async t => {
  let calls = 0;
  const { read, game, playerIds, rows, kill } = await app(t, { configure(c) {
    const submit = c.submit;
    c.submit = async (...args) => {
      const result = await submit(...args);
      if (args[0].command.kind === 'undo-checkout') { calls++; throw Error('lost response'); }
      return result;
    };
  } });
  await read().startMatch({ playerIds, startScore: 40 });
  await read().recordDetailedDart({ ...dart(20), source: 'dartboard', intendedTarget: {kind:'any-ring',segment:20} }, context(read));
  await read().recordDetailedDart(dart(10,2), context(read));
  const pending = read().undoCheckout(read().checkout);
  await game().flush();
  assert.equal(game().phase(), 'locked');
  assert.equal(read().currentMatch, undefined);
  await game().start();
  assert.equal(await pending, true);
  await kill();
  assert.equal(remaining(read), 20);
  assert.equal(calls, 1);
  const [d] = rows('SELECT * FROM x01_workspace_darts');
  assert.equal(d.source, 'dartboard');
  assert.equal(JSON.parse(d.intention).segment, 20);
  assert.equal(darts(rows).length, 0);
});
