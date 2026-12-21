
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/sqlite.cjs');
const { createDatabaseOwner } = require('../build/engine-tests/src/database/databaseOwner.js');
const { migrations } = require('../build/engine-tests/src/database/migrations.js');
const { createPlayerRepository } = require('./helpers/isolatedRepositories.cjs');
const { createX01Repository } = require('./helpers/isolatedRepositories.cjs');
const { aggregatePlayerStats, getPlayerLegStats } = require('../build/engine-tests/src/utils/stats.js');

const date = '2025-06-04T08:25:18.131+01:00';
const number = (segment, multiplier = 1) => ({ kind: 'dart', source: 'keypad', landing: { kind: 'number', segment, multiplier } });
const bull = { kind: 'dart', source: 'dartboard', landing: { kind: 'bull', multiplier: 2 }, intendedTarget: { kind: 'bull', multiplier: 2 } };
const miss = { kind: 'dart', source: 'dartboard', landing: { kind: 'miss' } };
const player = (id, revision) => ({ kind: 'create', commandId: 'player-' + id, expectedRevision: revision,
  player: { id, name: id, createdAt: date, isHidden: id === 'b' } });

async function setup(t, ids = ['a', 'b']) {
  const file = fixture(t);
  const owner = createDatabaseOwner(async () => file.open());
  const players = createPlayerRepository(owner);
  for (const [index, id] of ids.entries()) assert.equal((await players.execute(player(id, index))).status, 'committed');
  const repository = createX01Repository(owner);
  let sequence = 0;
  const identity = revision => ({ commandId: 'x01-' + ++sequence, expectedRevision: revision });
  async function start(config = {}, ids = {}) {
    const { revision } = await repository.snapshot();
    return { kind: 'start-match', ...identity(revision), matchId: 'm', legId: 'leg', now: date,
      config: { playerIds: ['a', 'b'], startScore: 40, ...config }, ...ids };
  }
  async function command(kind, fields = {}) {
    const { revision, active } = await repository.snapshot();
    const id = identity(revision);
    return { kind, ...id, context: active?.context,
      ...(['record-dart', 'end-visit', 'confirm-visit'].includes(kind)
        ? { metadata: { visitId: 'visit-' + sequence, nextLegId: 'next-' + sequence, now: date } } : {}),
      ...fields };
  }
  async function execute(input) {
    const result = await repository.execute(input);
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result;
  }
  return { file, owner, players, repository, start, command, execute };
}

const run = (sql, params = []) => ({ kind: 'run', sql, params });
const trackedTables = ['game_revision', 'command_receipts', 'x01_matches', 'x01_match_players', 'x01_legs',
  'x01_visits', 'x01_visit_darts', 'x01_workspace', 'x01_workspace_scores', 'x01_workspace_darts'];
async function durable(db) {
  const result = {};
  for (const table of trackedTables) result[table] = await db.getAllAsync('SELECT * FROM ' + table + ' ORDER BY rowid');
  return result;
}

test('undo-visit cannot overwrite an unrelated editable draft', async t => {
  const f = await setup(t);
  await f.execute(await f.start({ visitCompletionPolicy: 'automatic' }));
  await f.execute(await f.command('record-dart', { input: number(20, 3) }));
  await f.execute(await f.command('record-dart', { input: number(5) }));
  const before = await f.repository.restoreActive();
  assert.equal(before.active.leg.currentPlayerId, 'b');
  assert.equal(before.active.draft.length, 1);
  assert.deepEqual(await f.repository.execute(await f.command('undo-visit')),
    { status: 'rejected', reason: 'visit-not-editable' });
  assert.deepEqual(await f.repository.restoreActive(), before);
});

test('migration 003 preserves schema-1 and schema-2 records, membership, and existing receipts', async t => {
  for (const version of [1, 2]) {
    const file = fixture(t);
    const original = createDatabaseOwner(async () => file.open(), migrations.slice(0, version));
    if (version === 2) {
      assert.equal((await createPlayerRepository(original, version).execute(player('a', 0))).status, 'committed');
    } else {
      await original.query(run("INSERT INTO players(id,name,created_at) VALUES ('a','a','legacy')"));
    }
    await original.transaction([
      run("INSERT INTO x01_matches (id,start_score,best_of_sets,status,created_at) VALUES ('historical',501,3,'ABANDONED','legacy')"),
      run("INSERT INTO x01_match_players VALUES ('historical','a',0)"),
    ]);
    await file.connections[0].closeAsync();
    const owner = createDatabaseOwner(async () => file.open(), migrations.slice(0, 3));
    const repository = createX01Repository(owner);
    const match = await repository.findMatch('historical');
    assert.equal(match.createdAt, 'legacy');
    assert.equal(match.bestOfSets, 3);
    assert.equal(match.visitCompletionPolicy, undefined);
    assert.deepEqual(match.playerIds, ['a']);
    const independent = file.open();
    assert.equal((await independent.getFirstAsync('PRAGMA user_version')).user_version, 3);
    assert.deepEqual(await independent.getAllAsync('PRAGMA foreign_key_check'), []);
    assert.equal((await independent.getFirstAsync('SELECT revision FROM game_revision')).revision, version - 1);
    if (version === 2) assert.equal((await createPlayerRepository(owner, 3).recover(player('a', 0))).status, 'committed');
  }
});

test('fresh X01 schema enforces parent-scoped identities, participant FKs and slot positions', async t => {
  const f = await setup(t, ['a', 'b', 'c']);
  await f.execute(await f.start());
  const invalid = [
    "INSERT INTO x01_legs VALUES ('m','wrong',2,'c','a')",
    "UPDATE x01_legs SET winner_player_id='c' WHERE match_id='m'",
    "UPDATE x01_workspace SET player_id='c'",
    "INSERT INTO x01_workspace_scores VALUES (1,'m','c',40)",
    "INSERT INTO x01_visits VALUES ('m','leg','v',1,'c',20,40,20,0,0,1,'now')",
    "INSERT INTO x01_visit_darts VALUES ('m','other','v',1,0,0,1,NULL,NULL)",
    "INSERT INTO x01_workspace_darts VALUES (1,4,1,1,1,NULL,NULL)",
    "INSERT INTO x01_workspace_darts VALUES (1,1,2,1,1,NULL,NULL)",
  ];
  for (const sql of invalid) await assert.rejects(f.owner.query(run(sql)), /FOREIGN KEY|CHECK/);
  const id = { visitId: 'shared', nextLegId: 'unused', now: date };
  await f.execute(await f.command('record-dart', { input: number(20, 2), metadata: id }));
  await f.execute(await f.start({}, { matchId: 'next-match' }));
  await f.execute(await f.command('record-dart', { input: number(20, 2), metadata: id }));
  assert.equal((await f.repository.findLeg('m', 'leg')).visits[0].id, 'shared');
  assert.equal((await f.repository.findLeg('next-match', 'leg')).visits[0].id, 'shared');
  assert.deepEqual((await f.repository.listMatches()).map(match => match.id), ['m', 'next-match']);
});

test('automatic visits preserve slot order, exact evidence, early end and bust credit', async t => {
  const f = await setup(t);
  await f.execute(await f.start());
  await f.execute(await f.command('record-dart', { input: { ...number(5), intendedTarget: { kind: 'any-ring', segment: 5 } } }));
  const middle = await f.repository.restoreActive();
  assert.equal(middle.active.leg.turnDarts.length, 1);
  assert.equal(middle.active.leg.visits.length, 0);
  assert.equal((await f.repository.findMatch('m')).legs.length, 0);
  await f.execute(await f.command('end-visit'));
  const first = (await f.repository.readVisits('m', 'leg'))[0];
  assert.deepEqual(first.visit.scores, [5]);
  assert.equal(first.dartsUsed, 1);
  assert.deepEqual(first.darts[0].intendedTarget, { kind: 'any-ring', segment: 5 });
  assert.equal(first.darts[0].position, 1);
  await f.execute(await f.command('record-dart', { input: miss }));
  await f.execute(await f.command('record-dart', { input: number(20, 3) }));
  const bust = (await f.repository.readVisits('m', 'leg'))[1];
  assert.deepEqual(bust.visit.scores, [0, 60]);
  assert.deepEqual(bust.darts.map(dart => [dart.position, dart.segment, dart.source]), [[1, 0, 'dartboard'], [2, 20, 'keypad']]);
  assert.equal(bust.visit.totalScore, 0);
  assert.equal(bust.visit.remainingAfter, 40);
  assert.equal(bust.visit.isBust, true);
  assert.equal((await f.repository.snapshot()).active.leg.currentPlayerId, 'a');
});

test('manual checkout, bust and third dart stay editable and restore across database reopen', async t => {
  const f = await setup(t);
  await f.execute(await f.start({ startScore: 50, visitCompletionPolicy: 'manual' }));
  const winningDart = await f.command('record-dart', { input: bull });
  const applied = await f.execute(winningDart);
  assert.equal(applied.snapshot.active.leg.turnStatus, 'CHECKOUT');
  assert.deepEqual(await f.repository.readVisits('m', 'leg'), []);
  assert.deepEqual(await f.repository.execute(await f.command('end-visit')), { status: 'rejected', reason: 'wrong-completion-policy' });
  await f.file.connections[0].closeAsync();
  const reopen = createX01Repository(createDatabaseOwner(async () => f.file.open()));
  assert.deepEqual(await reopen.recover(winningDart), applied);
  const restored = await reopen.restoreActive();
  assert.deepEqual(restored.active.draft[0].intendedTarget, bull.intendedTarget);
  assert.equal(restored.active.draft[0].score, 50);
  const undo = await reopen.execute({ kind: 'undo-dart', commandId: 'restore-undo', expectedRevision: restored.revision,
    context: restored.active.context });
  assert.equal(undo.snapshot.active.leg.scoresByPlayer.a, 50);
  const submit = async (kind, name, input) => {
    const current = await reopen.snapshot();
    const command = { kind, commandId: name, expectedRevision: current.revision, context: current.active.context,
      metadata: { visitId: name, nextLegId: 'new-' + name, now: date }, ...(input ? { input } : {}) };
    const result = await reopen.execute(command);
    assert.equal(result.status, 'committed');
    return result;
  };
  const busted = await submit('record-dart', 'too-high', number(20, 3));
  assert.equal(busted.snapshot.active.leg.turnStatus, 'BUST');
  await submit('confirm-visit', 'confirm-bust');
  for (let count = 1; count <= 3; count++) await submit('record-dart', 'miss-' + count, miss);
  assert.equal((await reopen.readVisits('m', 'leg')).length, 1);
  await submit('confirm-visit', 'confirm-misses');
  await submit('record-dart', 'precise-bull', bull);
  const confirmed = await submit('confirm-visit', 'confirm-checkout');
  assert.equal(confirmed.snapshot.active, null);
  const match = await reopen.findMatch('m');
  assert.equal(match.status, 'COMPLETED');
  assert.equal(match.legs[0].winnerPlayerId, 'a');
  assert.deepEqual(match.legs[0].visits.map(visit => visit.scores), [[60], [0, 0, 0], [50]]);
});

test('Undo reopens a detailed committed visit, clears a whole visit and rotates between legs', async t => {
  const f = await setup(t);
  await f.execute(await f.start({ bestOfLegs: 3 }));
  await f.execute(await f.command('record-dart', { input: number(5) }));
  await f.execute(await f.command('end-visit'));
  const reopened = await f.execute(await f.command('undo-dart'));
  assert.deepEqual(reopened.snapshot.active.leg.turnDarts.map(dart => dart.score), [5]);
  assert.deepEqual(await f.repository.readVisits('m', 'leg'), []);
  assert.equal(reopened.snapshot.active.leg.currentPlayerId, 'a');
  const cleared = await f.execute(await f.command('clear-visit'));
  assert.equal(cleared.snapshot.active.leg.scoresByPlayer.a, 40);
  assert.equal(cleared.snapshot.active.draft.length, 0);
  await f.execute(await f.command('record-dart', { input: number(4) }));
  await f.execute(await f.command('end-visit'));
  await f.execute(await f.command('reopen-visit'));
  await f.execute(await f.command('undo-dart'));
  assert.equal((await f.repository.snapshot()).active.leg.turnDarts.length, 0);
  await f.execute(await f.command('record-dart', { input: number(20, 2) }));
  const next = await f.repository.restoreActive();
  assert.equal(next.active.leg.currentPlayerId, 'b');
  assert.equal(next.active.match.legs[0].winnerPlayerId, 'a');
  assert.equal(next.active.match.legs[0].sequence, 1);
  assert.deepEqual(next.active.leg.playerOrder, ['b', 'a']);
  assert.deepEqual(await f.repository.execute(await f.command('undo-dart')), { status: 'rejected', reason: 'visit-not-editable' });
  await f.execute(await f.command('record-dart', { input: number(20, 2) }));
  const last = await f.repository.restoreActive();
  assert.deepEqual(last.active.leg.playerOrder, ['a', 'b']);
  await f.execute(await f.command('record-dart', { input: number(20, 2) }));
  assert.deepEqual((await f.repository.findMatch('m')).legs.map(leg => [leg.sequence, leg.startingPlayerId, leg.winnerPlayerId]),
    [[1, 'a', 'a'], [2, 'b', 'b'], [3, 'a', 'a']]);
  assert.equal((await f.repository.snapshot()).active, null);
});

test('abandonment and replacement preserve completed legs and discard unfinished work; explicit deletion cascades', async t => {
  const f = await setup(t);
  await f.execute(await f.start({ bestOfLegs: 3 }));
  await f.execute(await f.command('record-dart', { input: number(20, 2) }));
  const secondLeg = (await f.repository.snapshot()).active.context.legId;
  await f.execute(await f.command('record-dart', { input: number(5) }));
  await f.execute(await f.command('end-visit'));
  await f.execute(await f.command('record-dart', { input: number(4) }));
  await f.execute(await f.start({}, { matchId: 'replacement' }));
  const original = await f.repository.findMatch('m');
  assert.equal(original.status, 'ABANDONED');
  assert.equal(original.abandonedAt, date);
  assert.equal(original.legs.length, 1);
  assert.equal(await f.repository.findLeg('m', secondLeg), null);
  assert.deepEqual(await f.repository.readVisits('m', secondLeg), []);
  const active = await f.repository.snapshot();
  const deleteOld = { kind: 'delete-match', commandId: 'delete-old', expectedRevision: active.revision, matchId: 'm' };
  await f.execute(deleteOld);
  assert.deepEqual((await f.repository.snapshot()).active.context, active.active.context);
  assert.equal((await f.repository.execute(deleteOld)).status, 'committed');
  assert.equal(await f.repository.findMatch('m'), null);
  assert.equal(await f.repository.findLeg('m', 'leg'), null);
  await f.execute(await f.command('abandon-match', { now: date }));
  assert.equal((await f.repository.findMatch('replacement')).status, 'ABANDONED');
  assert.equal((await f.repository.snapshot()).active, null);
  await f.execute(await f.start({}, { matchId: 'delete-active' }));
  const current = await f.repository.snapshot();
  await f.execute({ kind: 'delete-match', commandId: 'delete-current', expectedRevision: current.revision, matchId: 'delete-active' });
  assert.equal((await f.repository.snapshot()).active, null);
  assert.equal(await f.repository.findMatch('delete-active'), null);
  const independent = f.file.open();
  assert.deepEqual(await independent.getAllAsync('PRAGMA foreign_key_check'), []);
  assert.equal((await f.players.findPlayer('b')).isHidden, true);
});

test('global revisions and editable input identity independently reject stale input', async t => {
  const f = await setup(t);
  await f.execute(await f.start());
  const delayed = await f.command('record-dart', { input: number(5) });
  const { expectedRevision } = delayed;
  assert.equal((await f.players.execute({ kind: 'set-hidden', commandId: 'hide-a', expectedRevision, playerId: 'a', hidden: true })).status, 'committed');
  assert.deepEqual(await f.repository.execute(delayed), { status: 'stale', revision: expectedRevision + 1 });
  const refreshed = await f.command('record-dart', { input: number(5), context: delayed.context });
  await f.execute(refreshed);
  await f.execute(await f.command('undo-dart'));
  const current = await f.repository.snapshot();
  assert.equal(current.active.leg.turnDarts.length, 0);
  assert.equal(current.active.leg.scoresByPlayer.a, 40);
  assert.notEqual(current.active.context.inputRevision, delayed.context.inputRevision);
  assert.deepEqual(await f.repository.execute(await f.command('record-dart', { input: number(8), context: delayed.context })),
    { status: 'rejected', reason: 'stale-input' });
  assert.deepEqual(await f.repository.snapshot(), current);
});

test('player and X01 commands share concurrency protection and the global receipt namespace', async t => {
  const f = await setup(t);
  const command = await f.start();
  const competing = player('c', command.expectedRevision);
  const results = await Promise.all([f.repository.execute(command), f.players.execute(competing)]);
  assert.deepEqual(results.map(result => result.status).sort(), ['committed', 'stale']);
  if (results[0].status === 'stale') await f.execute(await f.start());
  const dart = await f.command('record-dart', { input: number(5) });
  const [first, second] = await Promise.all([f.repository.execute(dart), f.repository.execute(dart)]);
  assert.deepEqual(first, second);
  assert.equal(first.snapshot.active.draft.length, 1);
  assert.deepEqual(await f.repository.execute({ ...dart, input: number(6) }), { status: 'conflict' });
  assert.deepEqual(await f.players.execute({ ...player('d', first.snapshot.revision), commandId: dart.commandId }), { status: 'conflict' });
  const conflicting = await f.command('record-dart', { input: number(8), commandId: 'player-a' });
  assert.deepEqual(await f.repository.execute(conflicting), { status: 'conflict' });
});

test('score-only, partial and contradictory evidence stays distinct and cannot be reopened unsafely', async t => {
  const f = await setup(t);
  await f.execute(await f.start());
  await f.owner.transaction([
    run("INSERT INTO x01_visits VALUES ('m','leg','legacy',1,'a',20,40,20,0,0,1,'time')"),
    run("INSERT INTO x01_visit_darts VALUES ('m','leg','legacy',1,20,NULL,NULL,NULL,NULL)"),
    run("UPDATE x01_workspace SET player_id='b'"),
    run("UPDATE x01_workspace_scores SET remaining=20 WHERE player_id='a'"),
  ]);
  const [legacy] = await f.repository.readVisits('m', 'leg');
  assert.deepEqual(legacy.visit.scores, [20]);
  assert.equal(legacy.visit.segments, undefined);
  for (const kind of ['reopen-visit', 'undo-dart', 'clear-visit']) {
    assert.deepEqual(await f.repository.execute(await f.command(kind)), { status: 'rejected', reason: 'unsupported-correction' });
  }
  await f.owner.transaction([
    run("INSERT INTO x01_visits VALUES ('m','leg','partial',2,'b',5,40,35,0,0,3,'time')"),
    run("INSERT INTO x01_visit_darts VALUES ('m','leg','partial',1,0,0,1,NULL,NULL)"),
    run("INSERT INTO x01_visit_darts VALUES ('m','leg','partial',3,5,5,3,NULL,NULL)"),
    run("INSERT INTO x01_visits VALUES ('m','leg','unmeasured',3,'b',5,35,30,0,0,NULL,'time')"),
    run("INSERT INTO x01_visit_darts VALUES ('m','leg','unmeasured',1,5,5,1,NULL,NULL)"),
  ]);
  const [, partial, unmeasured] = await f.repository.readVisits('m', 'leg');
  assert.equal(unmeasured.dartsUsed, null);
  assert.equal(unmeasured.darts.length, 1);
  assert.equal(unmeasured.visit.scores.length, 3);
  assert.equal(1 in unmeasured.visit.scores, false);
  assert.equal(partial.visit.scores.length, 3);
  assert.equal(1 in partial.visit.scores, false);
  assert.deepEqual(partial.darts.map(dart => [dart.position, dart.score, dart.segment, dart.multiplier]), [[1, 0, 0, 1], [3, 5, 5, 3]]);
  assert.deepEqual(await f.repository.readDarts('m', 'leg', 'partial'), partial.darts);
  const leg = await f.repository.findLeg('m', 'leg');
  assert.equal(getPlayerLegStats(leg, 'a').average.value, 60);
  assert.equal(getPlayerLegStats(leg, 'b').average.value, null);
  assert.equal(getPlayerLegStats(leg, 'b').recordedDarts.coverage.quality, 'unavailable');
  await f.owner.transaction([
    run("INSERT INTO x01_visits VALUES ('m','leg','observed',4,'b',10,30,20,0,0,1,'time')"),
    run("INSERT INTO x01_visit_darts VALUES ('m','leg','observed',1,10,5,2,NULL,NULL)"),
    run('DELETE FROM x01_workspace'),
    run("UPDATE x01_legs SET winner_player_id='a' WHERE match_id='m' AND id='leg'"),
    run("UPDATE x01_matches SET status='COMPLETED', finished_at='time' WHERE id='m'"),
  ]);
  const history = [await f.repository.findMatch('m')];
  const roster = await f.players.listPlayers();
  const detailed = aggregatePlayerStats(history, roster, 'b');
  assert.deepEqual(detailed.average, { value: 30, darts: 1, coverage: { quality: 'partial', usable: 1, excluded: 2 } });
  assert.deepEqual(detailed.doubles.bySegment, [{ segment: 5, count: 1 }]);
  assert.equal(detailed.doubles.coverage.quality, 'partial');
  const scoreOnly = aggregatePlayerStats(history, roster, 'a');
  assert.equal(scoreOnly.average.coverage.quality, 'complete');
  assert.equal(scoreOnly.doubles.coverage.quality, 'unavailable');
  assert.equal(scoreOnly.doubles.innerBull, null);
});

test('losing acknowledgement after a real COMMIT returns the latest coherent active state', async t => {
  const f = await setup(t);
  await f.execute(await f.start());
  const command = await f.command('record-dart', { input: number(5) });
  const db = f.file.connections[0];
  const exec = db.execAsync;
  db.execAsync = async sql => {
    await exec(sql);
    if (sql === 'COMMIT' && db.native.prepare('SELECT revision FROM game_revision').get().revision > command.expectedRevision) {
      throw new Error('Lost acknowledgement after COMMIT');
    }
  };
  const applied = await f.execute(command);
  assert.equal(db.closed, true);
  const independent = f.file.open();
  assert.equal((await independent.getFirstAsync('SELECT count(*) AS count FROM x01_workspace_darts')).count, 1);
  const newer = await f.execute(await f.command('record-dart', { input: number(6) }));
  const reopened = createX01Repository(createDatabaseOwner(async () => f.file.open()));
  const recovered = await reopened.recover(command);
  assert.equal(recovered.committedRevision, applied.committedRevision);
  assert.deepEqual(recovered.snapshot, newer.snapshot);
  assert.deepEqual(await reopened.execute(command), recovered);
});

test('winning visit rolls back at each write or at COMMIT before retry', async t => {
  for (const [bestOfLegs, totalWrites] of [[1, 7], [3, 9]]) {
    for (let stop = 1; stop <= totalWrites + 1; stop++) {
      const f = await setup(t);
      await f.execute(await f.start({ bestOfLegs, visitCompletionPolicy: 'manual' }));
      await f.execute(await f.command('record-dart', { input: number(20, 2) }));
      const cmd = await f.command('confirm-visit');
      const db = f.file.connections[0];
      const independent = f.file.open();
      const before = await durable(independent);
      const runAsync = db.runAsync;
      const execAsync = db.execAsync;
      let statements = 0;
      const failure = new Error('Fault at winning write ' + stop);
      db.runAsync = async (sql, params) => {
        const result = await runAsync(sql, params);
        if (++statements === stop) throw failure;
        return result;
      };
      db.execAsync = async sql => {
        if (sql === 'COMMIT' && statements === totalWrites && stop === totalWrites + 1) {
          statements++;
          throw failure;
        }
        await execAsync(sql);
      };
      assert.deepEqual(await f.repository.execute(cmd), { status: 'retryable', revision: cmd.expectedRevision, cause: failure });
      assert.equal(statements, stop);
      assert.deepEqual(await durable(independent), before);
      db.runAsync = runAsync;
      db.execAsync = execAsync;
      await f.execute(cmd);
      assert.equal((await f.repository.findMatch('m')).legs.length, 1);
      assert.equal((await independent.getFirstAsync('SELECT count(*) AS count FROM x01_visits')).count, 1);
    }
  }
});

test('an affected-row failure rolls back the receipt and a missing receipt slot remains uncertain', async t => {
  const f = await setup(t);
  await f.execute(await f.start());
  const command = await f.command('record-dart', { input: number(5) });
  const db = f.file.connections[0];
  const exec = db.runAsync;
  db.runAsync = async (sql, params) => {
    if (sql.startsWith('INSERT INTO x01_workspace_darts')) return { changes: 0, lastInsertRowId: 0 };
    return exec(sql, params);
  };
  const failed = await f.repository.execute(command);
  assert.equal(failed.status, 'retryable');
  assert.equal(failed.cause.name, 'AffectedRowCountError');
  assert.equal((await f.repository.snapshot()).revision, command.expectedRevision);
  db.runAsync = exec;
  const result = await f.execute(command);
  const independent = f.file.open();
  await independent.runAsync('DELETE FROM command_receipts WHERE committed_revision = ?', [result.committedRevision]);
  assert.equal((await f.repository.recover(command)).status, 'uncertain');
  assert.equal((await f.repository.execute(command)).status, 'uncertain');
});

test('a sealed match stays uncertain until recovery can read its winning receipt after reopen', async t => {
  const f = await setup(t);
  await f.execute(await f.start({ visitCompletionPolicy: 'manual' }));
  await f.execute(await f.command('record-dart', { input: number(20, 2) }));
  const winning = await f.command('confirm-visit');
  const readFailure = new Error('Read path unavailable after durable completion');
  let commitReached = false;
  const faulty = createX01Repository({
    ...f.owner,
    async transaction(requests) {
      if (commitReached) throw readFailure;
      const result = await f.owner.transaction(requests);
      if (requests[0].kind === 'run') {
        commitReached = true;
        throw new Error('Did not receive the completion acknowledgement');
      }
      return result;
    },
  });
  assert.deepEqual(await faulty.execute(winning), { status: 'uncertain', cause: readFailure });
  assert.deepEqual(await faulty.recover(winning), { status: 'uncertain', cause: readFailure });
  const independent = f.file.open();
  assert.equal((await independent.getFirstAsync('SELECT status FROM x01_matches WHERE id=?', ['m'])).status, 'COMPLETED');
  assert.equal((await independent.getFirstAsync('SELECT count(*) AS count FROM x01_workspace')).count, 0);
  await f.file.connections[0].closeAsync();
  const reopened = createX01Repository(createDatabaseOwner(async () => f.file.open()));
  const newer = await reopened.execute({ kind: 'start-match', commandId: 'after-uncertain-win',
    expectedRevision: winning.expectedRevision + 1, matchId: 'next', legId: 'first', now: date,
    config: { playerIds: ['a'], startScore: 40 } });
  const recovered = await reopened.recover(winning);
  assert.equal(recovered.committedRevision, winning.expectedRevision + 1);
  assert.deepEqual(recovered.snapshot, newer.snapshot);
  assert.deepEqual(await reopened.execute(winning), recovered);
  assert.equal((await independent.getFirstAsync("SELECT count(*) AS count FROM x01_visits WHERE match_id='m'")).count, 1);
});

test('new commands reject invalid participants, policy and dart data before a revision or receipt is written', async t => {
  const f = await setup(t);
  await assert.rejects(f.repository.execute(await f.start({ playerIds: ['a', 'a'] })), TypeError);
  await assert.rejects(f.repository.execute(await f.start({ visitCompletionPolicy: 'other' })), TypeError);
  const before = await f.repository.snapshot();
  assert.deepEqual(await f.repository.execute(await f.start({ playerIds: ['a', 'missing'] })),
    { status: 'rejected', reason: 'player-not-found' });
  assert.deepEqual(await f.repository.snapshot(), before);
  await f.execute(await f.start());
  const current = await f.repository.snapshot();
  const invalid = await f.repository.execute(await f.command('record-dart', {
    input: { kind: 'dart', source: 'keypad', landing: { kind: 'bull', multiplier: 3 } },
  }));
  assert.equal(invalid.status, 'rejected');
  assert.equal(invalid.error.code, 'INVALID_MULTIPLIER');
  assert.deepEqual(await f.repository.snapshot(), current);
});


test('version 003 rolls back an upgrade from either old version and reopens without losing prior records', async t => {
  for (const version of [1, 2]) {
    const file = fixture(t);
    const old = createDatabaseOwner(async () => file.open(), migrations.slice(0, version));
    const oldCommand = player('a', 0);
    if (version === 2) assert.equal((await createPlayerRepository(old, version).execute(oldCommand)).status, 'committed');
    else await old.query(run("INSERT INTO players(id,name,created_at) VALUES ('a','Alice','before')"));
    await old.transaction([
      run("INSERT INTO x01_matches (id,start_score,status,created_at) VALUES ('m',501,'ABANDONED','before')"),
      run("INSERT INTO x01_match_players VALUES ('m','a',0)"),
    ]);
    const before = await file.connections[0].getAllAsync('SELECT * FROM x01_matches');
    await file.connections[0].closeAsync();
    let fail = true;
    const owner = createDatabaseOwner(async () => {
      const db = file.open();
      if (!fail) return db;
      const exec = db.execAsync;
      db.execAsync = async sql => {
        await exec(sql);
        if (sql === migrations[2].sql) { fail = false; throw new Error('After migration 003 SQL'); }
      };
      return db;
    }, migrations.slice(0, 3));
    await assert.rejects(owner.initialize(), /After migration 003 SQL/);
    assert.equal(file.connections[1].closed, true);
    const independent = file.open();
    assert.equal((await independent.getFirstAsync('PRAGMA user_version')).user_version, version);
    assert.deepEqual(await independent.getAllAsync('SELECT * FROM x01_matches'), before);
    assert.equal(await independent.getFirstAsync("SELECT name FROM sqlite_master WHERE name='x01_legs'"), null);
    if (version === 1) assert.equal(await independent.getFirstAsync("SELECT name FROM sqlite_master WHERE name='command_receipts'"), null);
    await owner.initialize();
    assert.equal((await independent.getFirstAsync('PRAGMA user_version')).user_version, 3);
    assert.deepEqual((await createX01Repository(owner).findMatch('m')).playerIds, ['a']);
    if (version === 2) {
      const stored = await independent.getFirstAsync('SELECT command_content FROM command_receipts WHERE command_id=?', [oldCommand.commandId]);
      assert.equal(stored.command_content, JSON.stringify([1, 'player', 'create', 0, ['a','a',null,null,0,date]]));
      assert.equal((await createPlayerRepository(owner, 3).recover(oldCommand)).status, 'committed');
    }
  }
});

test('historical empty IDs remain readable but cannot start a new unfinishable workspace', async t => {
  const f = await setup(t);
  await f.owner.transaction([
    run("INSERT INTO players (id,name,created_at) VALUES ('','Old ID','legacy')"),
    run("INSERT INTO x01_matches (id,start_score,status,created_at) VALUES ('legacy',1,'ABANDONED','legacy')"),
    run("INSERT INTO x01_match_players VALUES ('legacy','',0)"),
  ]);
  const independent = f.file.open();
  const before = await durable(independent);
  await assert.rejects(f.repository.execute(await f.start({ playerIds: [''] })), /nonempty participant/);
  await assert.rejects(f.repository.execute(await f.start({ startScore: 1 })), /at least 2/);
  assert.deepEqual(await durable(independent), before);
  assert.deepEqual((await f.repository.findMatch('legacy')).playerIds, ['']);
  assert.equal((await f.players.findPlayer('')).name, 'Old ID');
  assert.equal((await f.repository.findMatch('legacy')).startScore, 1);
});

test('unsupported correction does not alter a contradictory score chain or malformed evidence', async t => {
  const f = await setup(t);
  await f.execute(await f.start());
  for (const input of [number(10), miss, number(5)]) {
    await f.execute(await f.command('record-dart', { input }));
    await f.execute(await f.command('end-visit'));
  }
  const independent = f.file.open();
  const rejectWithoutWrites = async () => {
    const before = await durable(independent);
    for (const kind of ['undo-dart', 'reopen-visit', 'clear-visit']) {
      assert.deepEqual(await f.repository.execute(await f.command(kind)), { status: 'rejected', reason: 'unsupported-correction' });
    }
    assert.deepEqual(await durable(independent), before);
  };
  await f.owner.transaction([
    run('UPDATE x01_visits SET remaining_before=31, remaining_after=26 WHERE sequence=3'),
    run("UPDATE x01_workspace_scores SET remaining=26 WHERE player_id='a'"),
  ]);
  await rejectWithoutWrites();
  await f.owner.transaction([
    run('UPDATE x01_visits SET remaining_before=30, remaining_after=25 WHERE sequence=3'),
    run("UPDATE x01_workspace_scores SET remaining=25 WHERE player_id='a'"),
    run("UPDATE x01_visit_darts SET intention='unreadable historical evidence' WHERE visit_id=(SELECT id FROM x01_visits WHERE sequence=3)"),
  ]);
  const last = (await f.repository.readVisits('m', 'leg')).at(-1);
  assert.equal(last.darts[0].unparsedIntention, 'unreadable historical evidence');
  assert.equal(last.darts[0].intendedTarget, undefined);
  await rejectWithoutWrites();
  await f.execute(await f.command('record-dart', { input: number(4) }));
  await f.execute(await f.command('undo-dart'));
  assert.equal((await f.repository.snapshot()).active.draft.length, 0);
  assert.deepEqual((await f.repository.readVisits('m', 'leg')).at(-1), last);
});

test('input revisions expire across all editable transitions and recreated workspaces', async t => {
  const f = await setup(t);
  await f.execute(await f.start({ bestOfLegs: 3 }));
  const expired = [];
  async function step(kind, fields = {}) {
    const command = await f.command(kind, fields);
    expired.push(command.context);
    const result = await f.execute(command);
    await rejectOld(result.snapshot);
  }
  async function rejectOld(snapshot, repo = f.repository) {
    for (const [index, context] of expired.entries()) {
      const result = await repo.execute({ kind: 'record-dart', commandId: 'stale-' + index,
        context, input: miss, expectedRevision: snapshot.revision,
        metadata: { visitId: 'stale-visit', nextLegId: 'stale-leg', now: date } });
      assert.deepEqual(result, { status: 'rejected', reason: 'stale-input' });
    }
    assert.deepEqual(await repo.snapshot(), snapshot);
  }
  await step('record-dart', { input: number(5) });
  await step('undo-dart');
  await step('record-dart', { input: number(5) });
  await step('clear-visit');
  await step('record-dart', { input: number(5) });
  await step('end-visit');
  await step('reopen-visit');
  await step('clear-visit');
  await step('record-dart', { input: number(20, 2) });
  expired.push((await f.repository.snapshot()).active.context);
  await f.execute(await f.start({}, { matchId: 'replacement' }));
  await rejectOld(await f.repository.snapshot());
  await step('abandon-match', { now: date });
  await f.execute(await f.start({}, { matchId: 'recreated' }));
  const priorDelete = await f.repository.snapshot();
  expired.push(priorDelete.active.context);
  await f.execute({ kind: 'delete-match', commandId: 'delete-for-context', expectedRevision: priorDelete.revision, matchId: 'recreated' });
  await rejectOld(await f.repository.snapshot());
  const recreated = await f.execute(await f.start({}, { matchId: 'recreated' }));
  assert.equal(recreated.snapshot.active.context.legId, priorDelete.active.context.legId);
  assert.notEqual(recreated.snapshot.active.context.inputRevision, priorDelete.active.context.inputRevision);
  await f.file.connections[0].closeAsync();
  const reopened = createX01Repository(createDatabaseOwner(async () => f.file.open()));
  await rejectOld(recreated.snapshot, reopened);
  const live = await reopened.execute({ kind: 'record-dart', commandId: 'live-after-reopen', context: recreated.snapshot.active.context,
    input: miss, expectedRevision: recreated.snapshot.revision, metadata: { visitId: 'live-visit', nextLegId: 'live-leg', now: date } });
  assert.equal(live.status, 'committed');
});

test('distinct concurrent X01 writes settle once, and old receipts survive deletion without replaying gameplay', async t => {
  const f = await setup(t);
  const starter = await f.start();
  await f.execute(starter);
  const one = await f.command('record-dart', { input: number(5) });
  const two = await f.command('record-dart', { input: number(6) });
  const outcomes = await Promise.all([f.repository.execute(one), f.repository.execute(two)]);
  assert.deepEqual(outcomes.map(result => result.status).sort(), ['committed', 'stale']);
  const winner = outcomes[0].status === 'committed' ? one : two;
  const view = await f.repository.snapshot();
  assert.equal(view.active.draft.length, 1);
  const deletion = await f.execute({ kind: 'delete-match', commandId: 'remove-raced-match', expectedRevision: view.revision, matchId: 'm' });
  const independent = f.file.open();
  const before = await durable(independent);
  for (const original of [starter, winner]) {
    const recovered = await f.repository.recover(original);
    assert.equal(recovered.committedRevision, original.expectedRevision + 1);
    assert.deepEqual(recovered.snapshot, deletion.snapshot);
    assert.deepEqual(await f.repository.execute(original), recovered);
  }
  assert.deepEqual(await durable(independent), before);
  assert.equal(await f.repository.findMatch('m'), null);
});

test('submission snapshots caller-owned context, metadata and nested dart observations', async t => {
  const f = await setup(t);
  await f.execute(await f.start({ visitCompletionPolicy: 'manual' }));
  const input = await f.command('record-dart', { input: { ...number(5), intendedTarget: { kind: 'any-ring', segment: 5 } } });
  const original = JSON.parse(JSON.stringify(input));
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const held = createX01Repository({
    ...f.owner,
    async transaction(requests) { await wait; return f.owner.transaction(requests); },
  });
  const pending = held.execute(input);
  input.context.playerId = 'b';
  input.metadata.now = 'mutated';
  input.input.landing.segment = 6;
  input.input.intendedTarget.segment = 6;
  release();
  const applied = await pending;
  assert.equal(applied.status, 'committed');
  assert.equal(applied.snapshot.active.draft[0].score, 5);
  assert.deepEqual(applied.snapshot.active.draft[0].intendedTarget, original.input.intendedTarget);
  assert.deepEqual(await held.recover(original), applied);
  assert.deepEqual(await held.execute(input), { status: 'conflict' });
});

test('unreadable receipt envelopes and revision state stay uncertain for both repositories', async t => {
  const f = await setup(t);
  const input = await f.start();
  await f.execute(input);
  const independent = f.file.open();
  await independent.runAsync('UPDATE command_receipts SET command_content=? WHERE command_id=?', ['not-json', input.commandId]);
  assert.equal((await f.repository.recover(input)).status, 'uncertain');
  const competitor = { ...input, commandId: 'same-slot-separate-id' };
  assert.equal((await f.repository.execute(competitor)).status, 'uncertain');
  await independent.runAsync('UPDATE command_receipts SET command_content=? WHERE command_id=?', ['{}', 'player-a']);
  assert.equal((await f.players.recover(player('a', 0))).status, 'uncertain');
  await independent.runAsync('DELETE FROM game_revision');
  assert.equal((await f.repository.execute(input)).status, 'uncertain');
  assert.equal((await f.players.recover(player('b', 1))).status, 'uncertain');
});


test('nonterminal and lifecycle commands roll back independently at every planned write and at COMMIT', async t => {
  const darts = async (f, list) => { for (const input of list) await f.execute(await f.command('record-dart', { input })); };
  const start = async (f, config) => f.execute(await f.start(config));
  const early = async f => { await darts(f, [number(5)]); await f.execute(await f.command('end-visit')); };
  const cases = [
    ['start', f => f.start()],
    ['replace', async f => { await start(f); await early(f); await darts(f, [miss]); return f.start({}, { matchId: 'replacement' }); }],
    ['abandon', async f => { await start(f); await early(f); await darts(f, [miss]); return f.command('abandon-match', { now: date }); }],
    ['draft', async f => { await start(f); return f.command('record-dart', { input: number(5) }); }],
    ['automatic third dart', async f => { await start(f); await darts(f, [number(5), number(5)]); return f.command('record-dart', { input: number(6) }); }],
    ['automatic bust', async f => { await start(f); await darts(f, [number(5)]); return f.command('record-dart', { input: number(20, 3) }); }],
    ['automatic checkout', async f => { await start(f); return f.command('record-dart', { input: number(20, 2) }); }],
    ['early end', async f => { await start(f); await darts(f, [number(5)]); return f.command('end-visit'); }],
    ['manual third dart', async f => { await start(f, { visitCompletionPolicy: 'manual' }); await darts(f, [miss, miss, number(2)]); return f.command('confirm-visit'); }],
    ['manual bust', async f => { await start(f, { visitCompletionPolicy: 'manual' }); await darts(f, [number(20, 3)]); return f.command('confirm-visit'); }],
    ['dart undo', async f => { await start(f); await darts(f, [number(5), number(6)]); return f.command('undo-dart'); }],
    ['winning checkout undo', async f => {
      await start(f);
      await darts(f, [number(20), number(10), number(5, 2)]);
      const { revision } = await f.repository.snapshot();
      const match = await f.repository.findMatch('m');
      return { kind: 'undo-checkout', commandId: 'undo-finish', expectedRevision: revision,
        matchId: 'm', legId: 'leg', visitId: match.legs[0].visits[0].id, final: true };
    }],
    ['single dart bust undo', async f => { await start(f); await darts(f, [number(20, 3)]); return f.command('undo-visit'); }],
    ['multiple dart bust undo', async f => { await start(f); await darts(f, [number(5), number(20, 3)]); return f.command('undo-visit'); }],
    ['reopen', async f => { await start(f); await early(f); return f.command('reopen-visit'); }],
    ['clear draft', async f => { await start(f); await darts(f, [number(5), number(6)]); return f.command('clear-visit'); }],
    ['clear committed visit', async f => { await start(f); await early(f); return f.command('clear-visit'); }],
    ['delete', async f => {
      await start(f, { bestOfLegs: 3 });
      await darts(f, [number(20, 2)]);
      await early(f);
      await darts(f, [miss]);
      return { kind: 'delete-match', commandId: 'delete-scenario', expectedRevision: (await f.repository.snapshot()).revision, matchId: 'm' };
    }],
  ];
  for (const [name, prepare] of cases) {
    const f = await setup(t);
    const command = await prepare(f);
    const db = f.file.connections[0];
    const independent = f.file.open();
    const before = await durable(independent);
    const runAsync = db.runAsync;
    const execAsync = db.execAsync;
    let planned = 1;
    const repository = createX01Repository({
      ...f.owner,
      transaction(requests) {
        if (requests[0].kind === 'run') planned = requests.length;
        return f.owner.transaction(requests);
      },
    });
    for (let stop = 1; stop <= planned + 1; stop++) {
      let writes = 0;
      const fault = new Error(name + ' fault at write or COMMIT ' + stop);
      db.runAsync = async (sql, params) => {
        const result = await runAsync(sql, params);
        if (++writes === stop) throw fault;
        return result;
      };
      db.execAsync = async sql => {
        if (sql === 'COMMIT' && writes === planned && stop === planned + 1) {
          writes++;
          throw fault;
        }
        await execAsync(sql);
      };
      const result = await repository.execute(command);
      assert.deepEqual(result, { status: 'retryable', revision: command.expectedRevision, cause: fault }, name);
      assert.equal(writes, stop, name);
      assert.equal(db.native.isTransaction, false, name);
      db.runAsync = runAsync;
      db.execAsync = execAsync;
      assert.deepEqual(await durable(independent), before, name);
      assert.equal((await repository.recover(command)).status, 'retryable', name);
    }
    const applied = await repository.execute(command);
    assert.equal(applied.status, 'committed', name);
    assert.equal(applied.committedRevision, command.expectedRevision + 1, name);
    assert.deepEqual(await independent.getAllAsync('PRAGMA foreign_key_check'), [], name);
    const invalidWorkspace = await independent.getFirstAsync(
      'SELECT w.id FROM x01_workspace w JOIN x01_matches m ON m.id=w.match_id JOIN x01_legs l ON l.match_id=m.id AND l.id=w.leg_id WHERE m.status<>? OR l.winner_player_id IS NOT NULL',
      ['IN_PROGRESS']);
    assert.equal(invalidWorkspace, null, name);
  }
});

test('Checkout receipt binds the last visit and refuses reuse over another game', async t => {
  const f = await setup(t);
  await f.execute(await f.start());
  const dart = await f.command('record-dart', {input:number(20,2)});
  await f.execute(dart);
  const undo = { kind:'undo-checkout', commandId:'correct', matchId:'m', legId:'leg',
    visitId:dart.metadata.visitId, final:true, expectedRevision:dart.expectedRevision+1 };
  const before = await f.repository.findMatch('m');
  for (const wrong of [{visitId:'other'}, {legId:'other'}, {final:false}, {matchId:'old'}]) {
    assert.equal((await f.repository.execute({...undo, ...wrong})).status, 'rejected');
  }
  await assert.rejects(f.repository.execute({...undo, final:1}), /checkout boundary/);
  await assert.rejects(f.repository.execute({...undo, extra:true}));
  await f.execute(await f.start({}, { matchId:'new-match', legId:'new-leg' }));
  assert.equal((await f.repository.execute({...undo, expectedRevision:undo.expectedRevision+1})).status, 'rejected');
  assert.deepEqual(await f.repository.findMatch('m'), before);
  assert.equal((await f.repository.snapshot()).active.context.matchId, 'new-match');
});
