const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const { fixture } = require('./helpers/sqlite.cjs');
const { inputs } = require('./fixtures/historical-source/staging.cjs');
const base = '../build/engine-tests/src/database/';
const { createDatabaseOwner } = require(base + 'databaseOwner.js');
const { createHistoricalStagingOwner } = require(base + 'historicalImport/staging.js');
const { indexSource, exactInteger } = require(base + 'historicalImport/sourceIndex.js');
const { HistoricalMapping, MappingLimitError } = require(base + 'historicalImport/mappingEvidence.js');
const { captureSource, openCapture } = require(base + 'historicalImport/sourceCapture.js');
const { stageDigest } = require(base + 'historicalImport/stageDigest.js');

const identity = { archiveId: '3a'.repeat(16), fenceEpoch: '5b'.repeat(16) };
const crypto = () => createHash('sha256');
const iso = '2024-02-01T12:00:00.000Z';
const reader = value => async () => value;
const importInto = (file, open = async () => file.open()) => createHistoricalStagingOwner({
  open, createSha256: crypto, preflight() {}, yieldBetweenBatches: async () => {},
});
const scalar = (db, sql) => Object.values(db.prepare(sql).get())[0];
const captureOf = name => JSON.parse(inputs[name]);
const normalized = (db, table) => scalar(db, 'SELECT count(*) FROM ' + table);

test('independent generated JSON and malformed mutations agree with JSON.parse and preserve source ranges', () => {
  let random = 0x8c1e2fb3;
  const pick = max => {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    return random % max;
  };
  const keys = ['ascii', '__proto__', 'constructor', '\0null', '\ud800', '🎯', 'a"b', '\r\n'];
  const leaf = [null, true, false, 0, -10, 0.123, 1e29, ...keys];
  function sample(depth) {
    if (depth <= 0 || pick(3) === 0) return leaf[pick(leaf.length)];
    if (pick(2) === 0) return Array.from({ length: pick(5) }, () => sample(depth - 1));
    return Object.fromEntries(Array.from({ length: pick(5) }, (_, i) => [keys[(pick(keys.length) + i) % keys.length], sample(depth - 1)]));
  }
  function compare(index, text, node, value) {
    const expectedKind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    assert.equal(node.kind, expectedKind);
    assert.deepEqual(JSON.parse(text.substring(node.valueStart, node.valueEnd)), value);
    if (value === null || typeof value !== 'object') return;
    const children = index.entries(node);
    assert.equal(children.length, Object.keys(value).length);
    children.forEach((child, position) => {
      assert.equal(child.parent, node.id);
      assert.equal(child.sibling, position);
      if (Array.isArray(value)) {
        assert.equal(child.keyStart, null);
        compare(index, text, child, value[position]);
      } else {
        const key = Object.keys(value)[position];
        assert.equal(child.occurrence, 0);
        assert.equal(JSON.parse(text.substring(child.keyStart, child.keyEnd)), key);
        compare(index, text, child, value[key]);
      }
    });
  }
  for (let i = 0; i < 300; i++) {
    const value = sample(6);
    const valid = ' \r\n' + JSON.stringify(value, null, pick(3)) + ' \t';
    const index = indexSource(valid);
    compare(index, valid, index.nodes[0], value);
    for (const invalid of [valid + '{}', '[' + valid + ',]', '{"k":' + valid]) {
      assert.throws(() => JSON.parse(invalid));
      assert.throws(() => indexSource(invalid), { reason: 'syntax' });
    }
  }
  for (const invalid of ['1e', '01', '-.1', '+1', '1.', '00.1', '"\\x01"', '"\x01"', '"\\uG234"']) {
    assert.throws(() => indexSource(invalid), { reason: 'syntax' });
  }
  const aliases = indexSource('{"a":[],"\\u0061":{},"a":false,"__proto__":{"x":null},"\\u005f_proto__":0}');
  assert.deepEqual(aliases.entries(aliases.nodes[0]).map(({ name, occurrence }) => [name, occurrence]),
    [['a', 0], ['a', 1], ['a', 2], ['__proto__', 0], ['__proto__', 1]]);
  assert.equal(exactInteger('9007199254740993'), undefined);
  assert.equal(exactInteger('9007199254740991.0000000001'), undefined);
  assert.equal(exactInteger('12e-10000000000000'), undefined);
  assert.equal(exactInteger('0.12e2'), 12);
  assert.equal(Object.is(exactInteger('-0e99999'), -0), true);
});

test('source framing catches inconsistent headers and substituted chunks while keeping capture identity separate', async () => {
  const text = '\uFEFF \r\n\0\ud800\\ud800' + '.'.repeat(32760) + '\u{1f3af}';
  const first = await captureSource(reader(text), identity, crypto);
  const second = await captureSource(reader(text), { archiveId: '1b'.repeat(16), fenceEpoch: '2c'.repeat(16) }, crypto);
  assert.notEqual(first.archiveId, second.archiveId);
  assert.deepEqual(first.sourceDigest, second.sourceDigest);
  const chunks = first.chunks.map((payload, index) => ({ index, payload }));
  assert.equal(await openCapture(first, chunks, crypto), text);
  assert.deepEqual(Buffer.concat(first.chunks), Buffer.from(text, 'utf16le'));
  for (const header of [{ ...first, codeUnits: 0 }, { ...first, present: 0 }, { ...first, sourceDigest: Buffer.alloc(32) }]) {
    await assert.rejects(openCapture(header, chunks, crypto), { reason: 'archive' });
  }
  const bad = Buffer.from(chunks[0].payload);
  bad[0] ^= 1;
  await assert.rejects(openCapture(first, [{ index: 0, payload: bad }, ...chunks.slice(1)], crypto), { reason: 'archive' });
});

test('duplicate decoded member identities also reserve the keys named by another row', async t => {
  const file = fixture(t);
  const save = inputs.manualCheckout.replace('"id":"b"', '"id":"b","\\u0069d":"a"');
  assert.notEqual(save, inputs.manualCheckout);
  const candidate = await importInto(file).stage(reader(save), identity);
  const db = file.open().native;
  assert.equal(normalized(db, 'players'), 0);
  assert.equal(normalized(db, 'x01_workspace'), 0);
  assert.ok(candidate.blockers.some(blocker => blocker.code === 'x01-editable-state-unresolved'));

  const practice = captureOf('practiceV2');
  const attempts = practice.state.practice.current.attempts;
  const lexical = JSON.stringify(practice).replace('"ordinal":' + attempts[1].ordinal, '"ordinal":' +
    attempts[1].ordinal + ',"ord\\u0069nal":' + attempts[0].ordinal);
  const altered = await importInto(fixture(t)).stage(reader(lexical), identity);
  const prefix = altered.compatibility.find(record => record.kind === 'standard-replay-prefix');
  assert.deepEqual(prefix.coverage, { source: attempts.length, classified: 0, excluded: attempts.length });
  assert.ok(altered.blockers.some(blocker => blocker.code === 'practice-editable-state-unresolved'));
});

test('binding length capacity retains scoped compatibility and exact unrelated rows', async t => {
  const file = fixture(t);
  const source = { version: 4, state: { players: [
    { id: 'x'.repeat(33_000), name: 'Long synthetic ID', createdAt: iso },
    { id: 'short', name: 'Short synthetic ID', createdAt: iso },
  ] } };
  const result = await importInto(file).stage(reader(JSON.stringify(source)), identity);
  assert.equal(scalar(file.open().native, 'SELECT id FROM players'), 'short');
  assert.equal(result.compatibility.length, 1);
  assert.ok(result.coverage.nodes > 0);
  assert.deepEqual(result.blockers, []);
});

test('compatibility omits an impossible detailed finish while retaining the observed landing', async t => {
  const data = captureOf('mixed');
  const finish = data.state.matches[1].legs[0].visits[0];
  // 40 is an allowed total, but this sequence reaches 1 on the first dart.
  finish.scores = [39, 1];
  finish.segments = [13, 1];
  finish.multipliers = [3, 1];
  const candidate = await importInto(fixture(t)).stage(reader(JSON.stringify(data)), identity);
  const observation = candidate.compatibility.find(record => record.kind === 'x01-aggregate' && record.visits.length).visits[0];
  assert.equal(observation.total, undefined);
  assert.equal(observation.checkout, undefined);
  assert.deepEqual(observation.landings.map(dart => [dart.score, dart.segment, dart.multiplier]), [[39, 13, 3], [1, 1, 1]]);
  assert.deepEqual(observation.eligibility, {
    creditedScore: false, dartCount: true, landings: true, legacyCheckout: false, doubleOut: false,
  });
});

test('Classic rejects impossible streak counters and distinguishes unavailable results from zero', async t => {
  const data = captureOf('classic25');
  const source = data.state;
  const actor = source.aroundTheClockPlayerIds[0];
  Object.assign(source.aroundTheClockStatesByPlayer[actor], {
    dartsThrown: 2, currentTarget: 3, bestStreak: 1, currentStreak: 1,
    hitsByNumber: { 1: 1, 2: 1 },
  });
  source.aroundTheClockDartInTurn = 2;
  source.aroundTheClockSessions = [{ id: 'unavailable-max', createdAt: iso, finishedAt: iso,
    playerIds: [actor], winnerPlayerId: actor, results: [{ playerId: actor, dartsThrown: 0 }] }];
  const file = fixture(t);
  const candidate = await importInto(file).stage(reader(JSON.stringify(data)), identity);
  assert.equal(normalized(file.open().native, 'classic_workspace'), 0);
  assert.ok(candidate.blockers.some(blocker => blocker.code === 'classic-editable-state-unresolved'));
  const aggregate = candidate.compatibility.find(record => record.kind === 'classic-aggregate');
  assert.deepEqual(aggregate.coverage, { source: 1, classified: 0, excluded: 1 });
  assert.deepEqual(aggregate.verifiedResultNodes, []);
});

test('damaged progress and malformed TEXT fail closed after reopening a disposable stage', async t => {
  for (const [mutation, message] of [
    ['DROP TABLE historical_stage_progress;', /affected rows/],
    ['DROP TRIGGER historical_stage_guard_progress;', /progress schema/],
    ['UPDATE historical_archive SET code_units=code_units+1', /historical_archive/],
    ["UPDATE players SET name=CAST(x'ff' AS TEXT) WHERE id='p'", /storage class.*players\.name/],
  ]) {
    const file = fixture(t);
    const source = JSON.stringify({ version: 4, state: { players: [{ id: 'p', name: '\ufffd', createdAt: iso }] } });
    await importInto(file).stage(reader(source), identity);
    const db = file.open().native;
    assert.throws(() => db.exec('UPDATE historical_stage_progress SET candidate_digest=NULL'), /Invalid historical stage progress/);
    assert.throws(() => db.exec('DELETE FROM historical_stage_progress'), /reservation cannot be deleted/);
    db.exec(mutation);
    await assert.rejects(createDatabaseOwner(async () => file.open()).initialize(), /cannot be opened for gameplay/);
    await assert.rejects(importInto(file).stage(reader(source), identity), message);
    assert.equal(normalized(db, 'historical_authority'), 0);
  }
});

test('failed rollback during a staging batch quarantines that connection and a new importer resumes', async t => {
  const file = fixture(t);
  let broken, failed = false;
  const importer = importInto(file, async () => {
    const connection = file.open();
    if (!broken) {
      broken = connection;
      const { execAsync, runAsync } = connection;
      connection.runAsync = async (query, params) => {
        if (query.startsWith('INSERT INTO historical_field_decision')) {
          failed = true;
          throw new Error('review injected write failure');
        }
        return runAsync(query, params);
      };
      connection.execAsync = async sql => {
        if (failed && sql === 'ROLLBACK') throw new Error('review injected rollback failure');
        return execAsync(sql);
      };
    }
    return connection;
  });
  await assert.rejects(importer.stage(reader(inputs.mixed), identity),
    error => error.name === 'TransactionOutcomeUnknownError' && /rollback failure/.test(error.cleanupError?.message));
  assert.equal(failed, true);
  assert.equal(broken.closed, true);
  await assert.rejects(createDatabaseOwner(async () => file.open()).initialize(), /cannot be opened for gameplay/);
  const resumed = await importInto(file).stage(reader(inputs.mixed), identity);
  assert.equal(resumed.bootstrapRevision, 3);
  assert.equal(normalized(file.open().native, 'command_receipts'), 0);
});

test('a 500-frame Classic source imports every playable revision and keeps its history lane independent', async t => {
  const worn = dartsThrown => ({ maxTarget: 1, currentTarget: 1, dartsThrown, currentStreak: 0,
    bestStreak: 0, hitsByNumber: { 1: 0 }, isFinished: false });
  const history = Array.from({ length: 1201 }, (_, i) => ({ id: 'historical-' + i, playerId: 'p', createdAt: iso,
    finishedAt: iso, maxTarget: 1, dartsThrown: 1, bestStreak: 1 }));
  const source = { version: 4, state: {
    players: [{ id: 'p', name: 'Review', createdAt: iso }],
    aroundTheClockPlayerIds: ['p'], aroundTheClockStatesByPlayer: { p: worn(500) },
    aroundTheClockCurrentPlayerIndex: 0, aroundTheClockDartInTurn: 2, aroundTheClockStartedAt: iso,
    aroundTheClockSessions: history,
    aroundTheClockUndoStack: Array.from({ length: 500 }, (_, i) => ({
      statesByPlayer: { p: worn(i) }, currentPlayerIndex: 0, dartInTurn: i % 3, sessionsLength: history.length,
    })),
  } };
  const file = fixture(t);
  const result = await importInto(file).stage(reader(JSON.stringify(source)), identity);
  const db = file.open().native;
  assert.equal(result.bootstrapRevision, 500);
  assert.equal(result.receiptFloor, 500);
  assert.equal(result.playableClassicFrames, 500);
  assert.deepEqual(db.prepare('SELECT input_revision FROM classic_undo ORDER BY input_revision').all()
    .map(row => row.input_revision), Array.from({ length: 500 }, (_, i) => i + 1));
  assert.equal(scalar(db, "SELECT last_position FROM game_history_order WHERE domain='classic'"), 1201);
  assert.equal(normalized(db, 'classic_sessions'), 0);
  assert.equal(normalized(db, 'command_receipts'), 0);
});

test('mapping caps reject exhaustive decision and replay allocations', () => {
  const index = indexSource('{}');
  const mapping = new HistoricalMapping(identity.archiveId, index);
  mapping.replay(index.nodes[0], 250_000);
  assert.throws(() => mapping.replay(index.nodes[0]), MappingLimitError);
  // Count distinct owners while sharing the same tiny source span to keep this pressure test focused.
  for (let id = 0; id < 500_000; id++) mapping.decision({ id, valueStart: 0 }, 'unknown', undefined, 'unsupported', 'opaque');
  assert.throws(() => mapping.decision({ id: 500_000, valueStart: 0 }, 'unknown', undefined, 'unsupported', 'opaque'), MappingLimitError);
});

test('stage digest mutation coverage separates archived bytes from gameplay and provenance rows', async t => {
  const file = fixture(t);
  const candidate = await importInto(file).stage(reader(inputs.mixed), identity);
  const connection = file.open();
  const db = connection.native;
  const query = async ({ sql, params = [], kind }) => kind === 'all'
    ? db.prepare(sql).all(...params) : db.prepare(sql).get(...params) ?? null;
  const digest = async () => Buffer.from(await stageDigest({ query }, crypto)).toString('hex');
  assert.equal(await digest(), candidate.stagingDigest);
  const mutations = [
    "UPDATE players SET name='other' WHERE id='a'",
    'UPDATE historical_source_node SET value_start=value_start+1 WHERE node_id=0',
    'UPDATE historical_field_decision SET rule_code=99 WHERE rule_code=1',
    "UPDATE historical_field_decision SET witness_node=0 WHERE disposition='duplicate'",
    "UPDATE historical_binding SET target_key=x'7900' WHERE target='x01_workspace'",
    "UPDATE game_history_order SET last_position=100 WHERE domain='classic'",
    'UPDATE x01_workspace SET input_revision=input_revision+1',
    'DELETE FROM classic_winning_undo',
  ];
  for (const mutation of mutations) {
    db.exec('BEGIN; ' + mutation);
    assert.notEqual(await digest(), candidate.stagingDigest, mutation);
    db.exec('ROLLBACK');
  }
  db.exec('BEGIN; UPDATE historical_archive_chunk SET payload=zeroblob(length(payload))');
  assert.equal(await digest(), candidate.stagingDigest);
  db.exec('ROLLBACK');
  assert.equal(await digest(), candidate.stagingDigest);
});
