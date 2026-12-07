
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/sqlite.cjs');
const storage = require('./storage.cjs');
const { useGameStore: store } = require('../build/engine-tests/src/store/gameStore.js');
storage.restore();
const { capturePracticeInput } = require('../build/engine-tests/src/application/practiceOperations.js');
const { getPracticePlayerStats, getPracticeCompletionStats } = require('../build/engine-tests/src/utils/practiceStats.js');
const { createDatabaseOwner } = require('../build/engine-tests/src/database/databaseOwner.js');
const { createPlayerRepository } = require('../build/engine-tests/src/database/repositories/playerRepository.js');
const { createClassicRepository } = require('../build/engine-tests/src/database/repositories/classicRepository.js');
const { createStandardPracticeRepository } = require('../build/engine-tests/src/database/repositories/standardPracticeRepository.js');

const now = '2025-09-11T09:30:00Z';
const players = ['a', 'b', 'c', 'd'];
const quick = hit => ({ kind: 'reported-outcome', outcome: hit ? 'hit' : 'target-missed' });
const detailed = (segment, multiplier = 1, source = 'keypad') =>
  ({ kind: 'dart', source, landing: { kind: 'number', segment, multiplier } });
const miss = { kind: 'dart', source: 'dartboard', landing: { kind: 'miss' } };

async function setup(t) {
  const file = fixture(t);
  const owner = createDatabaseOwner(async () => file.open());
  const roster = createPlayerRepository(owner);
  for (const [revision, id] of players.entries()) assert.equal((await roster.execute({ kind: 'create',
    commandId: 'audit-player-' + id, expectedRevision: revision, player: { id, name: id, createdAt: now } })).status, 'committed');
  const standard = createStandardPracticeRepository(owner);
  const classic = createClassicRepository(owner);
  const independent = file.open();
  let sequence = 0;
  async function apply(repo, snapshot, kind, fields) {
    const command = { kind, commandId: 'audit-' + ++sequence, expectedRevision: snapshot.revision, ...fields };
    const result = await repo.execute(command);
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.snapshot;
  }
  return { standard, classic, independent, apply };
}

function expectedMetrics(session, expected, ids) {
  for (const id of ids) {
    const rows = expected.filter(attempt => attempt.playerId === id);
    const hits = rows.filter(row => row.hit).length;
    const physical = rows.filter(row => row.kind === 'detailed');
    const stats = getPracticePlayerStats(session, id);
    assert.equal(stats.recorded, rows.length);
    assert.equal(stats.attempts, rows.length);
    assert.equal(stats.accuracy, rows.length ? hits / rows.length : null);
    assert.equal(stats.detailed.coverage, rows.length ? physical.length / rows.length : null);
    assert.equal(stats.detailed.accuracy, physical.length ? physical.filter(row => row.hit).length / physical.length : null);
    assert.equal(stats.quick.missedTarget, rows.filter(row => row.kind === 'reported-outcome' && !row.hit).length);
    assert.equal(stats.misses, physical.filter(row => row.landing === 'miss').length);
    assert.equal(stats.offTarget, physical.filter(row => !row.hit && row.landing !== 'miss').length);
    for (const target of stats.byTarget) {
      const selected = rows.filter(row => row.target === target.target);
      assert.equal(target.accuracy, selected.length ? selected.filter(row => row.hit).length / selected.length : null);
    }
    const completed = new Set(rows.filter(row => row.hit).map(row => row.target));
    assert.equal(stats.dartsPerCompletedTarget, completed.size
      ? rows.filter(row => completed.has(row.target)).length / completed.size : null);
    const distribution = new Map();
    for (const row of physical) {
      const key = row.landing === 'miss' ? 'Miss' : 'SDT'[row.multiplier - 1] + row.segment;
      distribution.set(key, (distribution.get(key) ?? 0) + 1);
    }
    assert.deepEqual(stats.detailed.landings, [...distribution]);
  }
}

test('independent ledger reconciles one-to-four-player Standard sessions, coverage and lifecycle', async t => {
  const { independent, standard, apply } = await setup(t);
  let view = await standard.snapshot();
  const start = (id, playerIds, replace) => apply(standard, view, 'start', { sessionId: id, playerIds, now, ...(replace ? { replace } : {}) });
  const score = input => apply(standard, view, 'record', { context: view.workspace.input, input, now });
  const change = kind => apply(standard, view, kind, { context: view.workspace.token, ...(kind === 'abandon' ? { now } : {}) });
  view = await start('ten', ['a']);
  const example = [quick(false), detailed(1, 2), quick(true), miss, detailed(3), quick(false), detailed(4, 3), quick(true), detailed(6, 2), quick(true)];
  for (const input of example) view = await score(input);
  const stats = getPracticePlayerStats(await standard.findSession('ten'), 'a');
  assert.deepEqual([stats.accuracy, stats.detailed.accuracy, stats.detailed.coverage, stats.quick.missedTarget, stats.misses],
    [0.7, 0.8, 0.5, 2, 1]);
  assert.equal(stats.byTarget[7].accuracy, null);
  view = await score(quick(false));
  const firstMissAtEight = getPracticePlayerStats(await standard.findSession('ten'), 'a');
  assert.equal(firstMissAtEight.byTarget[7].accuracy, 0);
  assert.equal(firstMissAtEight.byTarget[8].accuracy, null);
  assert.equal(firstMissAtEight.misses, stats.misses);
  view = await change('pause');
  view = await change('resume');
  view = await start('empty', ['b'], view.workspace.token);
  view = await change('abandon');

  const ledger = [];
  for (const [count, mode] of [[1, 'quick'], [2, 'detailed'], [3, 'mixed'], [4, 'mixed']]) {
    const id = 'session-' + count;
    const ids = players.slice(0, count);
    view = await start(id, ids);
    let scores = Object.fromEntries(ids.map(id => [id, 0]));
    let index = 0;
    let slot = 0;
    let sequence = 1;
    const expected = [];
    const frames = [];
    let winner;
    let exerciseWinningUndo = count === 4;
    let iterations = 0;
    while (!winner) {
      assert.ok(++iterations <= 220);
      const playerId = ids[index];
      const target = scores[playerId] + 1;
      assert.deepEqual([view.workspace.input.playerId, view.workspace.input.dartSlot, view.workspace.input.target.segment],
        [playerId, slot, target]);
      let input;
      if (mode === 'quick' || mode === 'mixed' && iterations % 2) input = quick(iterations % 9 !== 1);
      else if (iterations % 11 === 1) input = miss;
      else input = detailed(iterations % 13 === 1 ? target % 20 + 1 : target, iterations % 3 + 1, 'dartboard');
      const physical = input.kind === 'dart';
      const landsOn = physical && input.landing.kind === 'number' ? input.landing.segment : null;
      const hit = physical ? landsOn === target : input.outcome === 'hit';
      frames.push({ scores: { ...scores }, index, slot });
      expected.push({ ordinal: sequence++, playerId, target, hit, kind: physical ? 'detailed' : input.kind,
        outcome: physical ? null : input.outcome, source: physical ? input.source : null,
        landing: physical ? input.landing.kind : null, segment: landsOn, multiplier: landsOn === null ? null : input.landing.multiplier });
      view = await score(input);
      if (hit) scores[playerId]++;
      if (hit && target === 20) {
        winner = playerId;
        assert.equal(view.workspace.session.status, 'completed');
      } else {
        slot++;
        if (slot === 3) { slot = 0; index = (index + 1) % ids.length; }
      }
      if ((iterations === 3 && count === 3) || winner && exerciseWinningUndo) {
        const won = !!winner;
        view = await change(won ? 'undo-winning' : 'undo');
        if (won) exerciseWinningUndo = false;
        winner = undefined;
        expected.pop();
        ({ scores, index, slot } = frames.pop());
      }
      assert.deepEqual(view.workspace.progress.completedTargets, scores);
    }
    const stored = await standard.findSession(id);
    assert.equal(stored.winnerPlayerId, winner);
    assert.equal(stored.nextOrdinal, sequence);
    assert.deepEqual(stored.playerIds, ids);
    const rows = await independent.getAllAsync('SELECT * FROM practice_attempts WHERE session_id=? ORDER BY ordinal', [id]);
    assert.deepEqual(rows.map(row => [row.ordinal, row.player_id, row.intended_target, row.kind, row.outcome, row.source, row.landing_kind, row.segment, row.multiplier]),
      expected.map(row => [row.ordinal, row.playerId, row.target, row.kind, row.outcome, row.source, row.landing, row.segment, row.multiplier]));
    assert.deepEqual(stored.attempts.map(attempt => [attempt.ordinal, attempt.playerId, attempt.input.intendedTarget.segment]),
      expected.map(row => [row.ordinal, row.playerId, row.target]));
    expectedMetrics(stored, expected, ids);
    view = await change('done');
    assert.equal(view.workspace, null);
    ledger.push({ count, mode, attempts: rows.length });
  }
  const history = await standard.listHistory();
  assert.deepEqual(history.map(session => session.id), ['ten', 'empty', 'session-1', 'session-2', 'session-3', 'session-4']);
  assert.deepEqual(getPracticeCompletionStats(history), { finished: 4, abandoned: 2, excluded: 0, rate: 4 / 6 });
  assert.equal(view.version, 2);
  t.diagnostic(JSON.stringify(ledger));
});

test('Classic independent summaries and SQLite parity with the AsyncStorage application', async t => {
  await store.persist.rehydrate();
  const { classic, apply, independent } = await setup(t);
  let snap = await classic.restoreWorkspace();
  const app = () => store.getState();
  const compare = () => {
    const domain = app();
    const live = snap.workspace;
    assert.deepEqual(live?.statesByPlayer ?? {}, domain.aroundTheClockStatesByPlayer);
    assert.equal(live?.playerIndex ?? 0, domain.aroundTheClockCurrentPlayerIndex);
    assert.equal(live?.context.dartSlot ?? 0, domain.aroundTheClockDartInTurn);
    assert.equal(live?.winnerPlayerId, domain.aroundTheClockWinnerPlayerId);
  };
  for (const maxTarget of [20, 25]) {
    const workspaceId = 'classic-' + maxTarget;
    const historyId = 'winner-' + maxTarget;
    app().startAroundTheClock(['a'], maxTarget);
    snap = await apply(classic, snap, 'start', { workspaceId, playerIds: ['a'], maxTarget, now });
    compare();
    const expected = { darts: 0, streak: 0, best: 0, hits: 0 };
    const sequence = [true, false, ...Array(maxTarget - 1).fill(true)];
    for (const hit of sequence) {
      app().registerAroundTheClockDart(hit);
      snap = await apply(classic, snap, 'dart', { context: snap.workspace.context, hit, historyId, now });
      expected.darts++;
      expected.hits += Number(hit);
      expected.streak = hit ? expected.streak + 1 : 0;
      expected.best = Math.max(expected.best, expected.streak);
      compare();
    }
    const row = await independent.getFirstAsync('SELECT * FROM classic_results WHERE session_id=?', [historyId]);
    assert.deepEqual([row.target_reached, row.darts_thrown, row.best_streak], [expected.hits, expected.darts, expected.best]);
    assert.deepEqual(JSON.parse(row.hits), Object.fromEntries(Array.from({ length: maxTarget }, (_, index) => [index + 1, 1])));
    const summary = (await classic.listSessions()).at(-1);
    assert.deepEqual(summary.results, app().aroundTheClockSessions.at(-1).results);
    app().undoAroundTheClockDart();
    snap = await apply(classic, snap, 'undo', { context: snap.workspace.context });
    compare();
    assert.equal(await independent.getFirstAsync('SELECT id FROM classic_sessions WHERE id=?', [historyId]), null);
    app().registerAroundTheClockDart(true);
    snap = await apply(classic, snap, 'dart', { context: snap.workspace.context, hit: true, historyId, now });
    compare();
    app().resetAroundTheClock();
    snap = await apply(classic, snap, 'reset', { context: snap.workspace.context });
    compare();
  }
  assert.deepEqual((await classic.listSessions()).map(session => session.maxTarget), [20, 25]);
});

test('Standard deterministic operations agree with the AsyncStorage application through result finalisation', async t => {
  await store.persist.rehydrate();
  store.setState({ players: players.map(id => ({ id, name: id, createdAt: now })) });
  const { standard, apply } = await setup(t);
  const app = () => store.getState();
  let snap = await standard.snapshot();
  const clean = session => {
    if (!session) return undefined;
    const { id: _id, createdAt: _created, endedAt: _ended, ...facts } = session;
    return facts;
  };
  const compare = async () => {
    const sql = await standard.restoreWorkspace();
    assert.equal(sql.version, app().practice.version);
    assert.deepEqual(clean(sql.current), clean(app().practice.current));
    assert.deepEqual((await standard.listHistory()).map(clean), app().practice.history.map(clean));
    assert.equal(!!sql.review, !!app().practice.reviewSessionId);
  };
  const start = async name => {
    const current = app().practice?.current;
    assert.equal(app().changePractice({ type: 'start', playerIds: ['a'], ...(current ? { replaceId: current.id } : {}) }), true);
    snap = await apply(standard, snap, 'start', { sessionId: name, playerIds: ['a'], now,
      ...(snap.workspace ? { replace: snap.workspace.token } : {}) });
    await compare();
  };
  const dart = async input => {
    assert.ok(app().recordPracticeAttempt(capturePracticeInput(app().practice.current), input));
    snap = await apply(standard, snap, 'record', { context: snap.workspace.input, input, now });
    await compare();
  };
  const change = async type => {
    const data = app().practice;
    assert.equal(app().changePractice({ type, sessionId: data.current?.id ?? data.reviewSessionId }), true);
    snap = await apply(standard, snap, type, { context: snap.workspace.token, ...(type === 'abandon' ? { now } : {}) });
    await compare();
  };
  await start('first');
  await dart(quick(false));
  await dart(miss);
  await change('undo');
  await change('pause');
  await change('resume');
  await start('replaced');
  for (let i = 1; i <= 20; i++) await dart(i % 2 ? quick(true) : detailed(i, 3));
  await change('undo-winning');
  await dart(detailed(20, 2));
  await change('done');
});
