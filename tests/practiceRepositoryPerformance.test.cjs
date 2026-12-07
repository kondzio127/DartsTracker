
const test = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, statSync } = require('node:fs');
const os = require('node:os');
const { performance } = require('node:perf_hooks');
const { fixture } = require('./helpers/sqlite.cjs');
const { createDatabaseOwner } = require('../build/engine-tests/src/database/databaseOwner.js');
const { createPlayerRepository } = require('../build/engine-tests/src/database/repositories/playerRepository.js');
const { createClassicRepository } = require('../build/engine-tests/src/database/repositories/classicRepository.js');
const { createStandardPracticeRepository } = require('../build/engine-tests/src/database/repositories/standardPracticeRepository.js');

const now = '2025-01-01T10:00:00Z';
const miss = { kind: 'dart', source: 'keypad', landing: { kind: 'miss' } };
const size = path => existsSync(path) ? statSync(path).size : 0;
const median = numbers => numbers.slice().sort((a,b) => a-b)[Math.floor(numbers.length / 2)];
const round = ms => Math.round(ms * 1000) / 1000;

async function setup(t) {
  const file = fixture(t);
  const owner = createDatabaseOwner(async () => file.open());
  assert.equal((await createPlayerRepository(owner).execute({ kind: 'create', commandId: 'player', expectedRevision: 0,
    player: { id: 'p', name: 'Synthetic', createdAt: now } })).status, 'committed');
  const adapter = file.connections[0];
  const observer = file.open();
  let sample;
  for (const [method, kind] of [['getFirstAsync','read'], ['getAllAsync','read'], ['runAsync','write']]) {
    const original = adapter[method];
    adapter[method] = async (...args) => {
      const started = performance.now();
      const value = await original(...args);
      if (sample) {
        sample.sqlMs += performance.now() - started;
        if (kind === 'read') { sample.reads++; sample.rows += Array.isArray(value) ? value.length : +(value !== null); }
        else { sample.writes++; sample.affected += value.changes; }
      }
      return value;
    };
  }
  const observe = async fn => {
    sample = { reads: 0, writes: 0, rows: 0, affected: 0, sqlMs: 0 };
    const beforeChanges = adapter.native.prepare('SELECT total_changes() AS n').get().n;
    const started = performance.now();
    try {
      const result = await fn();
      const wallMs = performance.now() - started;
      const total = adapter.native.prepare('SELECT total_changes() AS n').get().n;
      return { result, ...sample, wallMs, totalAffected: total - beforeChanges };
    } finally { sample = undefined; }
  };
  const committed = async (repo, command) => {
    const result = await repo.execute(command);
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.snapshot;
  };
  return { file, owner, adapter, observer, observe, committed };
}

function seedHistory(db, active, archives) {
  const next = db.prepare('UPDATE practice_sessions SET next_ordinal=? WHERE id=?');
  const insert = db.prepare("INSERT INTO practice_attempts VALUES (?,?,'p',1,'detailed',NULL,'keypad','miss',NULL,NULL)");
  const session = db.prepare("INSERT INTO practice_sessions(id,mode,rules_revision,created_at,status,ended_at,winner_player_id,history_position,next_ordinal) VALUES (?,'around-the-clock',1,?,'abandoned',?,NULL,?,21)");
  const player = db.prepare("INSERT INTO practice_participants VALUES (?,'p',0)");
  const receipt = db.prepare('INSERT INTO command_receipts VALUES (?,?,?)');
  let revision = db.prepare('SELECT revision FROM game_revision').get().revision;
  const attempts = (id, length) => {
    for (let ordinal = 1; ordinal <= length; ordinal++) {
      insert.run(id, ordinal);
      receipt.run(id + '-seed-' + ordinal, JSON.stringify([1, 'standard-practice', 'record', revision,
        [id, 'p', ordinal, miss, now]]), ++revision);
    }
  };
  db.exec('BEGIN');
  try {
    for (let i = 1; i <= archives; i++) {
      const id = 'historical-' + i;
      session.run(id, now, now, revision + 1);
      player.run(id);
      attempts(id, 20);
    }
    attempts('active', active);
    next.run(active + 1, 'active');
    db.prepare('UPDATE game_revision SET revision=? WHERE id=1').run(revision);
    db.prepare('UPDATE practice_workspace SET input_revision=?').run(revision);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

function summarized(samples) {
  const { reads, writes, rows, affected, totalAffected } = samples[0];
  assert.ok(samples.every(sample => sample.reads === reads && sample.writes === writes && sample.rows === rows && sample.affected === affected && sample.totalAffected === totalAffected));
  return { reads, writes, rows, affected, totalAffected, wallMs: round(median(samples.map(sample => sample.wallMs))),
    sqlMs: round(median(samples.map(sample => sample.sqlMs))) };
}

const receiptSize = async db => {
  const row = await db.getFirstAsync('SELECT count(*) AS count, sum(length(CAST(command_content AS BLOB))) AS content_bytes FROM command_receipts');
  return { ...row };
};

test('Practice benchmark measures indexed warm scoring, cold replay, file growth and Classic Undo storage', async t => {
  const standard = [];
  for (const [active, archives] of [[0,0], [200,20], [200,200], [4000,200]]) {
    const f = await setup(t);
    const initial = createStandardPracticeRepository(f.owner);
    await f.committed(initial, { kind: 'start', commandId: 'seed-start', expectedRevision: 1, sessionId: 'active', playerIds: ['p'], now });
    seedHistory(f.adapter.native, active, archives);
    assert.equal((await f.observer.getFirstAsync('PRAGMA wal_checkpoint(TRUNCATE)')).busy, 0);
    const seededBytes = size(f.file.path);
    const baselineReceipts = await receiptSize(f.observer);
    const repo = createStandardPracticeRepository(f.owner);
    const restore = await f.observe(() => repo.restoreWorkspace());
    assert.equal(restore.result.current.attempts.length, active);
    let snap = restore.result;
    const samples = [];
    for (let i = 0; i < 32; i++) {
      const command = { kind: 'record', commandId: 'live-' + i, expectedRevision: snap.revision, context: snap.workspace.input, input: miss, now };
      const sample = await f.observe(() => f.committed(repo, command));
      snap = sample.result;
      if (i >= 6) samples.push(sample);
    }
    const plan = (await f.observer.getAllAsync("EXPLAIN QUERY PLAN SELECT * FROM practice_attempts WHERE session_id='active' ORDER BY ordinal")).map(row => row.detail);
    assert.ok(plan.some(detail => /SEARCH .*INDEX.*session_id=/.test(detail)));
    assert.ok(plan.every(detail => !detail.includes('TEMP B-TREE')));
    const cold = await f.observe(() => f.committed(createStandardPracticeRepository(f.owner), {
      kind: 'record', commandId: 'cold-record', expectedRevision: snap.revision, context: snap.workspace.input, input: miss, now,
    }));
    assert.equal(cold.rows, samples[0].rows + active + 32);
    const afterReceipts = await receiptSize(f.observer);
    const walBytes = size(f.file.path + '-wal');
    assert.equal((await f.observer.getFirstAsync('PRAGMA wal_checkpoint(TRUNCATE)')).busy, 0);
    standard.push({ active, archives, standard: summarized(samples),
      coldScore: { rows: cold.rows, wallMs: round(cold.wallMs), sqlMs: round(cold.sqlMs) },
      restore: { rows: restore.rows, wallMs: round(restore.wallMs), sqlMs: round(restore.sqlMs) },
      seededBytes, walBytes, checkpointBytes: size(f.file.path), baselineReceipts, afterReceipts, plan });
  }
  const shape = row => [row.standard.reads,row.standard.writes,row.standard.rows,row.standard.affected];
  assert.ok(standard.every(row => JSON.stringify(shape(row)) === JSON.stringify(shape(standard[0]))));
  assert.equal(standard[1].restore.rows, standard[2].restore.rows);
  assert.ok(standard[3].restore.rows > standard[2].restore.rows);

  const f = await setup(t);
  const classic = createClassicRepository(f.owner);
  let view = await f.committed(classic, { kind: 'start', commandId: 'classic-benchmark', expectedRevision: 1,
    workspaceId: 'live', playerIds: ['p'], maxTarget: 20, now });
  const beforeCap = [], capped = [];
  for (let i = 0; i < 531; i++) {
    const sample = await f.observe(() => f.committed(classic, { kind: 'dart', commandId: 'classic-dart-' + i,
      expectedRevision: view.revision, context: view.workspace.context, hit: false, historyId: 'unused', now }));
    view = sample.result;
    if (i >= 20 && i < 50) beforeCap.push(sample);
    if (i >= 501) capped.push(sample);
  }
  const stored = await f.observer.getFirstAsync('SELECT count(*) AS snapshots, sum(length(CAST(previous_state AS BLOB))) AS state_bytes FROM classic_undo');
  assert.equal(stored.snapshots, 500);
  const indexed = (await f.observer.getAllAsync("EXPLAIN QUERY PLAN SELECT * FROM classic_undo WHERE workspace_id='live' ORDER BY input_revision DESC LIMIT 1")).map(row => row.detail);
  assert.ok(indexed.some(detail => /SEARCH .*INDEX.*workspace_id=/.test(detail)));
  const cold = await f.observe(() => createClassicRepository(f.owner).restoreWorkspace());
  assert.equal(cold.result.workspace.undoDepth, 500);
  const sqlite = (await f.observer.getFirstAsync('SELECT sqlite_version() AS v')).v;
  const walBytes = size(f.file.path + '-wal');
  const receipts = await receiptSize(f.observer);
  assert.equal((await f.observer.getFirstAsync('PRAGMA wal_checkpoint(TRUNCATE)')).busy, 0);
  t.diagnostic(JSON.stringify({ environment: [os.platform(), os.arch(), os.release(), process.version, sqlite, os.cpus()[0]?.model],
    standard, classic: { beforeCap: summarized(beforeCap), capped: summarized(capped), restore: { rows: cold.rows, wallMs: round(cold.wallMs) },
      undo: { ...stored }, walBytes, checkpointBytes: size(f.file.path), receipts, indexed } }));
});
