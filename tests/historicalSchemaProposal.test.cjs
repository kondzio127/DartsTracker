
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const test = require('node:test');
const fixtures = require('./fixtures/historical-source/values.cjs');
const { migrations } = require('../build/engine-tests/src/database/migrations.js');
const { prepareIdentity, receiptState } = require('../build/engine-tests/src/database/repositories/commandProtocol.js');

const packet = readFileSync(join(__dirname, '../src/database/repositories/historical-import-schema.md'), 'utf8');
const proposal = /^~~~sql\r?\n([\s\S]+?)^~~~$/m.exec(packet)[1];
const archiveId = 'a'.repeat(32);
const fenceEpoch = 'b'.repeat(32);
const authorityEpoch = 'c'.repeat(32);
const reconciliationId = 'd'.repeat(32);
const digest = Buffer.alloc(32);
const max = Number.MAX_SAFE_INTEGER;

function draftDatabase(t, seedSchema4 = () => {}) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  assert.deepEqual(migrations.map(migration => migration.version), [1, 2, 3, 4, 5]);
  db.exec('PRAGMA foreign_keys = ON');
  for (const migration of migrations.slice(0, 4)) db.exec(migration.sql);
  seedSchema4(db);
  db.exec(proposal);
  return db;
}

function capture(db, present, units, id = archiveId, epoch = fenceEpoch) {
  db.prepare("INSERT INTO historical_archive VALUES (?, 'darts-tracker-store-v1', ?, 1, ?, ?, ?)")
    .run(id, epoch, present, units, digest);
}

function verifyManifest(db, baseline) {
  db.prepare('INSERT INTO historical_import_manifest VALUES (?, ?, 1, 1, 1, 5, ?, ?, ?, ?)')
    .run(archiveId, authorityEpoch, baseline, reconciliationId, digest, digest);
}

function classicData(db, undoRevisions) {
  db.exec("INSERT OR IGNORE INTO players (id, name, created_at) VALUES ('p', 'Synthetic', 'time')");
  db.exec("INSERT INTO classic_workspace VALUES (1, 'classic', 20, 'time', 0, 0, 1, NULL)");
  db.exec("INSERT INTO classic_workspace_players VALUES ('classic', 'p', 0, '{}')");
  for (const revision of undoRevisions) {
    db.prepare("INSERT INTO classic_undo VALUES ('classic', ?, 'p', '{}', 0, 0)").run(revision);
  }
}

test('proposal preserves distinct source occurrences, BLOB semantics and archive bounds', t => {
  const db = draftDatabase(t);
  const source = '{"x":1,"\\u0078":2,"raw":"\uD800"}';
  capture(db, 1, source.length);
  capture(db, 0, 0, 'e'.repeat(32), 'f'.repeat(32));
  assert.throws(() => capture(db, 0, 1, '1'.repeat(32), '2'.repeat(32)), /CHECK/);
  assert.throws(() => capture(db, 1, 0, '1'.repeat(32) + '\0junk', '2'.repeat(32)), /CHECK/);
  const chunk = db.prepare('INSERT INTO historical_archive_chunk VALUES (?, ?, ?)');
  chunk.run(archiveId, 0, Buffer.from(source, 'utf16le'));
  assert.equal(Buffer.from(db.prepare('SELECT payload FROM historical_archive_chunk').get().payload).toString('utf16le'), source);
  assert.throws(() => chunk.run(archiveId, 1, Buffer.alloc(3)), /CHECK/);
  assert.throws(() => chunk.run(archiveId, 512, Buffer.alloc(2)), /CHECK/);
  assert.throws(() => chunk.run('1'.repeat(32), 0, Buffer.alloc(2)), /FOREIGN KEY/);

  const node = db.prepare('INSERT INTO historical_source_node VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  node.run(archiveId, 0, null, 0, null, null, null, 0, source.length, 'object');
  node.run(archiveId, 1, 0, 0, 0, 1, 4, 5, 6, 'number');
  node.run(archiveId, 2, 0, 1, 1, 7, 15, 16, 17, 'number');
  assert.throws(() => node.run(archiveId, 3, 0, 1, null, null, null, 1, 2, 'number'), /UNIQUE/);
  const names = db.prepare('SELECT key_start, key_end, name_occurrence FROM historical_source_node WHERE parent_node = 0 ORDER BY sibling_index').all();
  assert.deepEqual(names.map(row => [JSON.parse(source.slice(row.key_start, row.key_end)), row.name_occurrence]), [['x', 0], ['x', 1]]);

  // Object key order can put currentMatch before its canonical matches entry.
  db.exec('BEGIN');
  const item = db.prepare('INSERT INTO historical_item VALUES (?, ?, ?, ?, ?)');
  item.run(archiveId, 1, 'x01-match', 'duplicate', 2);
  item.run(archiveId, 2, 'x01-match', 'normalized', null);
  db.exec('COMMIT');
  const binding = db.prepare("INSERT INTO historical_binding VALUES (?, ?, 'x01_matches', ?, 0)");
  binding.run(archiveId, 2, Buffer.from('["m"]', 'utf16le'));
  assert.throws(() => binding.run(archiveId, 1, Buffer.from('["m"]', 'utf16le')), /UNIQUE/);
  assert.throws(() => binding.run(archiveId, 1, Buffer.alloc(3)), /CHECK/);
  const decision = db.prepare('INSERT INTO historical_field_decision VALUES (?, 2, 1, 0, ?, ?, ?, 1, ?)');
  assert.throws(() => decision.run(archiveId, 1, 'compatibility', 'absent', null), /CHECK/);
  assert.throws(() => decision.run(archiveId, 1, 'duplicate', 'value', null), /CHECK/);
  decision.run(archiveId, 1, 'duplicate', 'value', 2);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('authority starts prepared, cannot retarget or downgrade, and pins its certified archive', t => {
  const db = draftDatabase(t);
  assert.equal(db.prepare('SELECT revision FROM game_revision').get().revision, 0);
  const activate = db.prepare("UPDATE historical_authority SET phase = 'active' WHERE singleton = 1 AND phase = 'prepared'");
  const marker = db.prepare('INSERT INTO historical_authority VALUES (1, ?, ?)');
  assert.throws(() => marker.run('prepared', archiveId), /FOREIGN KEY/);
  capture(db, 0, 0);
  verifyManifest(db, 1);
  const otherArchive = 'e'.repeat(32);
  capture(db, 0, 0, otherArchive, 'f'.repeat(32));
  db.prepare('INSERT INTO historical_import_manifest VALUES (?, ?, 1, 1, 1, 5, 1, ?, ?, ?)')
    .run(otherArchive, '1'.repeat(32), '2'.repeat(32), digest, digest);
  db.exec('UPDATE game_revision SET revision = 1 WHERE revision = 0');
  assert.throws(() => marker.run('active', archiveId), /must be prepared/);
  marker.run('prepared', archiveId);
  db.exec('DELETE FROM historical_authority');
  marker.run('prepared', archiveId);
  assert.throws(() => db.prepare("UPDATE historical_authority SET phase='active', archive_id=?").run(otherArchive),
    /Invalid historical authority/);
  assert.equal(activate.run().changes, 1);
  assert.equal(activate.run().changes, 0);
  const pointer = db.prepare('SELECT phase, authority_epoch, baseline_revision FROM historical_authority JOIN historical_import_manifest USING (archive_id)').get();
  assert.deepEqual({ ...pointer }, { phase: 'active', authority_epoch: authorityEpoch, baseline_revision: 1 });
  assert.throws(() => marker.run('prepared', archiveId), /must be prepared/);
  assert.throws(() => db.prepare("INSERT OR REPLACE INTO historical_authority VALUES (1, 'prepared', ?)").run(archiveId),
    /must be prepared/);
  assert.throws(() => db.exec("UPDATE historical_authority SET phase = 'prepared'"), /Invalid historical authority/);
  assert.throws(() => db.exec('UPDATE historical_import_manifest SET baseline_revision = 2'), /immutable/);
  assert.throws(() => db.exec('INSERT OR REPLACE INTO historical_import_manifest SELECT * FROM historical_import_manifest'), /reserved/);
  assert.throws(() => db.exec('DELETE FROM historical_authority'), /cannot be deleted/);
  assert.throws(() => db.exec('DELETE FROM historical_import_manifest'), /FOREIGN KEY/);
  assert.throws(() => db.exec('DELETE FROM historical_archive'), /FOREIGN KEY/);
});

test('Classic winning link rejects a different frame or result and Undo leaves neighbouring history', t => {
  const db = draftDatabase(t, fixture => {
    fixture.exec("INSERT INTO classic_sessions VALUES ('earlier', 'classic', 20, 'time', 'time', NULL, 8)");
  });
  assert.equal(db.prepare("SELECT last_position FROM game_history_order WHERE domain='classic'").get().last_position, 8);
  classicData(db, [1, 2]);
  db.exec("INSERT INTO classic_sessions VALUES ('exact', 'classic', 20, 'time', 'time', NULL, 9)");
  db.exec("UPDATE classic_workspace SET input_revision = 2, completed_session_id = 'exact'");
  const link = db.prepare("INSERT INTO classic_winning_undo VALUES ('classic', ?, ?)");
  assert.throws(() => link.run(1, 'exact'), /FOREIGN KEY/);
  assert.throws(() => link.run(2, 'earlier'), /FOREIGN KEY/);
  link.run(2, 'exact');
  assert.throws(() => db.exec("DELETE FROM classic_sessions WHERE id='exact'"), /FOREIGN KEY/);
  db.exec(String.raw`
    BEGIN;
    UPDATE classic_workspace SET input_revision = 3, completed_session_id = NULL;
    DELETE FROM classic_undo WHERE workspace_id = 'classic' AND input_revision = 2;
    DELETE FROM classic_sessions WHERE id = 'exact' AND workspace_id = 'classic';
    COMMIT;
  `);
  assert.deepEqual(db.prepare('SELECT id FROM classic_sessions').all().map(row => row.id), ['earlier']);
  assert.deepEqual(db.prepare('SELECT input_revision FROM classic_undo').all().map(row => row.input_revision), [1]);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('independent order allocators coexist with bootstrap tokens and the first three receipt slots', t => {
  const db = draftDatabase(t);
  classicData(db, [1, 2, 3]);
  db.exec(String.raw`
    INSERT INTO x01_matches (id, start_score, status, created_at) VALUES ('match', 40, 'IN_PROGRESS', 'time');
    INSERT INTO x01_match_players VALUES ('match', 'p', 0);
    INSERT INTO x01_legs VALUES ('match', 'leg', 1, 'p', NULL);
    INSERT INTO x01_workspace VALUES (1, 'match', 'leg', 'p', 40, 'CHECKOUT', 3);
    INSERT INTO x01_workspace_scores VALUES (1, 'match', 'p', 0);
    INSERT INTO x01_workspace_darts VALUES (1, 1, 40, 20, 2, NULL, NULL);
    INSERT INTO classic_sessions VALUES ('older', NULL, 20, 'time', 'time', NULL, 8);
    UPDATE game_history_order SET last_position=8 WHERE domain='classic';
    UPDATE game_history_order SET last_position=120000 WHERE domain='standard';
    UPDATE classic_workspace SET input_revision=3;
  `);
  const [review] = JSON.parse(fixtures.practiceReview).state.practice.history;
  db.prepare("INSERT INTO players (id, name, created_at) VALUES (?, 'Synthetic review player', ?)")
    .run(review.winnerPlayerId, review.createdAt);
  db.exec('UPDATE practice_format SET payload_version = 2');
  db.prepare("INSERT INTO practice_sessions (id, mode, rules_revision, created_at, status, next_ordinal) VALUES (?, ?, ?, ?, 'active', ?)")
    .run(review.id, review.mode, review.rulesRevision, review.createdAt, review.nextOrdinal);
  db.prepare('INSERT INTO practice_participants VALUES (?, ?, 0)').run(review.id, review.winnerPlayerId);
  const attempt = db.prepare("INSERT INTO practice_attempts (session_id, ordinal, player_id, intended_target, kind, outcome) VALUES (?, ?, ?, ?, 'reported-outcome', ?)");
  for (const { ordinal, playerId, input } of review.attempts) {
    attempt.run(review.id, ordinal, playerId, input.intendedTarget.segment, input.outcome);
  }
  db.prepare("UPDATE practice_sessions SET status='completed', ended_at=?, winner_player_id=?, history_position=120000 WHERE id=?")
    .run(review.endedAt, review.winnerPlayerId, review.id);
  db.prepare('INSERT INTO practice_workspace VALUES (1, ?, 3)').run(review.id);
  const baseline = Math.max(1, db.prepare('SELECT COUNT(*) AS n FROM classic_undo').get().n);
  assert.equal(baseline, 3);
  assert.equal(db.prepare('UPDATE game_revision SET revision = ? WHERE revision = 0').run(baseline).changes, 1);
  assert.deepEqual(db.prepare('SELECT * FROM command_receipts').all(), []);
  const bump = db.prepare('UPDATE game_revision SET revision = revision + 1 WHERE revision = ?');
  const receipt = db.prepare('INSERT INTO command_receipts VALUES (?, ?, ?)');
  const commands = [
    ['player', 'set-hidden', ['p', true], "UPDATE players SET is_hidden=1 WHERE id='p'"],
    ['standard-practice', 'undo-winning', [{ sessionId: review.id, inputRevision: 3 }], String.raw`
      DELETE FROM practice_attempts WHERE session_id='review' AND ordinal=20;
      UPDATE practice_sessions SET status='active', ended_at=NULL, winner_player_id=NULL, history_position=NULL WHERE id='review';
      UPDATE practice_workspace SET input_revision=5 WHERE id=1;`],
    ['classic', 'dart', [{ workspaceId: 'classic', inputRevision: 3, playerId: 'p', dartSlot: 0 }, true, 'new', review.endedAt], String.raw`
      UPDATE game_history_order SET last_position=last_position+1 WHERE domain='classic' AND last_position=8;
      INSERT INTO classic_sessions VALUES ('new', 'classic', 20, 'time', 'time', NULL, 9);
      INSERT INTO classic_undo VALUES ('classic', 6, 'p', '{}', 0, 0);
      UPDATE classic_workspace SET input_revision=6, completed_session_id='new';
      INSERT INTO classic_winning_undo VALUES ('classic', 6, 'new');`],
  ];
  for (const [index, [domain, kind, args, effect]] of commands.entries()) {
    const expected = baseline + index;
    db.exec('BEGIN');
    assert.equal(bump.run(expected).changes, 1);
    receipt.run('command-' + index, JSON.stringify([2, authorityEpoch, domain, kind, expected, args]), expected + 1);
    db.exec(effect);
    db.exec('COMMIT');
  }
  assert.deepEqual(db.prepare('SELECT committed_revision FROM command_receipts ORDER BY committed_revision').all().map(row => row.committed_revision), [4, 5, 6]);
  assert.deepEqual(db.prepare('SELECT history_position FROM classic_sessions ORDER BY history_position').all().map(row => row.history_position), [8, 9]);
  assert.equal(db.prepare('SELECT history_position FROM practice_sessions').get().history_position, null);
  assert.equal(db.prepare('SELECT next_ordinal FROM practice_sessions').get().next_ordinal, review.nextOrdinal);
  assert.equal(db.prepare('SELECT max(ordinal) AS last FROM practice_attempts').get().last, 19);
  assert.equal(db.prepare("UPDATE game_history_order SET last_position=last_position+1 WHERE domain='standard' AND last_position=120000").run().changes, 1);
  attempt.run(review.id, review.nextOrdinal, review.winnerPlayerId, 20, 'hit');
  db.prepare("UPDATE practice_sessions SET status='completed', ended_at=?, winner_player_id=?, history_position=120001, next_ordinal=?")
    .run(review.endedAt, review.winnerPlayerId, review.nextOrdinal + 1);
  assert.equal(db.prepare('SELECT history_position FROM practice_sessions').get().history_position, 120001);
  assert.equal(db.prepare('SELECT input_revision FROM x01_workspace').get().input_revision, 3);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('empty bootstrap and safe-integer bounds leave receipt gaps visible', t => {
  const db = draftDatabase(t);
  const emptyBaseline = Math.max(1, db.prepare('SELECT COUNT(*) AS n FROM classic_undo').get().n);
  assert.equal(emptyBaseline, 1);
  assert.equal(db.prepare('UPDATE game_revision SET revision = ? WHERE revision = 0').run(emptyBaseline).changes, 1);
  assert.deepEqual(db.prepare('SELECT * FROM command_receipts').all(), []);
  const setRevision = db.prepare('UPDATE game_revision SET revision = ?');
  setRevision.run(max);
  assert.throws(() => db.exec('UPDATE game_revision SET revision = revision + 1'), /CHECK/);
  db.prepare("UPDATE game_history_order SET last_position=? WHERE domain='standard'").run(max);
  assert.throws(() => db.exec("UPDATE game_history_order SET last_position=last_position+1 WHERE domain='standard'"), /CHECK/);
  const occupying = db.prepare('INSERT INTO command_receipts VALUES (?, ?, ?)');
  occupying.run('bad-history', 'synthetic receipt outside the proposed horizon', 1);
  occupying.run('last', 'synthetic endpoint without preceding occupancy', max);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM command_receipts WHERE committed_revision <= ?').get(emptyBaseline).n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM command_receipts WHERE committed_revision > ? AND committed_revision <= ?')
    .get(emptyBaseline, max).n < max - emptyBaseline, true);
});

test('isolated v1 recovery rejects unknown operations and imported envelopes', () => {
  const expected = 3;
  const input = prepareIdentity({ commandId: 'wanted', expectedRevision: expected }, 'player', 'set-hidden', ['p', true]);
  // Schema 4 has no field for the durable epoch and cannot distinguish a restored slot.
  assert.equal(receiptState(input, expected, [], false), undefined);
  assert.throws(() => receiptState(input, expected + 1, [], false), /no receipt/);
  assert.throws(() => receiptState(input, expected + 1, [{
    command_id: 'other', committed_revision: expected + 1,
    command_content: JSON.stringify([1, 'player', 'unsupported-operation', expected, []]),
  }], false), /Invalid canonical receipt mutation/);
  assert.throws(() => receiptState(input, expected + 1, [{
    command_id: 'wanted', committed_revision: expected + 1,
    command_content: JSON.stringify([2, authorityEpoch, 'player', 'set-hidden', expected, ['p', true]]),
  }], false), /Invalid canonical receipt envelope/);
});

test('imported receipt horizon and epoch gates keep retry, stale and gap cases disjoint', () => {
  const baseline = 3;
  const cases = [
    { revision: 3, expected: 2, slot: 'vacant', outcome: 'quarantine' },
    { revision: 3, expected: 3, slot: 'vacant', epoch: fenceEpoch, outcome: 'quarantine' },
    { revision: 3, expected: 3, slot: 'vacant', outcome: 'retry' },
    { revision: 4, expected: 3, slot: 'vacant', outcome: 'gap' },
    { revision: 4, expected: 3, slot: 'other-valid-command', outcome: 'stale' },
    { revision: 4, expected: 3, slot: 'matching-command', outcome: 'committed' },
    { revision: 4, expected: 3, slot: 'other-valid-command', sealed: true, outcome: 'quarantine' },
    { revision: 4, expected: 3, slot: 'wrong-epoch-receipt', outcome: 'quarantine' },
    { revision: 3, expected: 4, slot: 'vacant', outcome: 'quarantine' },
    { revision: max, expected: max, slot: 'vacant', outcome: 'quarantine' },
    { revision: max, expected: max - 1, slot: 'matching-command', sealed: true, outcome: 'committed' },
  ];
  for (const { revision, expected, slot, epoch = authorityEpoch, sealed = false, outcome } of cases) {
    // Decision-table proof over coherent snapshots, with only the expected-slot outcomes.
    const scope = epoch === authorityEpoch && expected >= baseline && expected <= revision && expected < max
      && slot !== 'wrong-epoch-receipt' && (!sealed || slot === 'matching-command');
    const decisions = [
      ['quarantine', !scope],
      ['committed', scope && expected < revision && slot === 'matching-command'],
      ['stale', scope && expected < revision && slot === 'other-valid-command'],
      ['gap', scope && expected < revision && slot === 'vacant'],
      ['retry', scope && expected === revision && slot === 'vacant'],
    ];
    assert.deepEqual(decisions.filter(([, selected]) => selected).map(([decision]) => decision), [outcome],
      JSON.stringify({ revision, expected, slot, epoch, sealed }));
  }
});
