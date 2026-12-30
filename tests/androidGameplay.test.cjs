const test = require('node:test');
const assert = require('node:assert/strict');
const { join, dirname } = require('node:path');
const { fixture } = require('./helpers/sqlite.cjs');
const { dart, quick, now } = require('./helpers/persistence.cjs');
const { createGameplay } = require('../build/engine-tests/android-gameplay/controller.js');
const { openFreshGameDatabase } = require('../build/engine-tests/src/database/freshGameDatabase.js');
const { capturePracticeInput } = require('../build/engine-tests/src/application/practiceOperations.js');
const { MAX_PENDING } = require('../build/engine-tests/android-gameplay/controller.js');

async function app(t, configure = () => {}) {
  t.after(() => owner?.close());
  const path = join(require('node:fs').realpathSync.native(dirname(fixture(t).path)), 'game.db');
  let record = { state: 'new', path }, serial = 0, owner, game;
  const binding = {
    async read() { return record; },
    async compareAndSet(expected, next) {
      assert.deepEqual(record, expected);
      record = next;
      return true;
    },
  };
  // An orderly restart (pause, exit) first saves accepted input. kill() models abrupt termination.
  async function restart(abrupt = false) {
    if (!abrupt) await game?.flush();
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
  const adding = read().addPlayer('Ada');
  assert.equal(await read().addPlayer('Duplicate'), false);
  await adding;
  assert.equal(read().players.length, 1);
  const playerIds = [read().players[0].id];
  return { read, playerIds, restart, kill: () => restart(true), game: () => game, flush: () => game.flush(),
    invalidate: () => game.invalidate() };
}

test('Back during a dispatched dart pauses only the same session after reconciliation', async t => {
  let release;
  let reached;
  const held = new Promise(resolve => { release = resolve; });
  const committed = new Promise(resolve => { reached = resolve; });
  const { read, playerIds, invalidate, restart, game } = await app(t, c => {
    const submit = c.submit;
    c.submit = async (command, lease) => {
      const result = await submit(command, lease);
      if (command.command.kind === 'record') {
        reached();
        await held;
      }
      return result;
    };
  });
  await read().changePractice({ type: 'start', playerIds });
  const displayed = read().practice.current;
  const input = capturePracticeInput(displayed);
  const dart = read().recordPracticeAttempt(input, quick(true));
  await committed;
  // Changed 2.6c.3 requirement: the working projection shows the dart before acknowledgement.
  assert.notEqual(read().practice.current, displayed);
  assert.equal(read().practice.current.attempts.length, 1);
  assert.equal(game().pending(), 1);
  assert.equal(await read().recordPracticeAttempt(input, quick(true)), undefined);
  invalidate();
  const pause = read().changePractice({ type: 'pause', sessionId: displayed.id });
  release();
  assert.ok(await dart);
  assert.ok(await pause);
  await restart();
  assert.equal(read().practice.current.status, 'paused');
  assert.equal(read().practice.current.attempts.length, 1);
});

test('Standard practice reads its archive only when a command changes archived rows', async t => {
  const reads = [];
  const { read, playerIds, game } = await app(t, c => {
    const load = c.loadHistory;
    c.loadHistory = request => { reads.push(request.domain); return load(request); };
  });
  assert.deepEqual(reads, ['x01', 'classic', 'standard-practice']);
  reads.length = 0;
  await read().changePractice({ type: 'start', playerIds });
  for (let i = 0; i < 20; i++) {
    if (game().pending() >= MAX_PENDING) await game().flush();
    assert.ok(await read().recordPracticeAttempt(capturePracticeInput(read().practice.current), quick(true)));
  }
  await game().flush();
  assert.deepEqual(reads, ['standard-practice']);
  assert.ok(await read().changePractice({ type: 'done', sessionId: read().practice.reviewSessionId }));
  assert.deepEqual(reads, ['standard-practice']);
  assert.equal(read().practice.history.length, 1);
});

test('Android projection guards input and restores Manual checkout, Undo, player history and edits', async t => {
  const { read, playerIds, restart, invalidate } = await app(t);
  const config = { playerIds, startScore: 40, bestOfLegs: 1, visitCompletionPolicy: 'manual' };
  assert.ok(await read().startMatch(config));
  const input = () => ({ matchId: read().currentMatch.id, legId: read().currentLegId,
    playerId: playerIds[0], legSnapshot: read().currentLegState });
  const stale = read();
  invalidate();
  assert.equal(await stale.recordDetailedDart(dart(20), input()), undefined);
  const old = input();
  await read().recordDetailedDart(dart(20, 3), old);
  assert.equal(read().currentLegState.turnStatus, 'BUST');
  assert.equal(await read().recordDetailedDart(dart(20), old), undefined);
  await read().undoDart(input());
  await read().recordDetailedDart(dart(20, 2), input());
  await restart();
  assert.equal((await read().confirmX01Visit(input())).outcome, 'match-completed');
  await read().updatePlayer(playerIds[0], { name: 'Bea', nickname: undefined });
  await read().togglePlayerHidden(playerIds[0]);
  await restart();
  assert.equal(read().players[0].name, 'Bea');
  assert.ok(read().players[0].isHidden);
  assert.equal(read().matches[0].legs[0].visits.length, 1);
  await read().togglePlayerHidden(playerIds[0]);
  await read().deleteMatch(read().matches[0].id);
  assert.equal(read().matches.length, 0);
  await read().startMatch({ ...config, bestOfLegs: 3, visitCompletionPolicy: 'automatic' });
  assert.equal((await read().recordDetailedDart(dart(20, 2), input())).outcome, 'leg-completed');
  assert.equal((await read().recordDetailedDart(dart(20, 2), input())).outcome, 'match-completed');
  assert.equal(read().matches[0].legs.length, 2);
});

test('Classic and Standard restoration, history, multiplayer, detailed and Quick evidence, winning Undo', async t => {
  const { read, playerIds, restart, invalidate, game } = await app(t);
  await read().startAroundTheClock(playerIds, 1);
  await read().registerAroundTheClockDart(false);
  await restart();
  assert.equal(read().aroundTheClockDartInTurn, 1);
  await read().registerAroundTheClockDart(true);
  assert.equal(read().aroundTheClockSessions.length, 1);
  await read().undoAroundTheClockDart();
  assert.equal(read().aroundTheClockSessions.length, 0);
  await read().addPlayer('Ben');
  const both = read().players.map(p => p.id);
  await read().changePractice({ type: 'start', playerIds: both });
  const attempt = async value => {
    if (game().pending() >= MAX_PENDING) await game().flush();
    return read().recordPracticeAttempt(capturePracticeInput(read().practice.current), value);
  };
  await attempt(dart(1));
  await attempt(quick(true));
  await attempt(quick(true));
  assert.equal(capturePracticeInput(read().practice.current).turn.playerId, both[1]);
  const sessionId = read().practice.current.id;
  assert.ok(await read().changePractice({ type: 'undo', sessionId }));
  const leaving = read().changePractice({ type: 'pause', sessionId });
  invalidate();
  assert.ok(await leaving);
  await restart();
  assert.equal(read().practice.current.status, 'paused');
  assert.ok(await read().changePractice({ type: 'resume', sessionId }));
  await restart();
  assert.equal(read().practice.current.attempts.length, 2);
  await read().changePractice({ type: 'start', playerIds, replaceId: sessionId });
  for (let i = 0; i < 20; i++) assert.ok(await attempt(i ? quick(true) : dart(1)));
  await restart();
  const review = read().practice.reviewSessionId;
  const rows = read().practice.history.find(s => s.id === review).attempts;
  assert.equal(rows.length, 20);
  assert.equal(rows[1].input.landing, undefined);
  assert.ok(await read().changePractice({ type: 'undo-winning', sessionId: review }));
  assert.equal(read().practice.current.attempts.length, 19);
  assert.equal(read().practice.history.length, 1);
});

test('Enrollment is explicit and restoration failure stays locked after acknowledgement', async () => {
  const opened = [];
  let readable = false;
  const coherent = { revision: 1, players: [], activeX01: null, classic: null, activePractice: { version: 1 } };
  const histories = {};
  const game = createGameplay(async enroll => {
    opened.push(enroll);
    if (!enroll) return null;
    return {
      recovery: { status: 'committed' },
      coordinator: {
        publication: () => ({ coherent, revision: 1, histories }),
        needsRestoration: () => !readable,
        refresh: async () => false,
        isBlocked: () => !readable,
        recover: async () => ({ status: 'idle' }),
        async loadHistory({ domain }) {
          histories[domain] = { revision: 1, domain, rows: [] };
          return true;
        },
      },
    };
  });
  await game.start();
  assert.equal(game.phase(), 'fresh');
  await game.initialize();
  assert.equal(game.phase(), 'locked');
  assert.throws(game.screen);
  await game.initialize();
  readable = true;
  await game.start();
  assert.equal(game.phase(), 'ready');
  assert.deepEqual(opened, [false, true]);
});

test('Only confirmed noncommit permits explicit retry, uncertainty only rechecks', async () => {
  let retries = 0;
  const game = createGameplay(async () => ({
    recovery: { status: 'retryable' },
    coordinator: {
      async retryPending() { retries++; return { status: 'uncertain' }; },
      async recover() { return { status: 'quarantined' }; },
    },
  }));
  await game.start();
  assert.equal(game.phase(), 'retry');
  assert.equal(retries, 0);
  await game.start();
  assert.equal(game.phase(), 'locked');
  await game.start();
  assert.equal(retries, 1);
  assert.throws(game.screen);
});

test('SQLite history export refuses pending input and leaves revision and practice evidence intact', async t => {
  const { readCommittedGameplay } = require('../build/engine-tests/android-gameplay/historySnapshot');
  const { historyJSON, overview } = require('../build/engine-tests/src/application/gameplayExport');
  let coordinator;
  const { read, playerIds, game, flush } = await app(t, c => { coordinator = c; });
  await read().changePractice({ type: 'start', playerIds });
  const attempt = read().recordPracticeAttempt(capturePracticeInput(read().practice.current), quick(true));
  assert.equal(await readCommittedGameplay(game()), undefined);
  await attempt;
  await flush();
  await read().changePractice({ type: 'abandon', sessionId: read().practice.current.id });
  const revision = coordinator.publication().revision;
  const state = await readCommittedGameplay(game());
  assert.equal(overview(state)['Standard sessions in history'], 1);
  const output = JSON.parse(historyJSON(state));
  assert.equal(output.standard[0].attempts[0].input.outcome, 'hit');
  assert.equal(output.standard[0].attempts[0].playerId, playerIds[0]);
  assert.equal(coordinator.publication().revision, revision);
});
