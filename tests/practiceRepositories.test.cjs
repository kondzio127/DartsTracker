
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/sqlite.cjs');
const { createDatabaseOwner } = require('../build/engine-tests/src/database/databaseOwner.js');
const { migrations } = require('../build/engine-tests/src/database/migrations.js');
const { createPlayerRepository } = require('./helpers/isolatedRepositories.cjs');
const { createX01Repository } = require('./helpers/isolatedRepositories.cjs');
const { createClassicRepository } = require('./helpers/isolatedRepositories.cjs');
const { createStandardPracticeRepository } = require('./helpers/isolatedRepositories.cjs');

const now = '2025-04-03T11:35:07.012+01:00';
const hit = { kind: 'reported-outcome', outcome: 'hit' };
const missedTarget = { kind: 'reported-outcome', outcome: 'target-missed' };
const miss = { kind: 'dart', source: 'dartboard', landing: { kind: 'miss' } };
const number = (segment, multiplier = 1) => ({ kind: 'dart', source: 'keypad', landing: { kind: 'number', segment, multiplier } });
const run = (sql, params = []) => ({ kind: 'run', sql, params });
const playerCommand = (id, revision) => ({ kind: 'create', commandId: 'player-' + id, expectedRevision: revision,
  player: { id, name: id, createdAt: now } });

async function setup(t, ids = ['a', 'b']) {
  const file = fixture(t);
  const owner = createDatabaseOwner(async () => file.open());
  const players = createPlayerRepository(owner);
  for (const [index, id] of ids.entries()) assert.equal((await players.execute(playerCommand(id, index))).status, 'committed');
  return { file, owner, players, classic: createClassicRepository(owner), standard: createStandardPracticeRepository(owner) };
}
let serial = 0;
const identity = snapshot => ({ commandId: 'practice-' + ++serial, expectedRevision: snapshot.revision });
const classicStart = (snap, name, maxTarget, playerIds = ['a']) =>
  ({ ...identity(snap), kind: 'start', workspaceId: name, playerIds, maxTarget, now });
const classicDart = (snap, hit, historyId = 'classic-win-' + serial) =>
  ({ ...identity(snap), kind: 'dart', context: snap.workspace.context, hit, historyId, now });
const classicAction = (snap, kind) => ({ ...identity(snap), kind, context: snap.workspace.context });
const standardStart = (snap, id, playerIds = ['a'], replace) =>
  ({ ...identity(snap), kind: 'start', sessionId: id, playerIds, now, ...(replace ? { replace } : {}) });
const standardDart = (snap, input) => ({ ...identity(snap), kind: 'record', context: snap.workspace.input, input, now });
const standardAction = (snap, kind) => ({ ...identity(snap), kind, context: snap.workspace.token, ...(kind === 'abandon' ? { now } : {}) });

async function applied(repo, command) {
  const result = await repo.execute(command);
  assert.equal(result.status, 'committed', JSON.stringify(result));
  return result.snapshot;
}

test('migration 004 rolls back and retries from 1, 2 and 3 while preserving old records and receipts', async t => {
  for (const version of [1, 2, 3]) {
    const file = fixture(t);
    const old = createDatabaseOwner(async () => file.open(), migrations.slice(0, version));
    const cmd = playerCommand('a', 0);
    if (version === 1) {
      await old.query(run("INSERT INTO players(id,name,created_at) VALUES ('a','a','old')"));
    } else {
      assert.equal((await createPlayerRepository(old, version).execute(cmd)).status, 'committed');
    }
    if (version === 3) {
      const x01 = createX01Repository(old, version);
      const started = await applied(x01, { kind: 'start-match', commandId: 'old-x01', expectedRevision: 1,
        matchId: 'old-match', legId: 'old-leg', now, config: { startScore: 40, playerIds: ['a'] } });
      await applied(x01, { kind: 'record-dart', commandId: 'old-x01-win', expectedRevision: 2, context: started.active.context,
        input: number(20, 2), metadata: { visitId: 'old-visit', nextLegId: 'unused', now } });
    } else {
      await old.transaction([
        run("INSERT INTO x01_matches(id,start_score,status,created_at) VALUES ('old-match',40,'ABANDONED','old')"),
        run("INSERT INTO x01_match_players VALUES ('old-match','a',0)"),
      ]);
    }
    await file.connections[0].closeAsync();
    let fault = true;
    const owner = createDatabaseOwner(async () => {
      const db = file.open();
      if (fault) {
        const exec = db.execAsync;
        db.execAsync = async sql => {
          await exec(sql);
          if (sql === migrations[3].sql) { fault = false; throw new Error('practice migration fault'); }
        };
      }
      return db;
    });
    await assert.rejects(owner.initialize(), /practice migration fault/);
    assert.equal(file.connections[1].closed, true);
    const independent = file.open();
    assert.equal((await independent.getFirstAsync('PRAGMA user_version')).user_version, version);
    assert.equal(await independent.getFirstAsync("SELECT name FROM sqlite_master WHERE name='practice_sessions'"), null);
    assert.equal((await independent.getFirstAsync('SELECT id FROM players')).id, 'a');
    await owner.initialize();
    assert.equal((await independent.getFirstAsync('PRAGMA user_version')).user_version, 5);
    assert.deepEqual((await createX01Repository(owner).findMatch('old-match')).playerIds, ['a']);
    if (version > 1) assert.equal((await createPlayerRepository(owner).recover(cmd)).status, 'committed');
    if (version === 3) {
      assert.equal((await independent.getFirstAsync('SELECT id FROM x01_visits')).id, 'old-visit');
      assert.equal((await independent.getFirstAsync('SELECT count(*) AS n FROM command_receipts')).n, 3);
    }
    assert.deepEqual(await independent.getAllAsync('PRAGMA foreign_key_check'), []);
    assert.deepEqual(await createClassicRepository(owner).listSessions(), []);
    assert.equal((await createStandardPracticeRepository(owner).snapshot()).version, 1);
  }
});

test('fresh schema enforces practice participant, slot, variant and lifecycle constraints', async t => {
  const f = await setup(t);
  let view = await f.standard.snapshot();
  assert.deepEqual(await f.standard.execute(standardStart(view, 'unknown', ['missing'])), { status: 'rejected', reason: 'player-not-found' });
  assert.deepEqual(await f.classic.execute(classicStart(view, 'unknown', 25, ['missing'])), { status: 'rejected', reason: 'player-not-found' });
  assert.equal((await f.owner.query({ kind: 'first', sql: 'PRAGMA user_version' })).user_version, 5);
  view = await applied(f.standard, standardStart(view, 'standard'));
  await applied(f.classic, classicStart(view, 'classic', 25));
  const invalid = [
    "INSERT INTO practice_attempts VALUES ('standard',1,'b',1,'reported-outcome','hit',NULL,NULL,NULL,NULL)",
    "INSERT INTO practice_attempts VALUES ('standard',1,'a',1,'reported-outcome','target-missed','keypad','miss',NULL,NULL)",
    "INSERT INTO practice_attempts VALUES ('standard',1,'a',1,'detailed',NULL,'keypad','number',NULL,1)",
    "INSERT INTO practice_attempts VALUES ('standard',1,'a',1,'reported-outcome',NULL,NULL,NULL,NULL,NULL)",
    "UPDATE practice_sessions SET status='completed' WHERE id='standard'",
    "UPDATE practice_sessions SET next_ordinal=9007199254740992 WHERE id='standard'",
    "UPDATE practice_sessions SET next_ordinal=1.5 WHERE id='standard'",
    "INSERT INTO practice_attempts VALUES ('standard',9007199254740992,'a',1,'reported-outcome','hit',NULL,NULL,NULL,NULL)",
    "INSERT INTO classic_sessions VALUES ('bad-order',NULL,1,'now','now',NULL,'text-order')",
    "UPDATE practice_sessions SET status='completed',ended_at='now',history_position=10,winner_player_id='b' WHERE id='standard'",
    "INSERT INTO classic_undo VALUES ('different-workspace',3,'a','{}',0,0)",
    "UPDATE classic_workspace SET dart_slot=3",
    "UPDATE classic_workspace SET completed_session_id='missing'",
  ];
  for (const sql of invalid) await assert.rejects(f.owner.transaction([run(sql)]), /FOREIGN KEY|CHECK/);
  assert.deepEqual(await f.file.open().getAllAsync('PRAGMA foreign_key_check'), []);
});

test('Classic rotation, custom target and winning Undo affect exactly the linked history summary', async t => {
  const f = await setup(t);
  let view = await applied(f.classic, classicStart(await f.classic.restoreWorkspace(), 'classic', 3, ['a', 'b']));
  const firstContext = view.workspace.context;
  for (const input of [true, false, true]) view = await applied(f.classic, classicDart(view, input));
  assert.equal(view.workspace.context.playerId, 'b');
  assert.equal(view.workspace.statesByPlayer.a.currentTarget, 3);
  const delayed = classicDart(view, true);
  delayed.context = firstContext;
  assert.deepEqual(await f.classic.execute(delayed), { status: 'rejected', reason: 'stale-input' });
  for (let i = 0; i < 3; i++) view = await applied(f.classic, classicDart(view, false));
  const winner = classicDart(view, true, 'winning-history');
  view = await applied(f.classic, winner);
  const [history] = await f.classic.listSessions();
  assert.deepEqual(history.results.map(item => [item.playerId, item.completed, item.targetReached, item.dartsThrown, item.bestStreak]),
    [['a', true, 3, 4, 2], ['b', false, 0, 3, 0]]);
  assert.deepEqual(history.results[0].hitsByNumber, { 1: 1, 2: 1, 3: 1 });
  await f.owner.query(run("INSERT INTO classic_sessions VALUES ('unrelated',NULL,1,?,?,NULL,9000000)", [now, now]));
  const db = f.file.open();
  assert.equal((await db.getFirstAsync('SELECT completed_session_id FROM classic_workspace')).completed_session_id, 'winning-history');
  assert.deepEqual(await f.classic.execute(winner), { status: 'committed', committedRevision: view.revision, snapshot: view });
  view = await applied(f.classic, classicAction(view, 'undo'));
  assert.equal(view.workspace.statesByPlayer.a.isFinished, false);
  assert.equal(view.workspace.statesByPlayer.a.dartsThrown, 3);
  assert.deepEqual((await f.classic.listSessions()).map(item => item.id), ['unrelated']);
  assert.equal((await db.getFirstAsync("SELECT count(*) AS n FROM classic_results WHERE session_id='winning-history'")).n, 0);
  view = await applied(f.classic, classicStart(view, 'replacement', 25));
  assert.equal(view.workspace.maxTarget, 25);
  assert.equal(view.workspace.undoDepth, 0);
  view = await applied(f.classic, classicAction(view, 'reset'));
  assert.equal(view.workspace, null);
  assert.deepEqual((await f.classic.listSessions()).map(item => item.id), ['unrelated']);
});

test('Classic persists only 500 bounded before-state snapshots and never invents abandoned history', async t => {
  const f = await setup(t, ['a']);
  let view = await applied(f.classic, classicStart(await f.classic.restoreWorkspace(), 'long', 20));
  for (let i = 0; i < 511; i++) view = await applied(f.classic, classicDart(view, false));
  assert.equal(view.workspace.undoDepth, 500);
  const db = f.file.open();
  assert.equal((await db.getFirstAsync('SELECT count(*) AS n FROM classic_undo')).n, 500);
  await f.file.connections[0].closeAsync();
  const reopened = createClassicRepository(createDatabaseOwner(async () => f.file.open()));
  assert.deepEqual(await reopened.restoreWorkspace(), view);
  for (let i = 0; i < 500; i++) view = await applied(reopened, classicAction(view, 'undo'));
  assert.equal(view.workspace.statesByPlayer.a.dartsThrown, 11);
  assert.equal(view.workspace.undoDepth, 0);
  assert.deepEqual(await reopened.execute(classicAction(view, 'undo')), { status: 'rejected', reason: 'nothing-to-undo' });
  await applied(reopened, classicAction(view, 'reset'));
  assert.deepEqual(await reopened.listSessions(), []);
});

test('Standard payload v2, monotonic ordinals, pause, resume and replacement survive reopening', async t => {
  const f = await setup(t);
  let view = await applied(f.standard, standardStart(await f.standard.snapshot(), 'p1', ['a', 'b']));
  assert.equal(view.version, 1);
  view = await applied(f.standard, standardDart(view, number(1, 3)));
  assert.equal(view.version, 1);
  view = await applied(f.standard, standardDart(view, missedTarget));
  assert.equal(view.version, 2);
  const oldInput = view.workspace.input;
  view = await applied(f.standard, standardAction(view, 'undo'));
  assert.equal(view.version, 2);
  assert.equal(view.workspace.session.nextOrdinal, 3);
  assert.deepEqual(await f.standard.execute({ ...standardDart(view, miss), context: oldInput }),
    { status: 'rejected', reason: 'stale-input' });
  view = await applied(f.standard, standardDart(view, miss));
  view = await applied(f.standard, standardDart(view, missedTarget));
  assert.equal(view.workspace.input.playerId, 'b');
  const staleContext = view.workspace.input;
  view = await applied(f.standard, standardAction(view, 'pause'));
  assert.equal(view.workspace.input, undefined);
  await f.file.connections[0].closeAsync();
  const reopened = createStandardPracticeRepository(createDatabaseOwner(async () => f.file.open()));
  const restored = await reopened.restoreWorkspace();
  assert.equal(restored.current.status, 'paused');
  assert.deepEqual(restored.current.attempts.map(attempt => attempt.ordinal), [1, 3, 4]);
  view = await applied(reopened, standardAction(view, 'resume'));
  assert.deepEqual(await reopened.execute({ ...standardDart(view, hit), context: staleContext }),
    { status: 'rejected', reason: 'stale-input' });
  const fresh = standardStart(view, 'p2', ['b']);
  assert.deepEqual(await reopened.execute(fresh), { status: 'rejected', reason: 'stale-input' });
  view = await applied(reopened, { ...fresh, replace: view.workspace.token });
  view = await applied(reopened, standardAction(view, 'abandon'));
  assert.equal(view.workspace, null);
  assert.deepEqual((await reopened.listHistory()).map(session => [session.id, session.status, session.attempts.length]),
    [['p1', 'abandoned', 3], ['p2', 'abandoned', 0]]);
  assert.equal((await reopened.snapshot()).version, 2);
});

test('Standard completion, winning Undo and finalised history retain the same session identity', async t => {
  const f = await setup(t);
  let view = await applied(f.standard, standardStart(await f.standard.snapshot(), 'winning'));
  for (let i = 1; i <= 19; i++) view = await applied(f.standard, standardDart(view, hit));
  const original = standardDart(view, hit);
  view = await applied(f.standard, original);
  const retryOldTurn = snapshot => f.standard.execute({ ...original, ...identity(snapshot) });
  assert.deepEqual(await retryOldTurn(view), { status: 'rejected', reason: 'stale-input' });
  const review = await f.standard.restoreWorkspace();
  assert.equal(review.review.id, 'winning');
  assert.equal(review.review.attempts.at(-1).ordinal, 20);
  assert.equal(review.review.winnerPlayerId, 'a');
  const independently = f.file.open();
  const winningRow = await independently.getFirstAsync("SELECT * FROM practice_attempts WHERE session_id='winning' AND ordinal=20");
  assert.equal(winningRow.kind, 'reported-outcome');
  for (const key of ['source', 'landing_kind', 'segment', 'multiplier']) assert.equal(winningRow[key], null);
  const untouched = await f.standard.execute(standardStart(view, 'blocked', ['a'], view.workspace.token));
  assert.deepEqual(untouched, { status: 'rejected', reason: 'invalid-state' });
  const undo = standardAction(view, 'undo-winning');
  view = await applied(f.standard, undo);
  assert.equal(view.workspace.session.id, 'winning');
  assert.equal(view.workspace.session.nextOrdinal, 21);
  assert.equal(view.workspace.input.target.segment, 20);
  assert.deepEqual(await retryOldTurn(view), { status: 'rejected', reason: 'stale-input' });
  assert.deepEqual(await f.standard.listHistory(), []);
  assert.equal((await f.standard.recover(original)).snapshot.revision, view.revision);
  view = await applied(f.standard, standardDart(view, number(20, 2)));
  view = await applied(f.standard, standardAction(view, 'done'));
  assert.equal(view.workspace, null);
  assert.deepEqual(await retryOldTurn(view), { status: 'rejected', reason: 'stale-input' });
  const [record] = await f.standard.listHistory();
  assert.equal(record.id, 'winning');
  assert.equal(record.attempts.at(-1).ordinal, 21);
  assert.equal(record.nextOrdinal, 22);
  assert.equal(record.attempts.at(-1).input.landing.multiplier, 2);
  assert.deepEqual(await f.standard.execute({ ...undo, ...identity(view) }), { status: 'rejected', reason: 'stale-input' });
});


test('four repositories share global revision and receipt namespace while their workspaces remain independent', async t => {
  const f = await setup(t);
  const x01 = createX01Repository(f.owner);
  const opened = await applied(x01, { kind: 'start-match', commandId: 'active-x01', expectedRevision: 2,
    matchId: 'match', legId: 'leg', now, config: { playerIds: ['a'], startScore: 501 } });
  const classicCommand = classicStart(opened, 'classic', 20);
  const practiceCommand = standardStart(opened, 'standard');
  const pair = await Promise.all([f.classic.execute(classicCommand), f.standard.execute(practiceCommand)]);
  assert.deepEqual(pair.map(result => result.status).sort(), ['committed', 'stale']);
  let classic = await f.classic.restoreWorkspace();
  let practice = await f.standard.snapshot();
  if (!classic.workspace) classic = await applied(f.classic, classicStart(classic, 'classic', 20));
  if (!practice.workspace) practice = await applied(f.standard, standardStart(await f.standard.snapshot(), 'standard'));
  const classicToken = classic.workspace.context;
  const practiceInput = practice.workspace.input;
  const hidden = { kind: 'set-hidden', commandId: 'player-hide', expectedRevision: practice.revision, playerId: 'a', hidden: true };
  assert.equal((await f.players.execute(hidden)).status, 'committed');
  assert.deepEqual((await f.classic.restoreWorkspace()).workspace.context, classicToken);
  assert.deepEqual((await f.standard.snapshot()).workspace.input, practiceInput);
  const withHiddenPlayer = await f.standard.snapshot();
  assert.deepEqual(await f.standard.execute(standardStart(withHiddenPlayer, 'hidden-start', ['a'], withHiddenPlayer.workspace.token)),
    { status: 'rejected', reason: 'player-not-found' });
  assert.deepEqual((await x01.snapshot()).active.context, opened.active.context);
  const command = { ...classicDart(await f.classic.restoreWorkspace(), false), commandId: hidden.commandId };
  assert.deepEqual(await f.classic.execute(command), { status: 'conflict' });
  const dart = { kind: 'record-dart', commandId: 'x01-interleaved', expectedRevision: (await x01.snapshot()).revision,
    context: opened.active.context, input: number(20, 3), metadata: { visitId: 'v', nextLegId: 'next', now } };
  const afterX01 = await applied(x01, dart);
  assert.deepEqual(await f.standard.execute({ ...standardDart({ ...practice, revision: afterX01.revision }, hit), commandId: dart.commandId }),
    { status: 'conflict' });
  assert.deepEqual((await f.classic.restoreWorkspace()).workspace.context, classicToken);
  const score = standardDart(await f.standard.snapshot(), hit);
  const [first, retry] = await Promise.all([f.standard.execute(score), f.standard.execute(score)]);
  assert.deepEqual(first, retry);
  assert.equal(first.snapshot.workspace.session.nextOrdinal, 2);
  assert.deepEqual(await f.standard.execute({ ...score, input: missedTarget }), { status: 'conflict' });
  assert.deepEqual((await x01.snapshot()).active, afterX01.active);
  const independent = f.file.open();
  assert.equal((await independent.getFirstAsync('SELECT count(*) AS n FROM practice_attempts')).n, 1);
});

const tracked = ['game_revision', 'command_receipts', 'classic_sessions', 'classic_results', 'classic_workspace', 'classic_workspace_players',
  'classic_undo', 'practice_format', 'practice_sessions', 'practice_participants', 'practice_attempts', 'practice_workspace'];
async function durable(db) {
  return Promise.all(tracked.map(table => db.getAllAsync('SELECT * FROM ' + table + ' ORDER BY rowid')));
}

test('Classic and Standard completion and winning Undo roll back at every write and at COMMIT', async t => {
  for (const [type, action] of [['classic','win'], ['classic','undo'], ['standard','win'], ['standard','undo']]) {
    const f = await setup(t, ['a']);
    let command;
    const make = type === 'classic' ? createClassicRepository : createStandardPracticeRepository;
    if (type === 'classic') {
      let view = await applied(f.classic, classicStart(await f.classic.restoreWorkspace(), 'game', 1));
      command = classicDart(view, true, 'win');
      if (action === 'undo') {
        view = await applied(f.classic, command);
        command = classicAction(view, 'undo');
      }
    } else {
      let view = await applied(f.standard, standardStart(await f.standard.snapshot(), 'game'));
      for (let numberOfTarget = 1; numberOfTarget < 20; numberOfTarget++) {
        view = await applied(f.standard, standardDart(view, number(numberOfTarget, 2)));
      }
      command = standardDart(view, hit); // Includes the first v1-to-v2 transition.
      if (action === 'undo') {
        view = await applied(f.standard, command);
        command = standardAction(view, 'undo-winning');
      }
    }
    const db = f.file.connections[0];
    const independent = f.file.open();
    const before = await durable(independent);
    const run = db.runAsync;
    const exec = db.execAsync;
    let planned = 1;
    const repo = make({ ...f.owner, transaction(requests) {
      if (requests[0].kind === 'run') planned = requests.length;
      return f.owner.transaction(requests);
    } });
    for (let stop = 1; stop <= planned + 1; stop++) {
      let steps = 0;
      const fault = new Error(type + ' ' + action + ' fault ' + stop);
      db.runAsync = async (sql, params) => {
        const result = await run(sql, params);
        if (++steps === stop) throw fault;
        return result;
      };
      db.execAsync = async sql => {
        if (sql === 'COMMIT' && steps === planned && stop === planned + 1) { steps++; throw fault; }
        await exec(sql);
      };
      assert.deepEqual(await repo.execute(command), { status: 'retryable', revision: command.expectedRevision, cause: fault });
      assert.equal(steps, stop);
      assert.equal(db.native.isTransaction, false);
      db.runAsync = run;
      db.execAsync = exec;
      assert.deepEqual(await durable(independent), before);
      assert.equal((await repo.recover(command)).status, 'retryable');
    }
    assert.equal((await repo.execute(command)).status, 'committed');
    assert.deepEqual(await independent.getAllAsync('PRAGMA foreign_key_check'), []);
  }
});

test('Practice recovery uses a durable COMMIT receipt and stays uncertain when recovery reads fail', async t => {
  for (const kind of ['classic', 'standard']) {
    const f = await setup(t, ['a']);
    const classic = kind === 'classic';
    const base = f[kind];
    const create = classic ? createClassicRepository : createStandardPracticeRepository;
    const view = classic
      ? await applied(base, classicStart(await base.restoreWorkspace(), 'classic', 2))
      : await applied(base, standardStart(await base.snapshot(), 'standard'));
    const input = classic ? classicDart(view, true) : standardDart(view, hit);
    let unavailable = false;
    const fault = new Error('Reads unavailable after commit');
    const db = f.file.connections[0];
    const exec = db.execAsync;
    db.execAsync = async sql => {
      await exec(sql);
      if (sql === 'COMMIT' && db.native.prepare('SELECT revision FROM game_revision').get().revision > input.expectedRevision) {
        unavailable = true;
        throw new Error('Acknowledgement lost after SQLite COMMIT');
      }
    };
    const faulty = create({ ...f.owner, transaction(requests) {
      if (unavailable) return Promise.reject(fault);
      return f.owner.transaction(requests);
    } });
    assert.deepEqual(await faulty.execute(input), { status: 'uncertain', cause: fault });
    assert.equal(db.closed, true);
    assert.deepEqual(await faulty.recover(input), { status: 'uncertain', cause: fault });
    const disk = f.file.open();
    assert.equal((await disk.getFirstAsync('SELECT command_id FROM command_receipts WHERE committed_revision=?',
      [input.expectedRevision + 1])).command_id, input.commandId);
    const restarted = create(createDatabaseOwner(async () => f.file.open()));
    const real = await restarted.recover(input);
    assert.equal(real.status, 'committed');
    const updated = await applied(restarted, classic ? classicDart(real.snapshot, true) : standardDart(real.snapshot, hit));
    assert.deepEqual(await restarted.recover(input),
      { status: 'committed', committedRevision: input.expectedRevision + 1, snapshot: updated });
    assert.deepEqual(await restarted.execute(input), await restarted.recover(input));
  }
});


test('attempt mutations invalidate warm evidence and changes during planning roll back the guarded command', async t => {
  const f = await setup(t, ['a']);
  const independent = f.file.open();
  let view = await applied(f.standard, standardStart(await f.standard.snapshot(), 'evidence'));
  view = await applied(f.standard, standardDart(view, hit));
  view = await applied(f.standard, standardDart(view, hit));
  const input = standardDart(view, hit);
  assert.equal(view.workspace.input.target.segment, 3);
  assert.equal((await independent.getFirstAsync("SELECT evidence_revision FROM practice_sessions WHERE id='evidence'")).evidence_revision, 3);
  await independent.runAsync("UPDATE practice_attempts SET outcome='target-missed' WHERE ordinal=1", []);
  assert.equal((await independent.getFirstAsync('SELECT input_revision FROM practice_workspace')).input_revision, view.workspace.token.inputRevision);
  assert.equal((await independent.getFirstAsync("SELECT evidence_revision FROM practice_sessions WHERE id='evidence'")).evidence_revision, 4);
  const corrupt = await durable(independent);
  await assert.rejects(f.standard.snapshot(), /does not replay/);
  await assert.rejects(f.standard.restoreWorkspace(), /does not replay/);
  assert.equal((await f.standard.execute(input)).status, 'uncertain');
  assert.equal((await f.standard.recover(input)).status, 'uncertain');
  assert.deepEqual(await durable(independent), corrupt);

  await independent.runAsync("UPDATE practice_attempts SET outcome='hit' WHERE ordinal=1", []);
  assert.deepEqual(await f.standard.snapshot(), view);
  let changed = false;
  const raced = createStandardPracticeRepository({ ...f.owner, async transaction(requests) {
    if (!changed && requests[0].kind === 'run') {
      changed = true;
      await independent.runAsync("UPDATE practice_attempts SET outcome='target-missed' WHERE ordinal=1", []);
    }
    return f.owner.transaction(requests);
  } });
  await raced.snapshot();
  assert.equal((await raced.execute(input)).status, 'uncertain');
  assert.equal((await independent.getFirstAsync('SELECT revision FROM game_revision')).revision, view.revision);
  assert.equal((await independent.getFirstAsync('SELECT count(*) AS n FROM practice_attempts')).n, 2);
  assert.equal(await independent.getFirstAsync('SELECT * FROM command_receipts WHERE command_id=?', [input.commandId]), null);
  await independent.runAsync("UPDATE practice_attempts SET outcome='hit' WHERE ordinal=1", []);
  const appliedView = await applied(raced, input);
  assert.deepEqual((await raced.restoreWorkspace()).workspace, appliedView.workspace);
});

test('Classic rejects a cross-workspace winner link and a malformed same-origin link without changing history', async t => {
  const f = await setup(t, ['a']);
  let view = await applied(f.classic, classicStart(await f.classic.restoreWorkspace(), 'different', 1));
  view = await applied(f.classic, classicDart(view, true, 'different-win'));
  view = await applied(f.classic, classicStart(view, 'same-origin', 1));
  view = await applied(f.classic, classicDart(view, true, 'older-win'));
  view = await applied(f.classic, classicStart(view, 'same-origin', 1));
  view = await applied(f.classic, classicDart(view, true, 'current-win'));
  const undo = classicAction(view, 'undo');
  await assert.rejects(f.owner.query(run("UPDATE classic_workspace SET completed_session_id='different-win'")), /FOREIGN KEY/);
  await assert.rejects(f.owner.query(run("UPDATE classic_workspace SET completed_session_id='older-win'")), /FOREIGN KEY/);
  const independent = f.file.open();
  await independent.runAsync("UPDATE classic_workspace SET completed_session_id='older-win'"); // Deliberate corruption via the independent connection with FKs off.
  const malformed = await durable(independent);
  assert.equal((await f.classic.execute(undo)).status, 'uncertain');
  assert.equal((await f.classic.recover(undo)).status, 'uncertain');
  assert.deepEqual(await durable(independent), malformed);
  await independent.runAsync("UPDATE classic_workspace SET completed_session_id='current-win'");
  const lastUndo = await independent.getFirstAsync("SELECT * FROM classic_undo WHERE input_revision=?", [view.workspace.context.inputRevision]);
  const beforeState = JSON.parse(lastUndo.previous_state);
  await independent.runAsync('UPDATE classic_undo SET previous_state=? WHERE input_revision=?',
    [JSON.stringify({ ...beforeState, dartsThrown: 17 }), lastUndo.input_revision]);
  const invalidCheckpoint = await durable(independent);
  assert.equal((await f.classic.execute(undo)).status, 'uncertain');
  assert.deepEqual(await durable(independent), invalidCheckpoint);
  await independent.runAsync('UPDATE classic_undo SET previous_state=? WHERE input_revision=?', [lastUndo.previous_state, lastUndo.input_revision]);
  await applied(f.classic, undo);
  assert.deepEqual((await f.classic.listSessions()).map(item => item.id), ['different-win', 'older-win']);
});

test('old Classic inputs remain stale after identical Undo, rotation, reset, replacement and reopen', async t => {
  const f = await setup(t);
  let view = await applied(f.classic, classicStart(await f.classic.restoreWorkspace(), 'workspace', 2, ['a','b']));
  const original = view.workspace.context;
  const old = [];
  const step = async (hit) => {
    old.push(view.workspace.context);
    view = await applied(f.classic, classicDart(view, hit));
  };
  await step(false);
  view = await applied(f.classic, classicAction(view, 'undo'));
  assert.deepEqual({ ...view.workspace.context, inputRevision: original.inputRevision }, original);
  await step(false);
  await step(false);
  await step(false);
  assert.equal(view.workspace.context.playerId, 'b');
  old.push(view.workspace.context);
  view = await applied(f.classic, classicStart(view, 'workspace', 2));
  await step(true);
  await step(true);
  old.push(view.workspace.context);
  view = await applied(f.classic, classicAction(view, 'undo'));
  old.push(view.workspace.context);
  view = await applied(f.classic, classicAction(view, 'reset'));
  view = await applied(f.classic, classicStart(view, 'workspace', 2));
  await f.file.connections[0].closeAsync();
  const restarted = createClassicRepository(createDatabaseOwner(async () => f.file.open()));
  for (const context of old) {
    assert.deepEqual(await restarted.execute({ ...classicDart(view, false), context }), { status: 'rejected', reason: 'stale-input' });
  }
  assert.deepEqual(await restarted.restoreWorkspace(), view);
});

test('Standard input checks reject stale identities and Quick attempts do not upgrade on rejection', async t => {
  const f = await setup(t);
  let view = await applied(f.standard, standardStart(await f.standard.snapshot(), 'same-turn', ['a','b']));
  const first = view.workspace.input;
  const independent = f.file.open();
  const sealed = await durable(independent);
  for (const context of [{ ...first, sessionId: 'wrong' }, { ...first, playerId: 'b' },
    { ...first, dartSlot: 2 }, { ...first, target: { kind: 'any-ring', segment: 2 } }]) {
    assert.deepEqual(await f.standard.execute({ ...standardDart(view, hit), context }), { status: 'rejected', reason: 'stale-input' });
  }
  await assert.rejects(f.standard.execute(standardDart(view, { ...hit, intendedTarget: first.target })), TypeError);
  await assert.rejects(f.standard.execute(standardDart(view, { ...number(1), landing: { ...number(1).landing, other: 10 } })), TypeError);
  assert.deepEqual(await durable(independent), sealed);
  view = await applied(f.standard, standardDart(view, missedTarget));
  assert.equal(view.version, 2);
  const consumedOrdinals = [1];
  for (let i = 0; i < 3; i++) {
    view = await applied(f.standard, standardAction(view, 'undo'));
    assert.deepEqual({ ...view.workspace.input, inputRevision: first.inputRevision }, first);
    assert.deepEqual(await f.standard.execute({ ...standardDart(view, hit), context: first }), { status: 'rejected', reason: 'stale-input' });
    view = await applied(f.standard, standardDart(view, missedTarget));
    consumedOrdinals.push((await f.standard.findSession('same-turn')).attempts[0].ordinal);
  }
  assert.deepEqual(consumedOrdinals, [1,2,3,4]);
  await assert.rejects(f.owner.query(run('UPDATE practice_format SET payload_version=1')), /cannot decrease/);
  view = await applied(f.standard, standardAction(view, 'abandon'));
  await f.file.connections[0].closeAsync();
  const reopened = createStandardPracticeRepository(createDatabaseOwner(async () => f.file.open()));
  assert.equal((await reopened.snapshot()).version, 2);
  assert.deepEqual(await reopened.execute(standardStart(view, 'same-turn')), { status: 'rejected', reason: 'duplicate-session-id' });
});

test('private progress and queued Practice commands own their inputs and output projections', async t => {
  const f = await setup(t);
  let view = await f.standard.snapshot();
  const start = standardStart(view, 'snapshotted', ['a']);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const guarded = createStandardPracticeRepository({ ...f.owner, async transaction(requests) {
    await gate;
    return f.owner.transaction(requests);
  } });
  const starting = guarded.execute(start);
  start.playerIds.push('b');
  release();
  const actual = await starting;
  assert.equal(actual.status, 'committed');
  assert.deepEqual(actual.snapshot.workspace.session.playerIds, ['a']);
  view = actual.snapshot;
  const command = standardDart(view, number(1, 3));
  const pristine = structuredClone(command);
  let resume;
  const waiting = new Promise(resolve => { resume = resolve; });
  const paused = createStandardPracticeRepository({ ...f.owner, async transaction(requests) {
    await waiting;
    return f.owner.transaction(requests);
  } });
  const writing = paused.execute(command);
  command.context.target.segment = 2;
  command.input.landing.segment = 20;
  resume();
  const result = await writing;
  assert.equal(result.status, 'committed');
  assert.equal(result.snapshot.workspace.progress.completedTargets.a, 1);
  result.snapshot.workspace.progress.completedTargets.a = 19;
  assert.equal((await paused.snapshot()).workspace.progress.completedTargets.a, 1);
  assert.equal((await paused.recover(pristine)).status, 'committed');
  assert.deepEqual(await paused.execute(command), { status: 'conflict' });
});

test('missing and malformed cross-namespace receipt evidence is uncertain for Practice', async t => {
  const f = await setup(t, ['a']);
  const cmd = standardStart(await f.standard.snapshot(), 'evidence');
  await applied(f.standard, cmd);
  const db = f.file.open();
  const candidate = { ...cmd, commandId: 'other' };
  await db.runAsync('UPDATE command_receipts SET command_content=? WHERE command_id=?', ['{}', cmd.commandId]);
  assert.equal((await f.standard.recover(cmd)).status, 'uncertain');
  assert.equal((await f.classic.execute({ ...classicStart({ revision: cmd.expectedRevision }, 'old', 20) })).status, 'uncertain');
  await db.runAsync('UPDATE command_receipts SET command_content=? WHERE command_id=?',
    [JSON.stringify([1, 'unsupported-namespace', 'start', cmd.expectedRevision, []]), cmd.commandId]);
  assert.equal((await f.standard.recover(candidate)).status, 'uncertain');
  await db.runAsync('DELETE FROM command_receipts WHERE command_id=?', [cmd.commandId]);
  assert.equal((await f.standard.recover(candidate)).status, 'uncertain');
  await db.runAsync('DELETE FROM game_revision', []);
  assert.equal((await f.standard.recover(cmd)).status, 'uncertain');
  assert.equal((await f.classic.restoreWorkspace().then(() => 'readable', () => 'unreadable')), 'unreadable');
});


test('additional lifecycle and bounded eviction plans roll back at every important write', async t => {
  for (const scenario of ['classic-start','classic-replace','classic-evict','standard-record','standard-payload',
    'standard-replace','standard-abandon','standard-done']) {
    const classic = scenario.startsWith('classic');
    const f = await setup(t, ['a']);
    const make = classic ? createClassicRepository : createStandardPracticeRepository;
    const base = classic ? f.classic : f.standard;
    let command;
    if (classic) {
      let view = await base.restoreWorkspace();
      if (scenario !== 'classic-start') view = await applied(base, classicStart(view, 'existing', 20));
      if (scenario === 'classic-evict') {
        for (let i = 0; i < 500; i++) view = await applied(base, classicDart(view, false));
        command = classicDart(view, false);
      } else command = classicStart(view, 'created', 25);
    } else {
      let view = await applied(base, standardStart(await base.snapshot(), 'existing'));
      if (scenario === 'standard-done') {
        for (let i = 0; i < 20; i++) view = await applied(base, standardDart(view, hit));
        command = standardAction(view, 'done');
      } else if (scenario === 'standard-replace') {
        view = await applied(base, standardAction(view, 'pause'));
        command = standardStart(view, 'replacement', ['a'], view.workspace.token);
      } else if (scenario === 'standard-abandon') command = standardAction(view, 'abandon');
      else command = standardDart(view, scenario === 'standard-payload' ? missedTarget : number(1, 3));
    }
    const db = f.file.connections[0];
    const independent = f.file.open();
    const before = await durable(independent);
    const run = db.runAsync;
    const exec = db.execAsync;
    let planned = 1;
    const repo = make({ ...f.owner, transaction(requests) {
      if (requests[0].kind === 'run') planned = requests.length;
      return f.owner.transaction(requests);
    } });
    for (let stop = 1; stop <= planned + 1; stop++) {
      let steps = 0;
      const fault = new Error(scenario + ' fault ' + stop);
      db.runAsync = async (sql, params) => {
        const result = await run(sql, params);
        if (++steps === stop) throw fault;
        return result;
      };
      db.execAsync = async sql => {
        if (sql === 'COMMIT' && steps === planned && stop === planned + 1) { steps++; throw fault; }
        await exec(sql);
      };
      try {
        assert.deepEqual(await repo.execute(command), { status: 'retryable', revision: command.expectedRevision, cause: fault });
        assert.equal(steps, stop);
        assert.equal(db.native.isTransaction, false);
        assert.deepEqual(await durable(independent), before);
      } finally {
        db.runAsync = run;
        db.execAsync = exec;
      }
    }
    assert.equal((await repo.execute(command)).status, 'committed');
    assert.deepEqual(await independent.getAllAsync('PRAGMA foreign_key_check'), []);
  }
});

test('mixed workspaces and lost Classic win acknowledgement survive interleaved writes in the other repositories', async t => {
  const f = await setup(t, ['a','b']);
  const x01 = createX01Repository(f.owner);
  const xStart = await applied(x01, { kind: 'start-match', expectedRevision: 2, commandId: 'manual-x01',
    matchId: 'm', legId: 'l', now, config: { playerIds: ['a'], startScore: 40, visitCompletionPolicy: 'manual' } });
  const xDart = await applied(x01, { kind: 'record-dart', commandId: 'manual-x01-dart', expectedRevision: xStart.revision,
    context: xStart.active.context, input: number(20, 2), metadata: { visitId: 'unused', nextLegId: 'unused', now } });
  assert.equal(xDart.active.leg.turnStatus, 'CHECKOUT');
  let clock = await applied(f.classic, classicStart(xDart, 'classic', 1));
  let standard = await applied(f.standard, standardStart(clock, 'standard'));
  standard = await applied(f.standard, standardDart(standard, hit));
  clock = await applied(f.classic, classicDart(await f.classic.restoreWorkspace(), false));
  const winning = classicDart(clock, true, 'winning-exact');
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  let committed;
  const observed = new Promise(resolve => { committed = resolve; });
  const faulty = createClassicRepository({ ...f.owner, async transaction(requests) {
    const result = await f.owner.transaction(requests);
    if (requests[0].kind === 'run') {
      committed();
      await wait;
      throw new Error('Real Classic COMMIT acknowledgement lost');
    }
    return result;
  } });
  const pending = faulty.execute(winning);
  await Promise.race([observed, pending.then(value => { throw new Error(JSON.stringify(value)); })]);
  try {
    const independent = f.file.open();
    assert.equal((await independent.getFirstAsync('SELECT id FROM classic_sessions')).id, 'winning-exact');
    assert.deepEqual((await x01.snapshot()).active.context, xDart.active.context);
    const confirmation = await applied(x01, { kind: 'confirm-visit', commandId: 'manual-x01-confirm',
      expectedRevision: (await x01.snapshot()).revision, context: xDart.active.context,
      metadata: { visitId: 'checkout', nextLegId: 'unused', now } });
    assert.equal(confirmation.active, null);
    standard = await applied(f.standard, standardDart(await f.standard.snapshot(), number(2, 2)));
    standard = await applied(f.standard, standardAction(standard, 'undo'));
    standard = await applied(f.standard, standardStart(standard, 'replacement', ['b'], standard.workspace.token));
    standard = await applied(f.standard, standardAction(standard, 'abandon'));
    const hidden = await f.players.execute({ kind: 'set-hidden', commandId: 'hide-winner', expectedRevision: standard.revision,
      playerId: 'a', hidden: true });
    assert.equal(hidden.status, 'committed');
    assert.deepEqual((await x01.findMatch('m')).playerIds, ['a']);
    assert.deepEqual((await f.standard.listHistory()).map(item => item.status), ['abandoned','abandoned']);
    assert.equal((await f.classic.listSessions())[0].winnerPlayerId, 'a');
    const revisions = await independent.getAllAsync('SELECT committed_revision FROM command_receipts ORDER BY committed_revision');
    assert.deepEqual(revisions.map(row => row.committed_revision), Array.from({ length: hidden.committedRevision }, (_, n) => n + 1));
    assert.deepEqual(await independent.getAllAsync('PRAGMA foreign_key_check'), []);
  } finally { release(); }
  const recovered = await pending;
  assert.equal(recovered.committedRevision, winning.expectedRevision + 1);
  assert.equal(recovered.snapshot.revision, (await f.players.snapshot()).revision);
  assert.equal(recovered.snapshot.workspace.completedSessionId, 'winning-exact');
});
