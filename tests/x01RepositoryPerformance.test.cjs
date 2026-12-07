
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const { performance } = require('node:perf_hooks');
const { fixture } = require('./helpers/sqlite.cjs');
const { createDatabaseOwner } = require('../build/engine-tests/src/database/databaseOwner.js');
const { createPlayerRepository } = require('../build/engine-tests/src/database/repositories/playerRepository.js');
const { createX01Repository } = require('../build/engine-tests/src/database/repositories/x01Repository.js');
const { latestSequenceRead, latestVisitRead } = require('../build/engine-tests/src/database/repositories/x01Records.js');

const date = '2025-05-05T11:00:00Z';
const miss = { kind: 'dart', source: 'keypad', landing: { kind: 'miss' } };
const bytes = path => fs.existsSync(path) ? fs.statSync(path).size : 0;
const median = values => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];
const rounded = n => Math.round(n * 1000) / 1000;

function seedHistory(db, matches, openVisits) {
  const match = db.prepare("INSERT INTO x01_matches(id,start_score,best_of_legs,status,created_at,finished_at,visit_completion_policy) VALUES (?,40,1,'COMPLETED',?,?,'automatic')");
  const participant = db.prepare("INSERT INTO x01_match_players VALUES (?,'p',0)");
  const leg = db.prepare("INSERT INTO x01_legs VALUES (?,'leg',1,'p','p')");
  const visit = db.prepare("INSERT INTO x01_visits VALUES (?,'leg',?,?,'p',?,40,?,0,?,?,?)");
  const dart = db.prepare("INSERT INTO x01_visit_darts VALUES (?,'leg',?,?,?,?,?,'keypad',NULL)");
  const receipt = db.prepare('INSERT INTO command_receipts VALUES (?,?,?)');
  let revision = db.prepare('SELECT revision FROM game_revision').get().revision;
  function addReceipt(key, kind, payload) {
    receipt.run('synthetic-' + key, JSON.stringify([1, 'x01', kind, revision, payload]), ++revision);
  }
  function appendVisit(matchId, order, finishing) {
    const id = 'visit-' + order;
    const count = finishing ? 1 : 3;
    visit.run(matchId, id, order, finishing ? 40 : 0, finishing ? 0 : 40, +finishing, count, date);
    for (let slot = 1; slot <= count; slot++) {
      dart.run(matchId, id, slot, finishing ? 40 : 0, finishing ? 20 : 0, finishing ? 2 : 1);
      addReceipt(matchId + '-' + order + '-' + slot, 'record-dart', [matchId, id, slot,
        { source: 'keypad', landing: finishing ? { kind: 'number', segment: 20, multiplier: 2 } : { kind: 'miss' } }, date]);
    }
  }
  db.exec('BEGIN');
  try {
    for (let index = 0; index < matches; index++) {
      const id = 'archived-' + index;
      match.run(id, date, date);
      participant.run(id);
      leg.run(id);
      addReceipt(id + '-start', 'start-match', [id, 'leg', date, ['p'], 40, 1, 'automatic']);
      for (let i = 1; i <= 24; i++) appendVisit(id, i, i === 24);
    }
    for (let i = 1; i <= openVisits; i++) appendVisit('active', i, false);
    db.prepare('UPDATE game_revision SET revision=? WHERE id=1').run(revision);
    db.prepare('UPDATE x01_workspace SET input_revision=? WHERE id=1').run(revision);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

test('X01 hot path and restoration benchmark across growing unrelated and active histories', async t => {
  const results = [];
  for (const [archives, openVisits] of [[0, 150], [100, 150], [1000, 150], [1000, 1500]]) {
    const file = fixture(t);
    const owner = createDatabaseOwner(async () => file.open());
    const player = createPlayerRepository(owner);
    assert.equal((await player.execute({ kind: 'create', commandId: 'benchmark-player', expectedRevision: 0,
      player: { id: 'p', name: 'Synthetic', createdAt: date } })).status, 'committed');
    let measuring;
    const repo = createX01Repository({
      ...owner,
      async transaction(requests) {
        const sample = measuring;
        const start = performance.now();
        try { return await owner.transaction(requests); }
        finally { if (sample) { sample.batches++; sample.ownerMs += performance.now() - start; } }
      },
    });
    assert.equal((await repo.execute({ kind: 'start-match', commandId: 'benchmark-start', expectedRevision: 1,
      config: { playerIds: ['p'], startScore: 40 }, matchId: 'active', legId: 'leg', now: date })).status, 'committed');
    const connection = file.connections[0];
    const independent = file.open();
    assert.equal((await independent.getFirstAsync('PRAGMA wal_checkpoint(TRUNCATE)')).busy, 0);
    const emptyBytes = bytes(file.path);
    seedHistory(connection.native, archives, openVisits);
    const seedWal = bytes(file.path + '-wal');
    assert.equal((await independent.getFirstAsync('PRAGMA wal_checkpoint(TRUNCATE)')).busy, 0);
    const seededBytes = bytes(file.path);
    const receiptSql = 'SELECT count(*) AS count, sum(length(CAST(command_content AS BLOB))) AS content_bytes FROM command_receipts';
    const initialReceipts = await independent.getFirstAsync(receiptSql);
    let receiptPages;
    try {
      receiptPages = (await independent.getFirstAsync("SELECT sum(pgsize) AS bytes FROM dbstat WHERE name='command_receipts' OR name LIKE 'sqlite_autoindex_command_receipts_%'")).bytes;
    } catch (error) {
      if (!/no such table/.test(error.message)) throw error;
    }
    const sqlite = (await independent.getFirstAsync('SELECT sqlite_version() AS version')).version;
    const latestPlan = (await independent.getAllAsync('EXPLAIN QUERY PLAN ' + latestSequenceRead.sql)).map(row => row.detail);
    const correctionPlan = (await independent.getAllAsync('EXPLAIN QUERY PLAN ' + latestVisitRead.sql)).map(row => row.detail);
    assert.ok(latestPlan.some(line => /SEARCH v USING COVERING INDEX/.test(line)));
    assert.ok(correctionPlan.some(line => /SEARCH previous USING INDEX x01_visits_player_sequence/.test(line)));
    assert.ok(!latestPlan.some(line => /TEMP B-TREE/.test(line)));
    for (const method of ['getFirstAsync', 'getAllAsync', 'runAsync']) {
      const original = connection[method];
      connection[method] = async (...args) => {
        const sample = measuring;
        const start = performance.now();
        const result = await original(...args);
        if (sample) {
          sample.sqliteMs += performance.now() - start;
          if (method === 'runAsync') sample.writes++;
          else {
            sample.reads++;
            sample.rows += Array.isArray(result) ? result.length : Number(result !== null);
          }
        }
        return result;
      };
    }
    let snapshot = await repo.snapshot();
    const observe = async task => {
      measuring = { batches: 0, writes: 0, reads: 0, rows: 0, ownerMs: 0, sqliteMs: 0 };
      const start = performance.now();
      const value = await task();
      const elapsed = performance.now() - start;
      const sample = { ...measuring, elapsed, outsideOwner: elapsed - measuring.ownerMs };
      measuring = undefined;
      return { value, sample };
    };
    const samples = [];
    for (let i = 0; i < 36; i++) {
      const common = { expectedRevision: snapshot.revision, context: snapshot.active.context };
      const { value: written, sample } = await observe(() => repo.execute({ kind: 'record-dart', commandId: 'benchmark-record-' + i,
        ...common, input: miss, metadata: { visitId: 'unused-' + i, nextLegId: 'unused-' + i, now: date } }));
      assert.equal(written.status, 'committed');
      if (i >= 6) samples.push(sample);
      const undone = await repo.execute({ kind: 'undo-dart', commandId: 'benchmark-undo-' + i, expectedRevision: written.snapshot.revision,
        context: written.snapshot.active.context });
      assert.equal(undone.status, 'committed');
      snapshot = undone.snapshot;
    }
    const { value: restored, sample: restore } = await observe(() => repo.restoreActive());
    assert.equal(restored.active.leg.visits.length, openVisits);
    assert.deepEqual(await independent.getAllAsync('PRAGMA foreign_key_check'), []);
    const finalReceipts = await independent.getFirstAsync(receiptSql);
    const walAfter = bytes(file.path + '-wal');
    assert.equal((await independent.getFirstAsync('PRAGMA wal_checkpoint(TRUNCATE)')).busy, 0);
    const { batches, writes, reads, rows } = samples[0];
    assert.ok(samples.every(sample => sample.batches === batches && sample.writes === writes && sample.reads === reads && sample.rows === rows));
    results.push({ archives, openVisits, sqlite, emptyBytes, seededBytes, seedWal, walAfter, finalBytes: bytes(file.path),
      receipts: { before: { ...initialReceipts }, after: { ...finalReceipts }, receiptPages },
      score: { batches, writes, reads, rows, wallMs: rounded(median(samples.map(x => x.elapsed))),
        sqlMs: rounded(median(samples.map(x => x.sqliteMs))), planningMs: rounded(median(samples.map(x => x.outsideOwner))) },
      restore: { rows: restore.rows, wallMs: rounded(restore.elapsed), sqlMs: rounded(restore.sqliteMs), reconstructionMs: rounded(restore.outsideOwner) },
      plans: { latestPlan, correctionPlan } });
  }
  const structural = sample => [sample.score.batches, sample.score.writes, sample.score.reads, sample.score.rows];
  assert.ok(results.every(sample => JSON.stringify(structural(sample)) === JSON.stringify(structural(results[0]))));
  assert.equal(results[0].restore.rows, results[2].restore.rows);
  assert.ok(results[3].restore.rows > results[2].restore.rows);
  t.diagnostic(JSON.stringify({ os: os.platform(), arch: os.arch(), release: os.release(), node: process.version, cpu: os.cpus()[0]?.model, results }));
});
