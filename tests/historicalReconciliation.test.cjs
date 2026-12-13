const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { fixture } = require('./helpers/sqlite.cjs');
const { inputs, expected } = require('./fixtures/historical-source/staging.cjs');
const dbRoot = '../build/engine-tests/src/database/';
const { verifyHistoricalStage, createVerificationOwner } = require(dbRoot + 'historicalReconciliation/verify.js');
const { reconstruct, integral } = require(dbRoot + 'historicalReconciliation/source.js');
const { createHistoricalStagingOwner } = require(dbRoot + 'historicalImport/staging.js');
const identity = {
  archiveId: '71'.repeat(16), sourceFenceEpoch: '42'.repeat(16), sourceKey: 'darts-tracker-store-v1',
  authorityEpoch: 'ac'.repeat(16), reconciliationId: 'ed'.repeat(16), schemaVersion: 5, codecVersion: 1,
  mappingVersion: 3, importerVersion: 3, framingVersion: 1
};
const sha = () => createHash('sha256');
const bytes = n => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
function sourceDigest(value) {
  return sha().update('DartsTracker/source/1\0').update(bytes(identity.sourceKey.length)).update(identity.sourceKey, 'utf16le')
    .update(Buffer.of(Number(value !== null))).update(bytes(value?.length ?? 0)).update(value ?? '', 'utf16le').digest('hex');
}
async function stage(t, value) {
  const file = fixture(t);
  const stage = createHistoricalStagingOwner({ open: async () => file.open(), createSha256: sha, preflight() { }, yieldBetweenBatches: async () => { } });
  const report = await stage.stage(async () => value, { archiveId: identity.archiveId, fenceEpoch: identity.sourceFenceEpoch });
  return { file, request: { owner: createVerificationOwner(file.path, identity.authorityEpoch), expected: { ...identity, sourceDigest: sourceDigest(value) }, report: JSON.parse(JSON.stringify(report)) } };
}
const tables = ('players x01_matches x01_match_players game_revision command_receipts x01_legs x01_visits x01_visit_darts ' +
  'x01_workspace x01_workspace_scores x01_workspace_darts classic_sessions classic_results classic_workspace classic_workspace_players ' +
  'classic_undo practice_format practice_sessions practice_participants practice_attempts practice_workspace historical_source_node ' +
  'historical_item historical_binding historical_field_decision game_history_order classic_winning_undo').split(' ');
function testDigest(db) {
  const h = sha().update('DartsTracker/stage/1\0');
  const append = data => {
    const b = Buffer.from(JSON.stringify(data), 'utf16le');
    h.update(bytes(b.length)).update(b);
  };
  for (const table of tables) {
    const columns = db.prepare('PRAGMA table_info(' + table + ')').all();
    const order = columns.filter(c => c.pk).sort((a, b) => a.pk - b.pk).map(c => c.name).join(',');
    const rows = db.prepare('SELECT * FROM ' + table + ' ORDER BY ' + order).all();
    append([table, columns.map(c => c.name), rows.length]);
    for (const r of rows) append(Object.values(r).map(v => v instanceof Uint8Array ? ['blob', Buffer.from(v).toString('hex')] : v));
  }
  return h.digest('hex');
}
// Privileged fixture writer replaces the seal guard on a disposable file and restores its exact definition.
function reseal(db, request) {
  const sql = db.prepare("SELECT sql FROM sqlite_schema WHERE name='historical_stage_guard_progress'").get().sql;
  const digest = testDigest(db);
  db.exec('DROP TRIGGER historical_stage_guard_progress');
  db.prepare('UPDATE historical_stage_progress SET candidate_digest=?').run(Buffer.from(digest, 'hex'));
  db.exec(sql);
  request.report.stagingDigest = digest;
  return digest;
}

test('reconciliation grammar keeps lexical bounds, siblings and decoded duplicate identities', () => {
  const s = ' {"weird":[false,null,"\\uD800",-0,1e-400],"i\\u0064":"a","id":"b"} ';
  const ns = reconstruct(s);
  assert.deepEqual(ns.slice(-2).map(n => [n.id, n.parent, n.sibling, n.name, n.occurrence, s.slice(n.keyStart, n.keyEnd)]),
    [[7, 0, 1, 'id', 0, '"i\\u0064"'], [8, 0, 2, 'id', 1, '"id"']]);
  assert.equal(Object.is(integral('-0'), -0), true);
  for (const wrong of ['9007199254740993', '4.0000000000000001', '1e-400']) assert.equal(integral(wrong), undefined);
  assert.equal(integral('90071992547409910e-1'), Number.MAX_SAFE_INTEGER);
  assert.equal(integral('0e' + '9'.repeat(65534)), 0);
  for (const [source, offset] of [['[0,]', 3], ['1e+', 3], ['"\\u0z00"', 4], [' '.repeat(4194305), 4194304], ['['.repeat(129), 128]]) {
    assert.throws(() => reconstruct(source), { offset });
  }
});
const blockerCodes = {
  empty: ['syntax'], whitespace: ['syntax'], malformed: ['syntax'], bom: ['syntax'], oversized: ['interpretation-limit'],
  jsonNull: ['envelope-uninspectable'], emptyObject: ['envelope-uninspectable'], nullState: ['envelope-uninspectable'],
  flatState: ['envelope-uninspectable'], futureEnvelope: ['envelope-uninspectable'], numericLexemes: ['envelope-uninspectable'],
  duplicateMembers: ['envelope-uninspectable'], conflictingCopies: ['x01-editable-state-unresolved'],
  committedMatchFinish: ['x01-editable-state-unresolved'], classicAmbiguousUndo: ['classic-editable-state-unresolved', 'classic-undo-suffix-incomplete'],
  practiceReviewConflict: ['practice-editable-state-unresolved'], practiceInvalidV1: ['practice-editable-state-unresolved'],
  practiceFuture: ['practice-unsupported-payload'], practiceFutureRules: ['practice-editable-state-unresolved'],
  unicodeAndUnknown: ['envelope-members-unresolved', 'state-members-unresolved'], classicSuffix: ['classic-undo-suffix-incomplete'],
  malformedPrecision: ['practice-unsupported-payload'],
};
for (const [name, value] of Object.entries(inputs)) {
  test('independent reconciliation of ' + name, async t => {
    const { file, request } = await stage(t, value);
    const before = sha().update(readFileSync(file.path)).digest('hex');
    const r = await verifyHistoricalStage(request);
    const [mode, p, x, c, s, tokens] = expected[name];
    assert.equal(r.outcome, ['blocked', 'uninspectable'].includes(mode) ? 'verified-blocked' : 'eligible-for-review', JSON.stringify(r));
    assert.deepEqual(r.blockers.map(b => b.code).sort(), blockerCodes[name] ?? []);
    assert.deepEqual([r.counts.players, r.counts.x01_matches, r.counts.classic_sessions, r.counts.practice_sessions], [p, x, c, s]);
    assert.equal(['x01', 'classic', 'practice'].map(k => Number(Object.hasOwn(r.workspaceTokens, k))).join(''), tokens);
    assert.equal(r.sourceDigest, sourceDigest(value));
    assert.equal(r.reopened, true);
    assert.equal(r.receipts, 0);
    assert.equal(sha().update(readFileSync(file.path)).digest('hex'), before);
    if (name === 'missing') {
      // Independent empty 005 schema, pristine metadata, revision 1 and no historical rows.
      assert.equal(r.sourceDigest, '9680ca87a10f8ccdd3a91c7f7742d448326614c7cc1bdc85672a32f71df711af');
      assert.equal(r.stageDigest, '3650d9c462aea04e79cfc78d0edbe112aaba8a5eb6d68fc4317535267ea13a8a');
      assert.equal(r.manifestDigest, '4e4afd5e674bfe5ad4f0866dc858d0042a7418f8fe34e6f32027c1878598f887');
      assert.equal(r.eligibility.threeDartAverage, null);
    }
    if (name === 'mixed') {
      assert.deepEqual([r.bootstrap.baseline, r.bootstrap.floor, r.bootstrap.playableFrames, r.firstFutureRevision], [3, 3, 3, 4]);
      assert.deepEqual(r.historyPositions, { classic: 2, standard: 2 });
      assert.equal(r.counts.x01_visits, 1);
      assert.deepEqual([r.statistics.x01.creditedPoints, r.statistics.x01.knownDarts, r.statistics.x01.modernFinishes], [40, 1, 1]);
      assert.deepEqual([r.statistics.classic.undoMisses, r.statistics.classic.undoHits], [2, 1]);
      assert.deepEqual([r.statistics.standard.sourceAttempts, r.statistics.standard.replayed, r.statistics.standard.detailed, r.statistics.standard.hits], [23, 21, 0, 21]);
      const db = new DatabaseSync(file.path, { readOnly: true });
      try { assert.equal(testDigest(db), r.stageDigest); } finally { db.close(); }
    }
    if (name === 'v1PaddedVisitTotals') {
      assert.deepEqual([r.statistics.x01.creditedPoints, r.statistics.x01.knownDarts, r.statistics.x01.landings, r.statistics.x01.legacyFinishes], [301, 0, 0, 1]);
    }
  });
}
const mutations = [
  ["INSERT INTO x01_visits VALUES ('match','leg','invented',1,'a',40,40,0,0,1,1,'2024-02-01T12:00:00.000Z')", 'unexpected-row-x01_visits'],
  ["DELETE FROM classic_winning_undo", 'missing-row-classic_winning_undo'],
  ["UPDATE practice_attempts SET ordinal=25 WHERE ordinal=20; UPDATE practice_sessions SET evidence_revision=evidence_revision-1 WHERE id='review'", 'unexpected-row-practice_attempts'],
  ["UPDATE practice_attempts SET kind='detailed',outcome=NULL,source='dartboard',landing_kind='miss' WHERE ordinal=1; UPDATE practice_sessions SET evidence_revision=evidence_revision-1 WHERE id='review'", 'unexpected-row-practice_attempts'],
  ["UPDATE classic_results SET best_streak=0 WHERE player_id='a'", 'unexpected-row-classic_results'],
  ["UPDATE x01_match_players SET position=2 WHERE match_id='archived-match' AND player_id='b'", 'unexpected-row-x01_match_players'],
  ["UPDATE players SET name='Synthetic replacement' WHERE id='a'", 'unexpected-row-players'],
  ["UPDATE historical_field_decision SET rule_code=14 WHERE item_node=0 AND field_code=2", 'unexpected-row-historical_field_decision'],
  ["UPDATE historical_binding SET target_key=x'5b0031005d00' WHERE target='players' AND node_id=(SELECT min(node_id) FROM historical_binding WHERE target='players')", 'unexpected-row-historical_binding'],
  ["UPDATE historical_source_node SET value_start=value_start+1 WHERE node_id=0", 'source-occurrence'],
  ["UPDATE classic_undo SET dart_slot=2 WHERE input_revision=1", 'unexpected-row-classic_undo'],
  ["UPDATE game_history_order SET last_position=7 WHERE domain='classic'", 'unexpected-row-game_history_order'],
  ["UPDATE x01_workspace SET input_revision=2", 'unexpected-row-x01_workspace'],
  ["UPDATE x01_visit_darts SET segment=10 WHERE score=40", 'unexpected-row-x01_visit_darts'],
  ["UPDATE historical_item SET disposition='compatibility' WHERE kind='player'", 'unexpected-row-historical_item'],
];
for (const [sql, reason] of mutations) test('self-consistent candidate fails on ' + reason, async t => {
  const { file, request } = await stage(t, inputs.mixed);
  const db = file.open().native;
  db.exec(sql);
  const newDigest = reseal(db, request);
  assert.equal(testDigest(db), newDigest);
  const r = await verifyHistoricalStage(request);
  assert.equal(r.reason, reason, JSON.stringify(r));
});
test('verification detects independent commit across a pinned WAL snapshot', async t => {
  const { file, request } = await stage(t, inputs.mixed);
  const writer = file.open().native;
  request.checkpoint = phase => { if (phase === 'parsed') writer.exec("UPDATE players SET name='changed' WHERE id='a'"); };
  assert.equal((await verifyHistoricalStage(request)).reason, 'concurrent-write');
});
test('verification refuses interrupted reads and independently supplied identity changes', async t => {
  const { request } = await stage(t, inputs.mixed);
  for (const [key, value] of Object.entries({
    archiveId: 'ff'.repeat(16), sourceFenceEpoch: 'ff'.repeat(16), sourceKey: 'other', mappingVersion: 1,
    sourceDigest: 'ff'.repeat(32), stageDigest: 'ff'.repeat(32), authorityEpoch: '7e'.repeat(16), reconciliationId: 'invalid', framingVersion: 2
  })) {
    assert.equal((await verifyHistoricalStage({ ...request, expected: { ...request.expected, [key]: value } })).outcome, 'refused');
  }
  const controller = new AbortController();
  assert.equal((await verifyHistoricalStage({ ...request, signal: controller.signal, checkpoint: () => controller.abort() })).reason, 'interrupted');
});

test('score-only chronology refuses the former importer credit after reaching one remaining', async t => {
  const envelope = JSON.parse(inputs.v1);
  envelope.state.matches[0].legs[0].visits[0].scores = [39, 1];
  const { request } = await stage(t, JSON.stringify(envelope));
  const fact = request.report.compatibility.find(c => c.kind === 'x01-aggregate').visits[0];
  assert.equal(fact.total, undefined);
  assert.equal(fact.checkout, undefined);
  Object.assign(fact, { total: 40, checkout: 'legacy-reported' });
  Object.assign(fact.eligibility, { creditedScore: true, legacyCheckout: true });
  assert.equal((await verifyHistoricalStage(request)).reason, 'report-compatibility');
});

test('unpublished ownership refuses missing guards, extra schema, damaged chunks, raw TEXT and receipts', async t => {
  for (const [sql, reason] of [
    ['DROP TABLE historical_stage_progress', 'schema-objects'],
    ['DROP TRIGGER historical_stage_reserve_once', 'schema-objects'],
    ['CREATE TABLE extraneous(v)', 'schema-objects'],
    ["UPDATE players SET name=CAST(x'ff' AS TEXT) WHERE id='a'", 'storage-players.name'],
    ['DELETE FROM historical_archive_chunk', 'source-digest'],
    ['UPDATE historical_archive_chunk SET chunk_index=1', 'source-chunk'],
    ['UPDATE historical_archive SET code_units=code_units+1', 'source-chunk'],
    ["INSERT INTO command_receipts VALUES('synthetic','synthetic',1)", 'unexpected-command_receipts'],
  ]) {
    const { file, request } = await stage(t, inputs.mixed);
    file.open().native.exec(sql);
    const r = await verifyHistoricalStage(request);
    assert.equal(r.reason, reason, sql + ' ' + JSON.stringify(r));
  }
});

test('forged progress identity, cursor and seal fail with the original definitions present', async t => {
  for (const [change, reason] of [
    ['cursor=cursor+1', 'final-cursor'], ['candidate_digest=NULL', 'candidate-seal'],
    ['candidate_digest=zeroblob(32)', 'candidate-seal'], ['mapping=1', 'reservation-identity'],
  ]) {
    const { file, request } = await stage(t, inputs.mixed);
    const db = file.open().native;
    const ddl = db.prepare("SELECT sql FROM sqlite_schema WHERE name='historical_stage_guard_progress'").get().sql;
    db.exec('DROP TRIGGER historical_stage_guard_progress');
    db.exec('UPDATE historical_stage_progress SET ' + change);
    db.exec(ddl);
    assert.equal((await verifyHistoricalStage(request)).reason, reason);
  }
});

test('authority guard refuses an existing manifest or pointer without publishing either', () => {
  const { inspectUnpublished } = require(dbRoot + 'historicalReconciliation/snapshot.js');
  for (const name of ['historical_authority', 'historical_import_manifest']) {
    const db = new DatabaseSync(':memory:');
    try {
      // Read-only SQL projections model a preexisting row for the authority guard in isolation.
      for (const table of ['historical_authority', 'historical_import_manifest', 'command_receipts'])
        db.exec('CREATE VIEW ' + table + ' AS SELECT 1 AS present WHERE ' + Number(name === table));
      assert.throws(() => inspectUnpublished(db), { code: 'unexpected-' + name });
    } finally { db.close(); }
  }
});
test('file substitution during verification is detected or prevented by the host', async t => {
  const { file, request } = await stage(t, inputs.mixed);
  const { copyFileSync, renameSync } = require('node:fs');
  const replacement = file.path + '.copy';
  copyFileSync(file.path, replacement);
  let denied = false;
  let attempted = false;
  request.checkpoint = phase => {
    if (phase !== 'parsed' || attempted) return;
    attempted = true;
    try { renameSync(replacement, file.path); }
    catch (e) {
      if (!['EBUSY', 'EACCES', 'EPERM'].includes(e.code)) throw e;
      denied = true;
    }
  };
  const r = await verifyHistoricalStage(request);
  assert.ok(attempted);
  if (denied) assert.equal(r.outcome, 'eligible-for-review'); else assert.equal(r.reason, 'file-changed');
});
test('a duplicate escaped identity cannot promote a competing player or conceal an attempt ordinal', async t => {
  const p = '{"id":"unique","name":"test","createdAt":"2024-01-01T00:00:00Z"}';
  const value = '{"version":4,"state":{"players":[' + p + ',' + p.replace('"unique"', '"other","\\u0069d":"unique"') + ']}}';
  const { request } = await stage(t, value);
  const r = await verifyHistoricalStage(request);
  assert.equal(r.outcome, 'eligible-for-review');
  assert.equal(r.counts.players, 0);
  const standard = inputs.practiceV2.replace('"ordinal":3', '"ordinal":99,"\\u006frdinal":1');
  const ambiguous = await stage(t, standard);
  const checked = await verifyHistoricalStage(ambiguous.request);
  assert.equal(checked.outcome, 'verified-blocked');
  assert.equal(checked.statistics.standard.replayed, 0);
});
test('overlong escape spelling cannot hide a decoded competing identity', async t => {
  const name = 'a'.repeat(11000);
  const token = '\\u0061'.repeat(11000);
  const player = id => '{"id":"' + id + '","name":"Synthetic","createdAt":"2024-01-01T00:00:00Z"}';
  const source = '{"version":4,"state":{"players":[' + player(name) + ',' + player(token) + ']}}';
  const { file, request } = await stage(t, source);
  assert.equal(file.open().native.prepare('SELECT count(*) n FROM players').get().n, 0);
  const r = await verifyHistoricalStage(request);
  assert.equal(r.outcome, 'eligible-for-review');
  assert.equal(r.itemCounts.player.compatibility, 2);
});

test('three editable manual darts preserve the untouched visit history', async t => {
  const value = JSON.parse(inputs.manualCheckout);
  const checkpoint = value.state.currentLegState;
  checkpoint.turnDarts = [1, 2, 3].map(score => ({ score, segment: score, multiplier: 1 }));
  checkpoint.scoresByPlayer.a = 34;
  checkpoint.turnStatus = 'IN_PROGRESS';
  const { request } = await stage(t, JSON.stringify(value));
  const r = await verifyHistoricalStage(request);
  assert.equal(r.outcome, 'eligible-for-review');
  assert.equal(r.counts.x01_workspace_darts, 3);
  assert.equal(r.counts.x01_visits, 0);
});

test('all 500 Classic frames produce the inclusive floor independently of the allocator', async t => {
  const data = JSON.parse(inputs.classic25);
  const state = data.state;
  const player = state.players[0].id;
  const checkpoint = n => ({ ...state.aroundTheClockStatesByPlayer[player], dartsThrown: n });
  state.aroundTheClockPlayerIds = [player];
  state.aroundTheClockUndoStack = Array.from({ length: 500 }, (_, n) => ({
    statesByPlayer: { [player]: checkpoint(n) },
    currentPlayerIndex: 0, dartInTurn: n % 3, sessionsLength: 0
  }));
  state.aroundTheClockStatesByPlayer = { [player]: checkpoint(500) };
  state.aroundTheClockDartInTurn = 2;
  const { request } = await stage(t, JSON.stringify(data));
  const r = await verifyHistoricalStage(request);
  assert.equal(r.outcome, 'eligible-for-review', JSON.stringify(r.reason));
  assert.deepEqual(r.bootstrap, { baseline: 500, floor: 500, playableFrames: 500 });
  assert.equal(r.historyPositions.classic, 0);
  assert.equal(r.firstFutureRevision, 501);
  assert.equal(r.statistics.classic.undoMisses, 500);
});

test('oversized composite bindings keep the affected player in compatibility while admitting its neighbour', async t => {
  const data = JSON.parse(inputs.v4);
  data.state = { players: data.state.players };
  data.state.players[0].id = 'p'.repeat(32768);
  const { request } = await stage(t, JSON.stringify(data));
  const r = await verifyHistoricalStage(request);
  assert.equal(r.outcome, 'eligible-for-review');
  assert.equal(r.counts.players, 1);
  assert.equal(r.compatibility.length, 1);
});

test('reconciliation blocks malformed Classic workspace indicators and still verifies the sealed snapshot', async t => {
  const samples = [
    ['cursor without a roster', { version: 4, state: { aroundTheClockCurrentPlayerIndex: null } }],
    ['malformed Undo of a saved workspace', JSON.parse(inputs.classic25)],
    ['malformed winner of a saved workspace', JSON.parse(inputs.classic25)]
  ];
  samples[1][1].state.aroundTheClockUndoStack = null;
  samples[2][1].state.aroundTheClockWinnerPlayerId = '\\'.repeat(32768);
  for (const [name, value] of samples) {
    const { request } = await stage(t, JSON.stringify(value));
    const r = await verifyHistoricalStage(request);
    assert.equal(r.outcome, 'verified-blocked', name + ' ' + JSON.stringify(r));
    assert.deepEqual(r.blockers.map(b => b.code), ['classic-editable-state-unresolved'], name);
    assert.equal(r.counts.classic_workspace, 0, name);
  }
});

test('signed-zero score is exact source evidence and restores as SQLite integer zero', async t => {
  const value = inputs.manualCheckout.replace('"scoresByPlayer":{"a":0,', '"scoresByPlayer":{"a":-0,');
  assert.notEqual(value, inputs.manualCheckout);
  const { request } = await stage(t, value);
  const r = await verifyHistoricalStage(request);
  assert.equal(r.outcome, 'eligible-for-review', JSON.stringify(r));
  assert.equal(r.counts.x01_workspace, 1);
  assert.equal(r.sourceDigest, sourceDigest(value));
});

test('verification requires a genuine owner and releases it after interrupted or failed reads', async t => {
  const { request } = await stage(t, inputs.mixed);
  const fakeOwner = { read: async () => ({ outcome: 'eligible-for-review' }) };
  assert.equal((await verifyHistoricalStage({ ...request, owner: fakeOwner })).reason, 'owner-invalid');
  const pending = verifyHistoricalStage(request);
  assert.equal((await verifyHistoricalStage(request)).reason, 'owner-busy');
  assert.equal((await pending).outcome, 'eligible-for-review');

  const controller = new AbortController();
  controller.abort();
  const interrupted = await verifyHistoricalStage({ ...request, signal: controller.signal, checkpoint: () => assert.fail() });
  assert.equal(interrupted.reason, 'interrupted');
  const failed = await verifyHistoricalStage({ ...request, checkpoint(phase) {
    if (phase === 'reopen') throw new Error('synthetic observer failure');
  } });
  assert.equal(failed.reason, 'read-failure');
  assert.equal((await verifyHistoricalStage(request)).outcome, 'eligible-for-review');

  const revoked = await verifyHistoricalStage({ ...request, checkpoint(phase) {
    if (phase === 'reopen') request.owner.dispose();
  } });
  assert.equal(revoked.reason, 'owner-disposed');
  assert.equal((await verifyHistoricalStage(request)).reason, 'owner-disposed');
});

test('unsupported and oversized Standard spellings still compete for an attempt ordinal', async t => {
  const overlongOne = '1e+' + '0'.repeat(65536);
  const value = inputs.practiceV2.replace('"ordinal":3', '"ordinal":' + overlongOne);
  assert.notEqual(value, inputs.practiceV2);
  const { request } = await stage(t, value);
  const prefix = request.report.compatibility.find(c => c.kind === 'standard-replay-prefix');
  assert.equal(prefix.coverage.classified, 0);
  const r = await verifyHistoricalStage(request);
  assert.equal(r.outcome, 'verified-blocked', JSON.stringify(r));
  assert.equal(r.statistics.standard.replayed, 0);
  assert.deepEqual(r.blockers.map(b => b.code), ['practice-editable-state-unresolved']);
});

test('wide Standard ordinal lexemes distinguish exact collisions from rounded lookalikes', async t => {
  const zeros = '0'.repeat(160000);
  const cases = [
    ['0.' + zeros + '1e160001', 0],
    ['1.' + zeros + '1', 1],
  ];
  for (const [ordinal, replayed] of cases) {
    const value = inputs.practiceV2.replace('"ordinal":3', '"ordinal":' + ordinal);
    const { request } = await stage(t, value);
    const r = await verifyHistoricalStage(request);
    assert.equal(r.outcome, 'verified-blocked', JSON.stringify(r));
    assert.equal(r.statistics.standard.replayed, replayed);
    assert.equal(r.counts.practice_workspace, 0);
  }
});

test('score-only terminal prefix retains attempted evidence without checkout credit', async t => {
  const envelope = JSON.parse(inputs.v1);
  envelope.state.matches[0].legs[0].visits[0].scores = [39, 1];
  const { request } = await stage(t, JSON.stringify(envelope));
  const projection = request.report.compatibility.find(c => c.kind === 'x01-aggregate');
  assert.deepEqual(projection.visits[0], {
    source: projection.visits[0].source, observedDarts: 2,
    eligibility: { creditedScore: false, dartCount: true, landings: false, legacyCheckout: false, doubleOut: false }
  });
  const r = await verifyHistoricalStage(request);
  assert.equal(r.outcome, 'eligible-for-review', JSON.stringify(r));
  const x01 = r.statistics.x01;
  assert.deepEqual([x01.creditedPoints, x01.legacyFinishes, x01.attemptedPoints, x01.knownDarts, x01.landings], [0, 0, 40, 2, 0]);
  assert.equal(r.eligibility.threeDartAverage, null);
});

test('verification detects a commit made during the reopened snapshot', async t => {
  const { file, request } = await stage(t, inputs.mixed);
  const writer = file.open().native;
  const result = await verifyHistoricalStage({ ...request, checkpoint(phase) {
    if (phase === 'reopen') writer.exec("UPDATE players SET name='changed after reopen' WHERE id='a'");
  } });
  assert.equal(result.reason, 'concurrent-write');
});

test('score-only terminal boundaries preserve a legal reported finish and reject a dart after zero', async t => {
  for (const [scores, credited, finishes] of [[[38, 2], 40, 1], [[40, 0], 0, 0]]) {
    const envelope = JSON.parse(inputs.v1);
    envelope.state.matches[0].legs[0].visits[0].scores = scores;
    const { request } = await stage(t, JSON.stringify(envelope));
    const r = await verifyHistoricalStage(request);
    assert.equal(r.outcome, 'eligible-for-review', JSON.stringify(r));
    const x = r.statistics.x01;
    assert.deepEqual([x.creditedPoints, x.legacyFinishes, x.modernFinishes, x.attemptedPoints, x.knownDarts, x.landings],
      [credited, finishes, 0, 40, 2, 0]);
  }
});

test('score-only bust evidence distinguishes a terminal last dart from an earlier overshoot', async t => {
  for (const [scores, creditedVisits] of [[[38, 3], 1], [[42, 1], 0]]) {
    const envelope = JSON.parse(inputs.v1);
    const visit = envelope.state.matches[0].legs[0].visits[0];
    const attempted = scores[0] + scores[1];
    Object.assign(visit, { scores, totalScore: attempted, remainingBefore: 40, remainingAfter: 40, isBust: true, isCheckout: false });
    const { request } = await stage(t, JSON.stringify(envelope));
    const result = await verifyHistoricalStage(request);
    assert.equal(result.outcome, 'eligible-for-review', JSON.stringify(result));
    const x01 = result.statistics.x01;
    assert.deepEqual([x01.creditedVisits, x01.creditedPoints, x01.attemptedPoints, x01.knownDarts, x01.landings, x01.legacyFinishes],
      [creditedVisits, 0, attempted, 2, 0, 0]);
  }
});

test('exact typed-token boundary and its first excess both block a dependent Manual workspace', async t => {
  const play = JSON.parse(inputs.manualCheckout);
  for (const tail of ['aa', 'aaa']) {
    const id = 'a'.repeat(10922) + tail;
    const source = JSON.stringify(play, (_key, value) => value === 'a' ? id : value)
      .replaceAll('"a":', '"' + id + '":');
    const match = '{"id":"' + '\\u0061'.repeat(10922) + tail + '","name":null}';
    const duplicate = source.replace('"players":[', '"players":[' + match + ',');
    const { request } = await stage(t, duplicate);
    const r = await verifyHistoricalStage(request);
    assert.equal(r.outcome, 'verified-blocked', JSON.stringify(r));
    assert.deepEqual(r.blockers.map(b => b.code), ['x01-editable-state-unresolved']);
    assert.equal(r.counts.players, 1);
    assert.equal(r.counts.x01_workspace, 0);
  }
});

test('v3 refuses to resume a sealed v2 reservation before changing stage bytes', async t => {
  const { file, request } = await stage(t, null);
  const db = file.open().native;
  const guard = db.prepare("SELECT sql FROM sqlite_schema WHERE name='historical_stage_guard_progress'").get().sql;
  db.exec('DROP TRIGGER historical_stage_guard_progress; UPDATE historical_stage_progress SET mapping=2, importer=2; ' + guard);
  const previous = db.prepare('SELECT * FROM historical_stage_progress').get();
  const before = sha().update(readFileSync(file.path)).digest('hex');
  const importer = createHistoricalStagingOwner({ open: async () => file.open(), createSha256: sha, preflight() {}, yieldBetweenBatches: async () => {} });
  await assert.rejects(importer.stage(async () => null, { archiveId: identity.archiveId, fenceEpoch: identity.sourceFenceEpoch }),
    /Historical staging reservation mismatch/);
  assert.deepEqual(db.prepare('SELECT * FROM historical_stage_progress').get(), previous);
  assert.equal(sha().update(readFileSync(file.path)).digest('hex'), before);
  assert.equal((await verifyHistoricalStage(request)).reason, 'reservation-identity');
  const historical = { ...request, expected: { ...request.expected, mappingVersion: 2, importerVersion: 2 },
    report: { ...request.report, mappingVersion: 2, importerVersion: 2 } };
  const verifiedV2 = await verifyHistoricalStage(historical);
  assert.equal(verifiedV2.outcome, 'eligible-for-review');
  assert.equal(verifiedV2.manifestDigest, '3d6f9eac5276a3232a22d53356c44f31f370e0d62e5299382e19f10f4c6be854');
  assert.equal((await verifyHistoricalStage({ ...historical, expected: { ...historical.expected, importerVersion: 3 } })).reason, 'expected-version');
});
