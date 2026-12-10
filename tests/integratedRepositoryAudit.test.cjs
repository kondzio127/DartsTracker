
const test = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, statSync } = require('node:fs');
const { now, dart, miss, quick, persistenceFixture } = require('./helpers/persistence.cjs');
const { createApplicationReads } = require('../build/engine-tests/src/database/applicationReads.js');
const { createRepositoryPorts } = require('../build/engine-tests/src/database/repositoryPersistence.js');
const { getPracticePlayerStats, getPracticeCompletionStats } = require('../build/engine-tests/src/utils/practiceStats.js');
const { getPlayerMatchStats, aggregatePlayerStats, getMatchWinnerId } = require('../build/engine-tests/src/utils/stats.js');

const ids = ['a', 'b', 'c', 'd'];
const sum = ns => ns.reduce((total, n) => total + n, 0);
const points = ([n, ring]) => n * ring;
const perThree = (score, darts) => score * 3 / darts;
const median = samples => +[...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)].toFixed(3);
const size = path => existsSync(path) ? statSync(path).size : 0;

function verifyStandard(session, ledger) {
  assert.equal(session.status, ledger.status);
  assert.deepEqual(session.playerIds, ledger.players);
  assert.equal(session.nextOrdinal, ledger.ordinal);
  assert.equal(session.winnerPlayerId, ledger.winner);
  assert.deepEqual(session.attempts.map(({ ordinal, playerId, input }) => [
    ordinal, playerId, input.intendedTarget.segment, input.kind, input.outcome, input.landing, input.source,
  ]), ledger.attempts.map(row => [row.ordinal, row.player, row.target, row.input.kind, row.input.outcome, row.input.landing, row.input.source]));
  for (const id of ledger.players) {
    const observations = ledger.attempts.filter(row => row.player === id);
    const physical = observations.filter(row => row.input.kind === 'dart');
    const completed = new Set(observations.filter(row => row.hit).map(row => row.target));
    const accuracy = rows => rows.length ? rows.filter(row => row.hit).length / rows.length : null;
    const stats = getPracticePlayerStats(session, id);
    assert.deepEqual([stats.recorded, stats.accuracy, stats.detailed.accuracy, stats.detailed.coverage],
      [observations.length, accuracy(observations), accuracy(physical), observations.length ? physical.length / observations.length : null]);
    assert.equal(stats.misses, physical.filter(row => row.input.landing.kind === 'miss').length);
    assert.equal(stats.offTarget, physical.filter(row => !row.hit && row.input.landing.kind !== 'miss').length);
    assert.equal(stats.quick.missedTarget, observations.filter(row => row.input.outcome === 'target-missed').length);
    assert.equal(stats.dartsPerCompletedTarget, completed.size
      ? observations.filter(row => completed.has(row.target)).length / completed.size : null);
    assert.deepEqual(stats.byTarget.map(target => target.accuracy), Array.from({ length: 20 }, (_, i) =>
      accuracy(observations.filter(row => row.target === i + 1))));
  }
}

test('interleaved file-backed coordinator audit reconciles all four repositories against independent ledgers', async t => {
  const f = persistenceFixture(t);
  let revision = 0;
  let rejections = 0;
  let recoveries = 0;
  let scoring = false;
  let executeMs = 0;
  const phases = { repository: [], prepareJournal: [], sealJournal: [], cleanupJournal: [], coordinatorResidual: [] };
  let journalMs;
  let trace = [];
  const commands = {};
  const overhead = [];
  const warm = { x01: [], classic: [], 'standard-practice': [] };
  const cold = {};
  const journalIds = [];
  const matchLedger = new Map();
  const standardLedger = new Map();
  const standardFrames = [];
  const classicFrames = [];
  const timed = async read => {
    const start = performance.now();
    const result = await read();
    return [result, +(performance.now() - start).toFixed(3)];
  };
  function connect() {
    const journal = f.journal;
    async function measureJournal(key, work) {
      const start = performance.now();
      try { return await work(); }
      finally { if (scoring) journalMs[key] += performance.now() - start; }
    }
    const base = createRepositoryPorts({ ...f.owner, transaction(requests) {
      if (scoring) trace.push(...requests.map(row => row.sql.replace(/\s+/g, ' ').trim()));
      return f.owner.transaction(requests);
    } });
    return f.compose({ ...base, async execute(input) {
      const start = performance.now();
      try { return await base.execute(input); }
      finally { executeMs = performance.now() - start; }
    }, readOperational() {
      assert.equal(scoring, false, 'A scoring command must not refresh every domain');
      return base.readOperational();
    }, restore() {
      assert.equal(scoring, false, 'A scoring command must not restore active history');
      return base.restore();
    }, readHistory(request) {
      assert.equal(scoring, false, 'A scoring command must not read application history');
      return base.readHistory(request);
    } }, { ...journal,
      compareAndSet(expected, next) {
        return measureJournal(next === null ? 'cleanupJournal' : 'prepareJournal', () => journal.compareAndSet(expected, next));
      },
      acknowledge(...args) {
        return measureJournal('sealJournal', () => journal.acknowledge(...args));
      },
    });
  }
  let c = connect();
  assert.equal((await c.recover()).status, 'idle');
  function view(domain) {
    const state = c.publication();
    if (state.domains[domain]) return state.domains[domain];
    if (domain === 'classic') return { workspace: state.coherent?.classic };
    if (domain === 'x01') return { active: state.coherent?.x01 };
    return state.coherent?.activePractice;
  }
  const account = (input, result) => {
    assert.equal(result.status, 'committed', JSON.stringify(result));
    assert.equal(result.firstAcknowledgement, true);
    assert.equal(result.acknowledgement.committedRevision, ++revision);
    journalIds.push(input.command.commandId);
    commands[input.domain] = (commands[input.domain] ?? 0) + 1;
  };
  async function run(domain, fields) {
    const input = c.prepare(domain, revision, typeof fields === 'function' ? fields : () => fields);
    scoring = ['record-dart', 'dart', 'record'].includes(input.command.kind);
    trace = [];
    journalMs = { prepareJournal: 0, sealJournal: 0, cleanupJournal: 0 };
    let result;
    try {
      const started = performance.now();
      result = await c.submit(input, c.captureInput(domain));
      if (scoring) {
        const elapsed = performance.now() - started;
        const nonRepository = Math.max(0, elapsed - executeMs);
        overhead.push(nonRepository);
        phases.repository.push(executeMs);
        phases.coordinatorResidual.push(Math.max(0, nonRepository - sum(Object.values(journalMs))));
        for (const [phase, duration] of Object.entries(journalMs)) phases[phase].push(duration);
        warm[domain].push(elapsed);
        for (const statement of trace) {
          assert.doesNotMatch(statement, /FROM classic_sessions ORDER BY|FROM x01_matches ORDER BY|history_position IS NOT NULL/);
        }
        if (domain === 'x01') assert.ok(trace.length <= 35, JSON.stringify(trace));
        if (domain === 'classic') assert.ok(trace.length <= 27, JSON.stringify(trace));
        if (domain === 'standard-practice') assert.ok(trace.length <= 23, JSON.stringify(trace));
      }
    } finally { scoring = false; }
    account(input, result);
    return input.command;
  }

  for (const [position, id] of ids.entries()) await run('player', { kind: 'create', player: { id, name: 'Player ' + (position + 1), createdAt: now } });
  const form = 'standard-practice';
  async function startStandard(id, players, replace) {
    if (replace) standardLedger.get(replace.sessionId).status = 'abandoned';
    await run(form, { kind: 'start', sessionId: id, playerIds: players, now, ...(replace ? { replace } : {}) });
    standardLedger.set(id, { players, status: 'active', turn: 0, slot: 0, ordinal: 1, hits: Object.fromEntries(players.map(id => [id, 0])), attempts: [] });
    standardFrames.length = 0;
  }
  async function attempt(id, choose) {
    const expected = standardLedger.get(id);
    const player = expected.players[expected.turn];
    const target = expected.hits[player] + 1;
    const input = choose(target);
    const hit = input.kind === 'reported-outcome' ? input.outcome === 'hit'
      : input.landing.kind === 'number' && input.landing.segment === target;
    const context = view(form).workspace.input;
    assert.deepEqual([context.playerId, context.dartSlot, context.target.segment], [player, expected.slot, target]);
    standardFrames.push({ turn: expected.turn, slot: expected.slot, hits: { ...expected.hits } });
    expected.attempts.push({ ordinal: expected.ordinal++, player, target, input, hit });
    if (hit) expected.hits[player]++;
    if (expected.hits[player] === 20) { expected.status = 'completed'; expected.winner = player; }
    else if (++expected.slot === 3) { expected.slot = 0; expected.turn = (expected.turn + 1) % expected.players.length; }
    await run(form, { kind: 'record', context, input, now });
    assert.deepEqual(view(form).workspace.progress.completedTargets, expected.hits);
  }
  async function standardAction(id, kind) {
    const expected = standardLedger.get(id);
    await run(form, { kind, context: view(form).workspace.token, ...(kind === 'abandon' ? { now } : {}) });
    if (kind === 'pause' || kind === 'resume' || kind === 'abandon') expected.status = { pause: 'paused', resume: 'active', abandon: 'abandoned' }[kind];
    if (kind === 'undo' || kind === 'undo-winning') {
      assert.ok(expected.attempts.pop());
      Object.assign(expected, standardFrames.pop(), { winner: undefined, status: 'active' });
    }
  }

  const classicPlayers = ['c', 'a', 'b'];
  let classicLedger = { actor: 0, slot: 0, rows: Object.fromEntries(classicPlayers.map(id => [id,
    { darts: 0, n: 0, streak: 0, best: 0 }])) };
  function checkClassic(workspace) {
    assert.deepEqual(workspace.playerIds, classicPlayers);
    assert.deepEqual([workspace.context.playerId, workspace.context.dartSlot],
      [classicPlayers[classicLedger.actor], classicLedger.slot]);
    for (const id of classicPlayers) {
      const expected = classicLedger.rows[id];
      const record = workspace.statesByPlayer[id];
      assert.deepEqual([record.dartsThrown, record.bestStreak, sum(Object.values(record.hitsByNumber))],
        [expected.darts, expected.best, expected.n]);
    }
  }
  async function classicDart(hit) {
    const workspace = view('classic').workspace;
    checkClassic(workspace);
    classicFrames.push(JSON.parse(JSON.stringify(classicLedger)));
    const id = classicPlayers[classicLedger.actor];
    const row = classicLedger.rows[id];
    row.darts++;
    if (hit) { row.n++; row.best = Math.max(row.best, ++row.streak); }
    else row.streak = 0;
    if (row.n === 20) classicLedger.winner = id;
    else if (++classicLedger.slot === 3) {
      classicLedger.slot = 0;
      classicLedger.actor = (classicLedger.actor + 1) % classicPlayers.length;
    }
    await run('classic', ({ id: allocate }) => ({ kind: 'dart', context: workspace.context, hit, historyId: allocate(), now }));
  }
  async function undoClassic() {
    await run('classic', { kind: 'undo', context: view('classic').workspace.context });
    classicLedger = classicFrames.pop();
    checkClassic(view('classic').workspace);
  }

  async function startMatch(id, playerIds, manual, sets) {
    const initial = id + '-first';
    await run('x01', { kind: 'start-match', matchId: id, legId: initial, now,
      config: { playerIds, startScore: 301, bestOfLegs: sets, visitCompletionPolicy: manual ? 'manual' : 'automatic' } });
    const m = { id, playerIds, manual, status: 'COMPLETED', legs: [] };
    matchLedger.set(id, m);
    return m;
  }
  const operation = ({ id, now }) => ({ visitId: id(), nextLegId: id(), now });
  async function x01Visit(m, leg, player, darts, pendingRestart = false) {
    const active = () => view('x01').active;
    assert.equal(active().leg.currentPlayerId, player);
    assert.equal(active().context.legId, leg.id);
    const before = leg.remaining[player];
    const raw = sum(darts.map(points));
    const left = before - raw;
    const bust = left < 0 || left === 1 || left === 0 && darts.at(-1)[1] !== 2;
    const checkout = !bust && left === 0;
    let cmd;
    for (const [segment, ring] of darts) {
      cmd = await run('x01', meta => ({ kind: 'record-dart', context: active().context, input: dart(segment, ring), metadata: operation(meta) }));
    }
    if (m.manual || darts.length < 3 && !bust && !checkout) {
      if (pendingRestart) {
        assert.equal((await f.reads().restore()).activeX01.leg.turnStatus, 'CHECKOUT');
        await restart();
      }
      cmd = await run('x01', meta => ({ kind: m.manual ? 'confirm-visit' : 'end-visit',
        context: active()?.context ?? c.publication().coherent.x01.context, metadata: operation(meta) }));
    }
    const after = bust ? before : left;
    leg.visits.push({ id: cmd.metadata.visitId, player, before, after, darts, total: bust ? 0 : raw, bust, checkout });
    leg.remaining[player] = after;
    if (checkout) leg.winner = player;
  }

  async function restart() {
    const before = await f.reads().restore();
    await f.restart();
    c = connect();
    assert.equal((await c.recover()).status, 'idle');
    recoveries++;
    assert.equal(await c.refresh(true), true);
    const restored = c.publication().coherent;
    assert.deepEqual(restored, before);
    return restored;
  }

  const auto = await startMatch('automatic', ['a', 'b'], false, 3);
  await run('classic', { kind: 'start', workspaceId: 'classic', playerIds: classicPlayers, maxTarget: 20, now });
  await startStandard('example', ['a']);
  const example = [quick(false), dart(1, 2), quick(true), miss, dart(3), quick(false), dart(4, 3), quick(true), dart(6, 2), quick(true)];
  const triples = [[20, 3], [20, 3], [20, 3]];
  let exampleIndex = 0;
  const initial = await f.reads().readOperational();
  await run('player', { kind: 'edit', playerId: 'b', changes: { name: 'Edited', nickname: 'tip' } });
  await run('player', { kind: 'set-hidden', playerId: 'b', hidden: true });
  const hidden = await f.reads().readOperational();
  assert.deepEqual([hidden.x01, hidden.classic, hidden.practice], [initial.x01, initial.classic, initial.practice]);
  assert.ok(hidden.players.find(player => player.id === 'b').isHidden);
  for (let i = 0; i < 2; i++) {
    const leg = { id: view('x01').active.context.legId, starter: auto.playerIds[i], remaining: { a: 301, b: 301 }, visits: [] };
    auto.legs.push(leg);
    if (i) await x01Visit(auto, leg, 'b', [[5, 1]]);
    for (const [index, route] of [triples, [[20, 3], [20, 1], [1, 1]], [[20, 1], [20, 1]], [[20, 2]]].entries()) {
      const other = await f.reads().readOperational();
      await x01Visit(auto, leg, 'a', route);
      const after = await f.reads().readOperational();
      assert.deepEqual([after.classic, after.practice], [other.classic, other.practice]);
      if (exampleIndex < example.length) await attempt('example', () => example[exampleIndex++]);
      await classicDart(index % 3 !== 0);
      if (index !== 3) await x01Visit(auto, leg, 'b', [[0, 1], [5, 1]]);
    }
  }
  await undoClassic();
  const archivedWhileHidden = (await f.reads().readHistory({ domain: 'x01', id: auto.id })).rows[0];
  assert.deepEqual(archivedWhileHidden.playerIds, ['a', 'b']);
  assert.ok((await f.reads().readOperational()).players.find(row => row.id === 'b').isHidden);
  while (exampleIndex < example.length) await attempt('example', () => example[exampleIndex++]);
  await standardAction('example', 'pause');
  assert.equal((await restart()).activePractice.current.status, 'paused');
  await c.refresh();
  const paused = c.publication().coherent.practice.workspace.token;
  await run(form, { kind: 'resume', context: paused });
  standardLedger.get('example').status = 'active';
  const simultaneous = c.publication().coherent.revision;
  assert.ok(simultaneous < revision);
  const raceFirst = c.prepare('player', revision, () => ({ kind: 'set-hidden', playerId: 'b', hidden: false }));
  const stale = c.prepare('classic', revision, () => ({ kind: 'dart',
    context: c.publication().coherent.classic.context, hit: false, historyId: 'never-written', now }));
  const [first, second] = await Promise.all([c.submit(raceFirst), c.submit(stale, c.captureInput('classic'))]);
  account(raceFirst, first);
  assert.equal(second.status, 'stale');
  assert.equal(second.revision, revision);
  rejections++;
  assert.equal(c.publication().coherent.revision, revision);

  await startStandard('mixed', ids, view(form).workspace.token);
  const archived = (await f.reads().readHistory({ domain: form, id: 'example' })).rows[0];
  verifyStandard(archived, standardLedger.get('example'));
  const exampleStats = getPracticePlayerStats(archived, 'a');
  assert.deepEqual([exampleStats.accuracy, exampleStats.detailed.accuracy, exampleStats.detailed.coverage,
    exampleStats.quick.missedTarget, exampleStats.misses], [0.7, 0.8, 0.5, 2, 1]);

  const manual = await startMatch('manual', ['b'], true, 1);
  const finalLeg = { id: manual.id + '-first', starter: 'b', remaining: { b: 301 }, visits: [] };
  manual.legs.push(finalLeg);
  await x01Visit(manual, finalLeg, 'b', triples);
  await x01Visit(manual, finalLeg, 'b', [[20, 3], [10, 1], [1, 1]]);
  await x01Visit(manual, finalLeg, 'b', [[25, 2]], true);
  const deleted = await startMatch('deleted', ['a', 'd'], false, 3);
  await run('x01', { kind: 'abandon-match', context: view('x01').active.context, now });
  assert.equal((await f.reads().readHistory({ domain: 'x01', id: deleted.id })).rows[0].status, 'ABANDONED');
  await run('x01', { kind: 'delete-match', matchId: deleted.id });
  matchLedger.delete(deleted.id);

  // All three workspaces stay live during this long lap. The open X01 visits
  // remain available at startup; they never contribute to completed-match stats.
  const open = await startMatch('unfinished', ['c', 'd', 'a', 'b'], false, 3);
  open.status = 'IN_PROGRESS';
  const openLeg = { id: open.id + '-first', starter: 'c', remaining: { a: 301, b: 301, c: 301, d: 301 }, visits: [] };
  let standardWinUndone = false;
  let classicWinUndone = false;
  for (let i = 0; !standardLedger.get('mixed').winner || !classicLedger.winner; i++) {
    assert.ok(i < 180);
    const before = i % 16 === 0 ? await f.reads().readOperational() : undefined;
    if (!standardLedger.get('mixed').winner) {
      await attempt('mixed', target => i % 2 ? quick(i % 9 !== 1) : i % 13 === 0 ? miss : dart(i % 11 === 0 ? target % 20 + 1 : target, i % 3 + 1));
      if (i === 3) await standardAction('mixed', 'undo');
      if (standardLedger.get('mixed').winner && !standardWinUndone) {
        standardWinUndone = true;
        await standardAction('mixed', 'undo-winning');
      }
    }
    const afterPractice = before && await f.reads().readOperational();
    if (afterPractice) assert.deepEqual([afterPractice.x01, afterPractice.classic], [before.x01, before.classic]);
    if (!classicLedger.winner) {
      await classicDart(i % 9 !== 1);
      if (classicLedger.winner && !classicWinUndone) {
        classicWinUndone = true;
        const wonId = view('classic').workspace.completedSessionId;
        await undoClassic();
        assert.ok(!(await f.reads().readHistory({ domain: 'classic' })).rows.some(row => row.id === wonId));
      }
    }
    if (afterPractice) {
      const afterClassic = await f.reads().readOperational();
      assert.deepEqual([afterClassic.x01, afterClassic.practice], [afterPractice.x01, afterPractice.practice]);
    }
    if (i % 4 === 0) await x01Visit(open, openLeg, open.playerIds[openLeg.visits.length % 4], [[0, 1]]);
  }
  assert.ok(standardWinUndone && classicWinUndone);
  const review = await restart();
  assert.equal(review.activePractice.review.id, 'mixed');
  verifyStandard(review.activePractice.review, standardLedger.get('mixed'));
  await standardAction('mixed', 'done');
  await startStandard('abandoned', ['d', 'c']);
  await attempt('abandoned', () => quick(false));
  await standardAction('abandoned', 'abandon');
  await startStandard('paused', ['d', 'a']);
  await attempt('paused', () => miss);
  await standardAction('paused', 'pause');

  let batchMs = 0;
  const measuredReads = createApplicationReads({ ...f.owner, async transaction(requests) {
    const start = performance.now();
    try { return await f.owner.transaction(requests); }
    finally { batchMs += performance.now() - start; }
  } });
  const readPhases = {};
  async function measureRead(key, read) {
    batchMs = 0;
    const [view, total] = await timed(read);
    readPhases[key] = { batch: +batchMs.toFixed(3), projectionAndOverhead: +Math.max(0, total - batchMs).toFixed(3) };
    return [view, total];
  }
  const [bounded, boundedMs] = await measureRead('bounded', () => measuredReads.readOperational());
  const [restored, restoredMs] = await measureRead('restoration', () => measuredReads.restore());
  const [complete, fullMs] = await measureRead('fullHistory', () => measuredReads.readAll());
  const [partial, partialMs] = await measureRead('singleSessionHistory', () => measuredReads.readHistory({ domain: form, id: 'mixed' }));
  for (const value of [bounded, restored, complete, partial]) assert.equal(value.revision, revision);
  assert.equal(Object.hasOwn(bounded.practice.workspace.session, 'attempts'), false);
  assert.equal(Object.hasOwn(bounded.x01.leg, 'visits'), false);
  assert.equal(partial.rows.length, 1);
  assert.equal(complete.activeX01.leg.visits.length, openLeg.visits.length);
  assert.equal(complete.activePractice.version, 2);
  assert.deepEqual(complete.activePractice.current, restored.activePractice.current);
  assert.equal(complete.players.find(player => player.id === 'b').name, 'Edited');
  const standard = [...complete.practiceSessions, complete.activePractice.current];
  assert.deepEqual(standard.map(row => row.id).sort(), [...standardLedger.keys()].sort());
  const independent = f.file.open();
  const raw = (sql, params) => independent.getAllAsync(sql, params);
  for (const session of standard) {
    const ledger = standardLedger.get(session.id);
    verifyStandard(session, ledger);
    const rows = await raw('SELECT * FROM practice_attempts WHERE session_id=? ORDER BY ordinal', [session.id]);
    assert.deepEqual(rows.map(row => [row.ordinal, row.player_id, row.intended_target, row.kind, row.outcome, row.source, row.landing_kind, row.segment, row.multiplier]),
      ledger.attempts.map(row => [row.ordinal, row.player, row.target, row.input.kind === 'dart' ? 'detailed' : row.input.kind,
        row.input.outcome ?? null, row.input.source ?? null, row.input.landing?.kind ?? null, row.input.landing?.segment ?? null, row.input.landing?.multiplier ?? null]));
  }
  assert.deepEqual(getPracticeCompletionStats(complete.practiceSessions), { finished: 1, abandoned: 2, excluded: 0, rate: 1 / 3 });
  assert.equal(complete.classicSessions.length, 1);
  const [classic] = complete.classicSessions;
  assert.equal(classic.winnerPlayerId, classicLedger.winner);
  assert.deepEqual(classic.results.map(row => [row.playerId, row.targetReached, row.dartsThrown, row.bestStreak, row.completed]),
    classicPlayers.map(id => [id, classicLedger.rows[id].n, classicLedger.rows[id].darts, classicLedger.rows[id].best, classicLedger.winner === id]));
  assert.deepEqual(complete.matches.map(m => m.id).sort(), [...matchLedger.keys()].sort());
  let visits = 0;
  let darts = 0;
  const completed = [];
  for (const match of complete.matches) {
    const expected = matchLedger.get(match.id);
    assert.equal(match.status, expected.status);
    assert.deepEqual(match.playerIds, expected.playerIds);
    const rawMembers = await raw('SELECT player_id FROM x01_match_players WHERE match_id=? ORDER BY position', [match.id]);
    assert.deepEqual(rawMembers.map(row => row.player_id), expected.playerIds);
    assert.deepEqual(match.legs.map(leg => [leg.id, leg.startingPlayerId, leg.winnerPlayerId]),
      expected.legs.map(leg => [leg.id, leg.starter, leg.winner]));
    if (match.status === 'COMPLETED') {
      assert.equal(getMatchWinnerId(match), expected.legs.at(-1).winner);
      completed.push(...expected.legs.map(leg => ({ ...leg, matchId: match.id })));
    }
    const actual = match.status === 'COMPLETED' ? match.legs : [complete.activeX01.leg];
    const expectedLegs = match.status === 'COMPLETED' ? expected.legs : [openLeg];
    for (const [i, leg] of expectedLegs.entries()) {
      assert.deepEqual(actual[i].visits.map(v => [v.id, v.playerId, v.remainingBefore, v.remainingAfter, v.totalScore, v.isBust, v.isCheckout, v.scores]),
        leg.visits.map(v => [v.id, v.player, v.before, v.after, v.total, v.bust, v.checkout, v.darts.map(points)]));
      const rows = await raw('SELECT * FROM x01_visits WHERE match_id=? AND leg_id=? ORDER BY sequence', [match.id, leg.id]);
      assert.deepEqual(rows.map(row => [row.sequence, row.id, row.credited_total, row.darts_used]),
        leg.visits.map((v, i) => [i + 1, v.id, v.total, v.darts.length]));
      for (const v of leg.visits) {
        const slots = await raw('SELECT * FROM x01_visit_darts WHERE match_id=? AND leg_id=? AND visit_id=? ORDER BY position', [match.id, leg.id, v.id]);
        assert.deepEqual(slots.map(row => [row.segment, row.multiplier, row.score]), v.darts.map(pair => [...pair, points(pair)]));
        darts += slots.length;
      }
      visits += rows.length;
    }
    if (match.status !== 'COMPLETED') continue;
    for (const id of expected.playerIds) {
      const played = expected.legs.flatMap(leg => leg.visits.filter(v => v.player === id));
      const stats = getPlayerMatchStats(match, id);
      assert.equal(stats.average.value, perThree(sum(played.map(v => v.total)), sum(played.map(v => v.darts.length))));
      assert.equal(stats.recordedDarts.count, sum(played.map(v => v.darts.length)));
      const successes = played.filter(v => v.checkout).length;
      // In these routes only 40, 50 and 121 (T20, S11, Bull) are checkout opportunities.
      const opportunities = played.filter(v => [40, 50, 121].includes(v.before)).length;
      assert.deepEqual(stats.checkouts.overall, { successes, opportunities, pct: opportunities ? successes * 100 / opportunities : null });
    }
  }
  for (const id of ['a', 'b']) {
    const legs = completed.map(leg => ({ ...leg, visits: leg.visits.filter(v => v.player === id) })).filter(leg => leg.visits.length);
    const firstNine = legs.flatMap(leg => leg.visits.flatMap(v => v.darts.map(pair => v.bust ? 0 : points(pair))).slice(0, 9));
    const stats = aggregatePlayerStats(complete.matches, complete.players, id);
    assert.equal(stats.first9.value, perThree(sum(firstNine), firstNine.length));
    assert.equal(stats.legsWon, legs.filter(leg => leg.winner === id).length);
    assert.equal(stats.matchesPlayed, id === 'a' ? 1 : 2);
    assert.equal(stats.doubles.innerBull, id === 'b' ? 1 : 0);
    assert.deepEqual(stats.doubles.bySegment, id === 'a' ? [{ segment: 20, count: 2 }] : []);
    const [best] = legs.filter(leg => leg.winner === id).map(leg => ({ legId: leg.id, matchId: leg.matchId, startScore: 301,
      dartsThrown: sum(leg.visits.map(v => v.darts.length)) })).sort((a, b) => a.dartsThrown - b.dartsThrown || (a.legId < b.legId ? -1 : 1));
    assert.deepEqual(stats.bestLeg, { ...best, avg3Dart: perThree(301, best.dartsThrown) });
  }

  assert.deepEqual(await raw('PRAGMA foreign_key_check'), []);
  assert.equal((await raw('PRAGMA integrity_check'))[0].integrity_check, 'ok');
  for (const table of ['x01_workspace', 'classic_workspace', 'practice_workspace']) {
    assert.equal((await raw('SELECT count(*) n FROM ' + table))[0].n, 1);
  }
  const receipts = await raw('SELECT * FROM command_receipts ORDER BY committed_revision');
  assert.deepEqual(receipts.map(row => row.committed_revision), Array.from({ length: revision }, (_, i) => i + 1));
  assert.deepEqual(receipts.map(row => row.command_id), journalIds);
  assert.equal(f.journal.count(), revision);
  const walBytes = size(f.file.path + '-wal');
  const receiptBytes = (await raw('SELECT sum(length(CAST(command_content AS BLOB))) AS total FROM command_receipts'))[0].total;
  assert.equal((await raw('PRAGMA wal_checkpoint(TRUNCATE)'))[0].busy, 0);

  await f.restart();
  c = connect();
  const [coldRecovery, coldMs] = await timed(() => c.recover());
  assert.equal(coldRecovery.status, 'idle');
  recoveries++;
  const coldState = await f.reads().restore();
  assert.deepEqual(coldState, restored);
  await c.refresh(true);
  const coldScoring = [
    ['x01', meta => ({ kind: 'record-dart', context: c.publication().coherent.x01.context, input: miss, metadata: operation(meta) })],
    ['classic', null], // Completed, so use an isolated new session for cold scoring.
    [form, null], // Paused, so resume on a new composition before measuring the first attempt.
  ];
  await run('classic', { kind: 'start', workspaceId: 'cold-classic', playerIds: ['a'], now });
  const retired = coldState.activePractice.workspace.token;
  await run(form, { kind: 'resume', context: retired });
  coldScoring[1][1] = ({ id }) => ({ kind: 'dart', context: view('classic').workspace.context, hit: false, historyId: id(), now });
  coldScoring[2][1] = () => ({ kind: 'record', context: view(form).workspace.input, input: miss, now });
  const reconciledRevision = revision - 2;
  const reconciledCommands = { ...commands, classic: commands.classic - 1, [form]: commands[form] - 1 };
  const warmMs = Object.fromEntries(Object.entries(warm).map(([domain, samples]) => [domain, median(samples)]));
  const overheadMs = median(overhead);
  const warmPhases = Object.fromEntries(Object.entries(phases).map(([phase, samples]) => [phase, median(samples)]));
  // A fresh repository instance has no private Practice progress memo.
  await c.refresh(true);
  const beforeCold = c.publication().coherent;
  c = connect();
  await c.recover();
  coldScoring[1][1] = ({ id }) => ({ kind: 'dart', context: beforeCold.classic.context, hit: false, historyId: id(), now });
  coldScoring[2][1] = () => ({ kind: 'record', context: beforeCold.activePractice.workspace.input, input: miss, now });
  for (const [domain, fields] of coldScoring) {
    const [_, elapsed] = await timed(() => run(domain, domain === 'x01'
      ? meta => ({ kind: 'record-dart', context: beforeCold.x01.context, input: miss, metadata: operation(meta) }) : fields));
    cold[domain] = elapsed;
  }
  assert.deepEqual(await raw('PRAGMA foreign_key_check'), []);
  assert.equal((await raw('PRAGMA integrity_check'))[0].integrity_check, 'ok');
  assert.deepEqual((await raw('SELECT command_id FROM command_receipts ORDER BY committed_revision')).map(row => row.command_id), journalIds);
  t.diagnostic(JSON.stringify({ revision: reconciledRevision, commands: reconciledCommands, benchmarkCommands: revision - reconciledRevision,
    finalRevision: revision, rejections, recoveries,
    visits, darts, standardAttempts: sum([...standardLedger.values()].map(row => row.attempts.length)),
    classicDarts: sum(Object.values(classicLedger.rows).map(row => row.darts)),
    matchLegs: completed.length, receiptBytes, walBytes, checkpointedBytes: size(f.file.path),
    ms: { boundedMs, restoredMs, fullMs, partialMs, coldMs, warmMs, coldScoring: cold, coordinatorMedianOverhead: overheadMs, warmPhases, readPhases } }));
});
