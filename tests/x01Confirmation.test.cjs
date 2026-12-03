const test = require('node:test');
const assert = require('node:assert/strict');
const mock = require('./storage.cjs');
const {
  useGameStore: store, getGameHydrationStatus, getX01ConfirmationStatus,
} = require('../build/engine-tests/src/store/gameStore.js');
const { x01VisitAction } = require('../build/engine-tests/src/application/x01Operations.js');
mock.restore();

const key = 'darts-tracker-store-v1';
const tick = () => new Promise(resolve => setImmediate(resolve));
const game = () => store.getState();
const leg = () => game().currentLegState;
const status = () => getX01ConfirmationStatus().kind;
const context = () => ({
  matchId: game().currentMatch.id, legId: game().currentLegId,
  playerId: leg().currentPlayerId, legSnapshot: leg(),
});
const number = (segment, multiplier = 1) => ({ kind: 'number', segment, multiplier });
const dart = (landing, source = 'keypad', captured = context()) =>
  game().recordDetailedDart({ kind: 'dart', landing, source }, captured);
const confirm = (captured = context()) => game().confirmX01Visit(captured);
const start = (startScore = 501, playerIds = ['a', 'b'], bestOfLegs = 1) =>
  game().startMatch({ playerIds, startScore, bestOfLegs, visitCompletionPolicy: 'manual' });
const action = () => x01VisitAction(leg(), 'manual');

async function restart() {
  await tick();
  const durable = mock.values.get(key);
  await store.setState(store.getInitialState(), true);
  mock.values.set(key, durable);
  await store.persist.rehydrate();
  assert.equal(getGameHydrationStatus().status, 'ready');
  assert.equal(mock.values.get(key), durable);
}

function intercept(t, method, handler) {
  const original = mock.storage[method];
  mock.storage[method] = handler;
  t.after(() => { mock.storage[method] = original; });
  return original;
}

test.before(() => store.persist.rehydrate());
test.beforeEach(() => store.setState(store.getInitialState(), true));

test('new defaults and legacy or unrecognised policy values resolve to Automatic', async () => {
  game().startMatch({ playerIds: ['a'], startScore: 501 });
  assert.equal(game().currentMatch.visitCompletionPolicy, 'automatic');
  await tick();
  for (const value of [undefined, 'unknown']) {
    const envelope = JSON.parse(mock.values.get(key));
    const match = { ...envelope.state.currentMatch, visitCompletionPolicy: value };
    envelope.state.currentMatch = match;
    envelope.state.matches = [match];
    const saved = JSON.stringify(envelope);
    mock.values.set(key, saved);
    await store.persist.rehydrate();
    assert.equal(mock.values.get(key), saved);
    for (const source of ['dartboard', 'keypad']) assert.equal(dart(number(20), source).outcome, 'dart-recorded');
    assert.equal(dart(number(20)).outcome, 'visit-completed');
    assert.equal(leg().turnDarts.length, 0);
    await tick();
  }
});

test('Manual draft, confirmation, reopened limit and stale input across rotation in one- and two-player matches', async () => {
  for (const players of [['a'], ['a', 'b']]) {
    start(501, players);
    assert.equal(action(), null);
    assert.equal(dart(number(20)).outcome, 'dart-recorded');
    assert.equal(action(), 'End Turn');
    assert.equal(dart(number(20, 3), 'dartboard').outcome, 'dart-recorded');
    assert.equal(dart({ kind: 'miss' }, 'dartboard').outcome, 'dart-recorded');
    assert.equal(action(), 'Confirm Visit');
    const stale = context();
    assert.equal(leg().currentPlayerId, 'a');
    assert.equal(leg().visits.length, 0);
    assert.equal(dart(number(20)).outcome, 'unchanged');
    assert.equal(game().endTurn(stale.legId, stale).outcome, 'unchanged');
    await restart();
    assert.equal(action(), 'Confirm Visit');
    assert.deepEqual(leg().turnDarts.map(d => d.score), [20, 60, 0]);
    assert.equal(dart(number(20), 'dartboard', stale).outcome, 'stale-visit');
    game().undoDart(context());
    const beforeFinish = context();
    assert.equal((await confirm()).outcome, 'visit-completed');
    assert.deepEqual(leg().visits[0].scores, [20, 60]);
    assert.equal(leg().currentPlayerId, players.at(-1));
    assert.equal(dart(number(20), 'dartboard', beforeFinish).outcome, 'stale-visit');
    assert.equal(game().undoDart(context()), undefined);
    dart(number(20), 'dartboard');
    await confirm();
    const beforeReopening = context();
    game().undoDart(beforeReopening);
    assert.equal(leg().turnDarts.length, 3);
    assert.equal(dart(number(20)).outcome, 'unchanged');
    assert.equal(dart(number(20), 'dartboard', beforeReopening).outcome, 'stale-visit');
    game().undoDart(context(), true);
    assert.equal(leg().turnDarts.length, 0);
    assert.equal(leg().scoresByPlayer.a, 501);
  }
});

test('Manual busts restore as editable, credit zero, and reopen as a blocked bust until corrected', async () => {
  for (const [score, bust] of [[40, number(20, 3)], [40, number(13, 3)], [20, number(20)]]) {
    start(score);
    assert.equal(dart(bust, 'dartboard').outcome, 'dart-recorded');
    await restart();
    assert.equal(action(), 'Confirm Bust');
    assert.equal(leg().scoresByPlayer.a, score);
    assert.equal(dart(number(1)).outcome, 'unchanged');
    game().undoDart(context());
    assert.equal(action(), null);
    dart(bust, 'keypad');
    assert.equal((await confirm()).outcome, 'visit-completed');
    assert.equal(leg().visits[0].isBust, true);
    assert.equal(leg().visits[0].totalScore, 0);
    assert.equal(leg().currentPlayerId, 'b');
    await restart();
    game().undoDart(context());
    assert.equal(action(), 'Confirm Bust');
    assert.equal(dart(number(1), 'dartboard').outcome, 'unchanged');
    game().undoDart(context());
    assert.equal(action(), null);
    assert.equal(leg().scoresByPlayer.a, score);
  }
});

test('Manual double and bull checkouts survive restart without legacy recovery and advance once when saved', async () => {
  for (const [score, winningDart, source] of [
    [40, number(20, 2), 'keypad'], [50, { kind: 'bull', multiplier: 2 }, 'dartboard'],
  ]) {
    start(score, ['a', 'b'], 3);
    const originalLeg = game().currentLegId;
    dart(winningDart, source);
    await restart();
    assert.equal(action(), 'Confirm Checkout');
    assert.equal(leg().winnerPlayerId, undefined);
    assert.equal(game().currentMatch.legs.length, 0);
    assert.equal(game().currentLegWins.a, 0);
    assert.equal(game().finishLegIfNeeded().matchFinished, false);
    assert.equal(dart(number(1)).outcome, 'unchanged');
    game().undoDart(context());
    assert.equal(leg().scoresByPlayer.a, score);
    dart(winningDart, source);
    const originalContext = context();
    assert.equal((await confirm()).outcome, 'leg-completed');
    assert.equal(await confirm(originalContext), undefined);
    assert.equal(dart(winningDart, source, originalContext).outcome, 'stale-leg');
    assert.notEqual(game().currentLegId, originalLeg);
    assert.equal(game().currentMatch.visitCompletionPolicy, 'manual');
    assert.equal(leg().currentPlayerId, 'b');
    assert.equal(game().currentLegWins.a, 1);
    await restart();
    assert.equal(game().currentMatch.legs.length, 1);
    assert.equal(game().currentLegWins.a, 1);
    dart({ kind: 'miss' }, source);
    await confirm();
    dart(winningDart, source);
    assert.equal((await confirm()).outcome, 'match-completed');
    await restart();
    assert.equal(game().currentMatch, undefined);
    assert.equal(game().matches.at(-1).legs.length, 2);
    assert.equal(game().matches.at(-1).status, 'COMPLETED');
  }
});

function attemptMutations(existingPlayerId, captured) {
  const before = game();
  game().addPlayer('Blocked');
  game().updatePlayer(existingPlayerId, { name: 'Blocked' });
  game().togglePlayerHidden(existingPlayerId);
  game().startMatch({ playerIds: ['c'], startScore: 301 });
  game().abandonMatch();
  game().deleteMatch(before.currentMatch.id);
  game().undoDart(captured, true);
  dart(number(1), 'dartboard', captured);
  game().endTurn(captured.legId, captured);
  game().finishLegIfNeeded();
  game().startAroundTheClock(['x']);
  game().registerAroundTheClockDart(true);
  game().undoAroundTheClockDart();
  game().resetAroundTheClock();
  store.setState(store.getInitialState(), true);
  store.persist.clearStorage();
  void store.persist.rehydrate();
  assert.equal(game(), before);
  assert.equal(getGameHydrationStatus().status, 'ready');
}

test('confirmation locks synchronously, queues behind draft writes and publishes once without middleware writeback', async t => {
  const player = game().addPlayer('Existing');
  start();
  game().startAroundTheClock(['x']);
  game().registerAroundTheClockDart(true);
  await tick();
  const writes = [];
  intercept(t, 'setItem', (writeKey, value) => new Promise(resolve => {
    writes.push(() => { mock.values.set(writeKey, value); resolve(); });
  }));
  let reentrant;
  const stop = store.subscribe(() => { reentrant = confirm(); });
  dart(number(20), 'dartboard');
  stop();
  assert.equal(await reentrant, undefined);
  const captured = context();
  const saving = confirm(captured);
  assert.equal(status(), 'saving');
  assert.equal(await confirm(captured), undefined);
  attemptMutations(player.id, captured);
  await tick();
  assert.equal(writes.length, 1);
  assert.equal(leg().visits.length, 0);
  writes[0]();
  await tick();
  assert.equal(writes.length, 2);
  let notifications = 0;
  const unsubscribe = store.subscribe(() => { notifications++; assert.equal(status(), 'saving'); });
  t.after(unsubscribe);
  writes[1]();
  assert.equal((await saving).outcome, 'visit-completed');
  await tick();
  assert.equal(writes.length, 2);
  assert.equal(notifications, 1);
  assert.equal(status(), 'idle');
  const durable = JSON.parse(mock.values.get(key));
  assert.equal(durable.version, 4);
  assert.deepEqual(durable.state.currentLegState, JSON.parse(JSON.stringify(leg())));
  assert.equal(durable.state.players[0].name, 'Existing');
});

test('rejection before writing permits correction or reuse of the same visit, next-leg ID and timestamp', async t => {
  start(40, ['a', 'b'], 3);
  dart(number(20, 2));
  await tick();
  const previous = mock.values.get(key);
  const attempts = [];
  intercept(t, 'setItem', async (writeKey, value) => {
    attempts.push(value);
    if (attempts.length < 3) throw new Error('pre-write failure');
    mock.values.set(writeKey, value);
  });
  assert.equal(await confirm(), undefined);
  assert.equal(status(), 'retry');
  assert.equal(action(), 'Confirm Checkout');
  assert.equal(mock.values.get(key), previous);
  assert.equal(await confirm(), undefined);
  assert.equal(attempts[1], attempts[0]);
  assert.equal((await confirm()).outcome, 'leg-completed');
  assert.equal(attempts[2], attempts[0]);
  assert.equal(mock.values.get(key), attempts[0]);
});

test('rejection after writing acknowledges the exact candidate without writing or publishing twice', async t => {
  start(50, ['a']);
  dart({ kind: 'bull', multiplier: 2 });
  await tick();
  let writes = 0;
  intercept(t, 'setItem', async (writeKey, value) => {
    writes++;
    mock.values.set(writeKey, value);
    throw new Error('late rejection');
  });
  let notifications = 0;
  t.after(store.subscribe(() => notifications++));
  const captured = context();
  assert.equal((await confirm(captured)).outcome, 'match-completed');
  assert.equal(await confirm(captured), undefined);
  await tick();
  assert.equal(writes, 1);
  assert.equal(notifications, 1);
  assert.equal(game().matches.at(-1).status, 'COMPLETED');
});

test('a known failed save can be retried without losing unrelated changes or regenerating the visit', async t => {
  const player = game().addPlayer('Original name');
  start();
  dart(number(20));
  await tick();
  const originalWrite = mock.storage.setItem;
  let rejected;
  intercept(t, 'setItem', async (writeKey, value) => {
    if (!rejected) {
      rejected = JSON.parse(value);
      throw new Error('write failed');
    }
    await originalWrite(writeKey, value);
  });
  assert.equal(await confirm(), undefined);
  assert.equal(status(), 'retry');
  game().updatePlayer(player.id, { name: 'Edited name' });
  assert.equal(status(), 'retry');
  assert.equal((await confirm()).outcome, 'visit-completed');
  const persisted = JSON.parse(mock.values.get(key)).state;
  assert.equal(persisted.players[0].name, 'Edited name');
  assert.deepEqual(persisted.currentLegState.visits, rejected.state.currentLegState.visits);
});

test('read-back failure holds every mutation until Check Save can acknowledge or allow correction', async () => {
  const originalRead = mock.storage.getItem;
  const originalWrite = mock.storage.setItem;
  const player = game().addPlayer('Existing');
  for (const wasWritten of [true, false]) {
    start();
    dart(number(20));
    await tick();
    const captured = context();
    let reads = 0;
    let writes = 0;
    mock.storage.getItem = async readKey => {
      if (++reads === 2) throw new Error('readback failed');
      return originalRead(readKey);
    };
    mock.storage.setItem = async (writeKey, value) => {
      writes++;
      if (wasWritten) await originalWrite(writeKey, value);
      throw new Error('ambiguous write');
    };
    try {
      assert.equal(await confirm(), undefined);
      assert.deepEqual(getX01ConfirmationStatus(), { kind: 'recovery', reason: 'unreadable' });
      attemptMutations(player.id, captured);
      assert.equal(await confirm(), undefined);
      const check = game().checkX01Confirmation();
      assert.equal(await game().checkX01Confirmation(), undefined);
      if (wasWritten) {
        assert.equal((await check).outcome, 'visit-completed');
      } else {
        assert.equal(await check, undefined);
        assert.equal(status(), 'retry');
        mock.storage.setItem = originalWrite;
        game().undoDart(captured);
        assert.equal(status(), 'idle');
        assert.equal(leg().turnDarts.length, 0);
      }
      assert.equal(writes, 1);
    } finally {
      mock.storage.setItem = originalWrite;
      mock.storage.getItem = originalRead;
    }
  }
});

test('unexpected durable snapshots are never overwritten during recovery', async t => {
  const player = game().addPlayer('Existing');
  start();
  dart(number(20));
  await tick();
  const previous = mock.values.get(key);
  const unexpected = JSON.stringify({ state: { players: [] }, version: 4 });
  const captured = context();
  let writes = 0;
  intercept(t, 'setItem', async writeKey => {
    writes++;
    mock.values.set(writeKey, unexpected);
    throw new Error('unknown state');
  });
  assert.equal(await confirm(), undefined);
  attemptMutations(player.id, captured);
  assert.equal(await game().checkX01Confirmation(), undefined);
  assert.deepEqual(getX01ConfirmationStatus(), { kind: 'recovery', reason: 'unexpected' });
  assert.equal(mock.values.get(key), unexpected);
  assert.equal(writes, 1);
  mock.values.set(key, previous);
  assert.equal(await game().checkX01Confirmation(), undefined);
  assert.equal(status(), 'retry');
});
