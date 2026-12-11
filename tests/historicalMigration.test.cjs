const assert = require('node:assert/strict');
const test = require('node:test');
const { manifest, now, player, state, openHistorical, importFixture, activeClassic,
  activeX01, standardReview, command, applied, createDatabaseOwner, createRepositoryPorts } = require('./helpers/historicalSqlite.cjs');
const { historyBindingKey } = require('../build/engine-tests/src/database/repositories/historicalMembership.js');

const max = Number.MAX_SAFE_INTEGER;
const row = (db, sql, ...params) => ({ ...db.prepare(sql).get(...params) });
const lane = (db, domain) => row(db, 'SELECT last_position FROM game_history_order WHERE domain=?', domain).last_position;
const finish = (revision, context, historyId = 'new-win') =>
  command('classic', 'dart', revision, { context, historyId, hit: true, now });

test('migration 005 reopens fresh and schema 1–4 databases without rebuilding gameplay', async t => {
  for (const version of [1, 2, 3, 4]) {
    const { file, db } = await openHistorical(t, version);
    db.prepare(player).run(now);
    db.prepare("INSERT INTO x01_matches(id,start_score,status,created_at) VALUES ('prior',40,'ABANDONED',?)").run(now);
    db.prepare("INSERT INTO x01_match_players VALUES ('prior','p',0)").run();
    const old = [1, 'player', 'create', 0, ['p','Synthetic',null,null,0,now]];
    if (version >= 2) {
      db.exec('UPDATE game_revision SET revision=1');
      db.prepare("INSERT INTO command_receipts VALUES ('old',?,1)").run(JSON.stringify(old));
    }
    const original = row(db, "SELECT rootpage FROM sqlite_schema WHERE name='players'");
    await file.connections[0].closeAsync();
    const fresh = createDatabaseOwner(async () => file.open());
    await fresh.initialize();
    assert.equal(row(db, 'PRAGMA user_version').user_version, 5);
    assert.deepEqual(row(db, "SELECT rootpage FROM sqlite_schema WHERE name='players'"), original);
    assert.equal(row(db, 'SELECT player_id FROM x01_match_players').player_id, 'p');
    assert.equal(row(db, 'SELECT revision FROM game_revision').revision, version === 1 ? 0 : 1);
    if (version >= 2) assert.equal(row(db, 'SELECT command_content FROM command_receipts').command_content, JSON.stringify(old));
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(lane(db, 'classic'), 0);
    assert.equal(lane(db, 'standard'), 0);
    const count = row(db, "SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND (name LIKE 'historical_%' OR name IN ('game_history_order','classic_winning_undo'))");
    assert.equal(count.n, 10);
  }
});

function seedV4(db) {
  db.exec('BEGIN');
  db.prepare(player).run(now);
  db.exec('UPDATE game_revision SET revision=3');
  db.prepare("INSERT INTO classic_sessions VALUES ('prior','old-workspace',1,?,?,NULL,1)").run(now, now);
  db.prepare("INSERT INTO classic_sessions VALUES ('old-win','c',1,?,?,'p',3)").run(now, now);
  db.prepare("INSERT INTO classic_workspace VALUES (1,'c',1,?,0,0,3,'old-win')").run(now);
  db.prepare("INSERT INTO classic_workspace_players VALUES ('c','p',0,?)").run(state(1, true));
  db.prepare("INSERT INTO classic_undo VALUES ('c',3,'p',?,0,0)").run(state(0));
  db.exec("INSERT INTO classic_results VALUES ('old-win','p',0,1,1,1,1,'{\"1\":1}')");
  const old = [1, 'classic', 'dart', 2, [{ workspaceId: 'c', inputRevision: 2, playerId: 'p', dartSlot: 0 }, true, 'old-win', now]];
  db.prepare("INSERT INTO command_receipts VALUES ('old',?,3)").run(JSON.stringify(old));
  db.exec('COMMIT');
  return old;
}

test('schema-4 exact winning relationship backfills and survives reopen and targeted Undo', async t => {
  const { file, db } = await openHistorical(t, 4);
  const receipt = seedV4(db);
  await file.connections[0].closeAsync();
  const upgrade = createDatabaseOwner(async () => file.open());
  await upgrade.initialize();
  assert.deepEqual(row(db, 'SELECT * FROM classic_winning_undo'), { workspace_id: 'c', undo_revision: 3, session_id: 'old-win' });
  assert.equal(row(db, 'SELECT command_content FROM command_receipts').command_content, JSON.stringify(receipt));
  await file.connections[2].closeAsync();
  const reopened = createDatabaseOwner(async () => file.open());
  const ports = createRepositoryPorts(reopened, { kind: 'isolated-legacy', schemaVersion: 5 });
  const start = await ports.restore();
  await applied(ports, { domain: 'classic', command: { kind: 'undo', commandId: 'undo-old', expectedRevision: 3, context: start.classic.context } });
  assert.deepEqual(db.prepare('SELECT id FROM classic_sessions').all().map(item => item.id), ['prior']);
  assert.equal(lane(db, 'classic'), 3);
  assert.equal(row(db, 'SELECT count(*) AS n FROM classic_winning_undo').n, 0);
});

test('schema-4 semantic backfill faults transactionally roll back SQL and user_version', async t => {
  for (const bad of [
    "UPDATE classic_sessions SET history_position=4 WHERE id='old-win'",
    "UPDATE classic_undo SET dart_slot=1",
    "UPDATE classic_results SET best_streak=0",
    "UPDATE classic_undo SET previous_state='{}'",
    "DELETE FROM command_receipts WHERE command_id='old'",
    "UPDATE command_receipts SET command_content='{}' WHERE command_id='old'",
    "UPDATE command_receipts SET command_content='[1,\"player\",\"set-hidden\",2,[\"p\",true]]' WHERE command_id='old'",
    "UPDATE command_receipts SET command_content=replace(command_content,'\"workspaceId\":\"c\"','\"workspaceId\":\"other\"')",
    "UPDATE classic_sessions SET winner_player_id=NULL WHERE id='old-win'",
    "UPDATE command_receipts SET command_content=replace(command_content,'old-win','substituted')",
  ]) {
    const { file, db } = await openHistorical(t, 4);
    seedV4(db);
    db.exec(bad);
    await file.connections[0].closeAsync();
    const upgrade = createDatabaseOwner(async () => file.open());
    await assert.rejects(upgrade.initialize(), /Classic|canonical/);
    assert.equal(file.connections[2].closed, true);
    assert.equal(row(db, 'PRAGMA user_version').user_version, 4);
    assert.equal(row(db, 'SELECT count(*) AS n FROM classic_sessions').n, 2);
    assert.equal(row(db, "SELECT count(*) AS n FROM sqlite_schema WHERE name='classic_winning_undo'").n, 0);
  }
});

test('005 authority triggers and certified origin resist invalid INSERT, REPLACE, UPDATE and DELETE', async t => {
  const f = await importFixture(t, { activate: false, seed(db, _b, archive) {
    const node = db.prepare("INSERT INTO historical_source_node VALUES (?,0,NULL,0,NULL,NULL,NULL,0,2,'object')");
    node.run(archive);
    db.prepare("INSERT INTO historical_item VALUES (?,0,'classic-session','normalized',NULL)").run(archive);
    db.prepare("INSERT INTO historical_binding VALUES (?,0,'classic_sessions',?,0)").run(archive, historyBindingKey('reserved'));
    const broken = db.prepare("INSERT INTO historical_field_decision VALUES (?,0,1,0,99,'exact','value',1,NULL)");
    assert.throws(() => broken.run(manifest.archiveId), /FOREIGN KEY/);
  } });
  const { db } = f;
  for (const sql of [
    "INSERT INTO historical_authority VALUES (1,'active','" + manifest.archiveId + "')",
    "INSERT OR REPLACE INTO historical_authority SELECT * FROM historical_authority",
    "UPDATE historical_authority SET phase='active', archive_id='unrelated'",
    "UPDATE historical_authority SET phase='active', singleton=2",
    'UPDATE historical_import_manifest SET baseline_revision=2',
    'DELETE FROM historical_import_manifest',
    'INSERT OR REPLACE INTO historical_import_manifest SELECT * FROM historical_import_manifest',
    'DELETE FROM historical_binding',
    'UPDATE historical_binding SET generated=1',
    'UPDATE game_history_order SET last_position=9007199254740992',
    'INSERT OR REPLACE INTO game_history_order SELECT * FROM game_history_order',
  ]) assert.throws(() => db.exec(sql), /Historical|historical|CHECK|cannot|already exists/, sql);
  db.exec("UPDATE historical_authority SET phase='active'");
  assert.throws(() => db.exec("UPDATE historical_authority SET phase='prepared'"), /transition/);
  assert.throws(() => db.exec('DELETE FROM historical_authority'), /cannot be deleted/);
  assert.throws(() => db.exec('DELETE FROM historical_archive'), /immutable/);

  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('bootstrap verifies D=0 and D=500 independently of archive size and catches invalid replay', async t => {
  const empty = await importFixture(t);
  assert.deepEqual(await empty.reads.verifyHistoricalBootstrap(manifest, 0), { baseline: 1, floor: 1, playableFrames: 0 });
  assert.equal((await empty.ports.recover(command('player','set-hidden',0,{ playerId: 'p', hidden: false }))).reason, 'pre-baseline');
  const large = await importFixture(t, { frames: 500, seed(db, baseline) {
    activeClassic(db, baseline, 500);
    db.exec(`WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i+1 FROM n WHERE i<5000)
      INSERT INTO classic_sessions SELECT 'archived-'||i,NULL,1,'old','old',NULL,i FROM n;
      UPDATE game_history_order SET last_position=5000 WHERE domain='classic'`);
  } });
  assert.deepEqual(await large.reads.verifyHistoricalBootstrap(manifest, 500), { baseline: 500, floor: 500, playableFrames: 500 });
  assert.equal(lane(large.db, 'classic'), 5000);
  await assert.rejects(large.reads.verifyHistoricalBootstrap(manifest, 499), /bootstrap/);
  large.db.exec("UPDATE classic_undo SET dart_slot=2 WHERE input_revision=1");
  await assert.rejects(large.reads.verifyHistoricalBootstrap(manifest, 500), /does not reproduce/);
});

test('bootstrap with all three workspaces retains review and uses global receipts above B', async t => {
  const f = await importFixture(t, { frames: 3, seed(db, baseline) {
    activeClassic(db, baseline, 3, { finish: true });
    activeX01(db, baseline);
    standardReview(db, baseline);
  } });
  assert.deepEqual(await f.reads.verifyHistoricalBootstrap(manifest, 3), { baseline: 3, floor: 3, playableFrames: 3 });
  const { ports } = await f.reopen();
  const start = await ports.restore();
  assert.equal(start.revision, 3);
  assert.equal(start.activeX01.match.id, 'x-open');
  assert.equal(start.activePractice.review.id, 'review');
  const hide = command('player', 'set-hidden', 3, { playerId: 'p', hidden: true });
  assert.equal((await applied(ports, hide)).committedRevision, 4);
  const undoStandard = command('standard-practice','undo-winning',4,{ context: start.practice.workspace.token });
  assert.equal((await applied(ports, undoStandard)).committedRevision, 5);
  assert.equal(row(f.db, "SELECT history_position FROM practice_sessions WHERE id='review'").history_position, null);
  const undoClassic = command('classic','undo',5,{ context: start.classic.context });
  assert.equal((await applied(ports, undoClassic)).committedRevision, 6);
  assert.equal(row(f.db, 'SELECT count(*) AS n FROM classic_sessions').n, 0);
  assert.equal(lane(f.db, 'classic'), 80000);
  assert.equal(lane(f.db, 'standard'), 120001);
  const restored = await ports.restore();
  await applied(ports, finish(6, restored.classic.context));
  await applied(ports, command('standard-practice','record',7,{
    context: restored.activePractice.workspace.input, input: { kind: 'reported-outcome', outcome: 'hit' }, now,
  }));
  assert.equal(row(f.db, "SELECT history_position FROM classic_sessions WHERE id='new-win'").history_position, 80001);
  assert.equal(row(f.db, "SELECT history_position FROM practice_sessions WHERE id='review'").history_position, 120002);
  assert.deepEqual(f.db.prepare('SELECT committed_revision FROM command_receipts ORDER BY committed_revision').all().map(r => r.committed_revision), [4,5,6,7,8]);
  assert.equal((await ports.recover(hide)).committedRevision, 4);
  assert.equal(ports.authorityEpoch, manifest.authorityEpoch);
});

test('exhaustion is lane-specific and failed completion rolls back allocation, frame and receipt', async t => {
  const f = await importFixture(t, { frames: 1, seed(db, baseline) { activeClassic(db, baseline, 1); standardReview(db, baseline); } });
  const { db, ports } = f;
  db.exec("CREATE TRIGGER fail_classic_win BEFORE INSERT ON classic_results BEGIN SELECT RAISE(ABORT,'fault'); END");
  let view = await ports.restore();
  const win = finish(1, view.classic.context);
  assert.equal((await ports.execute(win)).status, 'retryable');
  assert.equal(lane(db,'classic'),0);
  assert.equal(row(db,'SELECT count(*) AS n FROM classic_undo').n,1);
  assert.equal(row(db,'SELECT count(*) AS n FROM command_receipts').n,0);
  db.exec("DROP TRIGGER fail_classic_win; UPDATE game_history_order SET last_position=9007199254740991 WHERE domain='classic'");
  assert.deepEqual(await ports.execute(win), { status: 'rejected', reason: 'history-limit' });
  await applied(ports, command('classic','dart',1,{ context: view.classic.context, hit: false, now, historyId: 'unused' }));
  view = await ports.restore();
  db.exec("UPDATE game_history_order SET last_position=9007199254740991 WHERE domain='standard'");
  await applied(ports, command('standard-practice','undo-winning',2,{ context: view.practice.workspace.token }));
  view = await ports.restore();
  assert.deepEqual(await ports.execute(command('standard-practice','abandon',3,{ context: view.practice.workspace.token, now })),
    { status: 'rejected', reason: 'history-limit' });
  await applied(ports, command('standard-practice','pause',3,{ context: view.practice.workspace.token }));
  assert.equal(lane(db,'classic'),max);
  assert.equal(lane(db,'standard'),max);
});
