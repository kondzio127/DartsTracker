const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { statSync, existsSync } = require('node:fs');
const { test } = require('node:test');
const { fixture } = require('./helpers/sqlite.cjs');
const { expected, inputs } = require('./fixtures/historical-source/staging.cjs');
const base = '../build/engine-tests/src/database/';
const { createDatabaseOwner } = require(base + 'databaseOwner.js');
const { migrations } = require(base + 'migrations.js');
const { captureSource, openCapture, captureLimit, createCaptureIdentity } = require(base + 'historicalImport/sourceCapture.js');
const { exactInteger, indexSource, interpretationLimit, nestingLimit, nodeLimit, tokenLimit } = require(base + 'historicalImport/sourceIndex.js');
const { createHistoricalStagingOwner } = require(base + 'historicalImport/staging.js');

const identity = { archiveId: '4c'.repeat(16), fenceEpoch: '52'.repeat(16) };
const sourceKey = 'darts-tracker-store-v1';
const hash = () => createHash('sha256');
const blob = value => Buffer.from(value).toString('hex');
const reader = value => async () => value;
const uint64 = value => {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64LE(BigInt(value));
  return buffer;
};
function independentSourceDigest(value) {
  return hash().update('DartsTracker/source/1\0', 'ascii').update(uint64(sourceKey.length))
    .update(sourceKey, 'utf16le').update(Buffer.of(value === null ? 0 : 1)).update(uint64(value?.length ?? 0))
    .update(value ?? '', 'utf16le').digest('hex');
}
function stageFor(file, options = {}) {
  return createHistoricalStagingOwner({
    open: async () => file.open(), createSha256: hash, preflight: () => {}, yieldBetweenBatches: async () => {}, ...options,
  });
}
function rows(db, query, ...params) {
  return db.prepare(query).all(...params).map(row => Object.fromEntries(Object.entries(row)));
}
const one = (db, query, ...params) => rows(db, query, ...params)[0];
const count = (db, table) => one(db, 'SELECT count(*) AS n FROM ' + table).n;
function independentlyHashStage(db) {
  const knownOrder = ('players x01_matches x01_match_players game_revision command_receipts x01_legs x01_visits ' +
    'x01_visit_darts x01_workspace x01_workspace_scores x01_workspace_darts classic_sessions classic_results classic_workspace ' +
    'classic_workspace_players classic_undo practice_format practice_sessions practice_participants practice_attempts practice_workspace ' +
    'historical_source_node historical_item historical_binding historical_field_decision game_history_order classic_winning_undo').split(' ');
  const digest = hash().update('DartsTracker/stage/1\0', 'ascii');
  const append = value => {
    const bytes = Buffer.from(JSON.stringify(value), 'utf16le');
    digest.update(uint64(bytes.length)).update(bytes);
  };
  for (const table of knownOrder) {
    const declaration = rows(db, 'PRAGMA table_info(' + table + ')');
    const columns = declaration.map(column => column.name);
    const order = declaration.filter(column => column.pk).sort((a, b) => a.pk - b.pk).map(column => column.name);
    append([table, columns, count(db, table)]);
    const statement = db.prepare('SELECT * FROM ' + table + ' ORDER BY ' + order.join(','));
    for (const row of statement.iterate()) {
      append(columns.map(name => row[name] instanceof Uint8Array ? ['blob', blob(row[name])] : row[name]));
    }
  }
  return digest.digest('hex');
}
function size(path) { return existsSync(path) ? statSync(path).size : 0; }

test('codec 1 golden frames preserve JS code units across the chunk boundary', async () => {
  const vectors = [
    [null, '9680ca87a10f8ccdd3a91c7f7742d448326614c7cc1bdc85672a32f71df711af'],
    ['', '8891ad1695d95b1a8178452e8f0a8b57b23f3f4fa5be9c4c2c6bb681fb14f5c8'],
    ['\uFEFF [ "\uD800", "\\uD800", "\0", "\uD83C\uDFAF" ]\r\n', 'fda00d3e6b850310cb9249b0990553fbaa18795662a2f1633b7eda8d6cbd0895'],
    ['{"b":2,"a":1}\n', '4da83a0c211b0c7a6d89236d6b7b4289d048adf416cda12cb2866925626708ff'],
    ['x'.repeat(32767) + '\uD83C\uDFAF\uDFFF', 'a310350283b521fabfa8956fcd9f712300635cd225aedb22a2c3780c85445097'],
  ];
  for (const [original, expected] of vectors) {
    const capture = await captureSource(reader(original), identity, hash);
    assert.equal(blob(capture.sourceDigest), expected);
    assert.equal(independentSourceDigest(original), expected);
    assert.deepEqual(Buffer.concat(capture.chunks), Buffer.from(original ?? '', 'utf16le'));
    const chunks = capture.chunks.map((payload, index) => ({ payload, index }));
    assert.equal(await openCapture(capture, chunks, hash), original);
    if (chunks.length) {
      await assert.rejects(openCapture(capture, chunks.slice(1), hash), { reason: 'archive' });
      await assert.rejects(openCapture(capture, [{ index: 1, payload: chunks[0].payload }, ...chunks.slice(1)], hash), { reason: 'archive' });
      await assert.rejects(openCapture(capture, [{ index: 0, payload: chunks[0].payload.slice(1) }, ...chunks.slice(1)], hash), { reason: 'archive' });
    }
  }
  await assert.rejects(captureSource(async () => { throw new Error('synthetic acquisition fault'); }, identity, hash), { reason: 'acquisition' });
  await assert.rejects(captureSource(reader(undefined), identity, hash), { reason: 'acquisition' });
  await assert.rejects(captureSource(reader(' '.repeat(captureLimit + 1)), identity, hash), { reason: 'capacity' });
  assert.notEqual(independentSourceDigest('{\r\n"a":1}'), independentSourceDigest('{\n"a":1}'));
  assert.notEqual(independentSourceDigest('{"a":1,"b":2}'), independentSourceDigest('{"b":2,"a":1}'));
  const second = createCaptureIdentity('ff'.repeat(16), length => Buffer.alloc(length, 0x11));
  assert.notEqual(second.archiveId, identity.archiveId);
  assert.equal(blob((await captureSource(reader(null), second, hash)).sourceDigest), independentSourceDigest(null));
});

test('lexical index preserves ranges, decoded duplicate occurrences and prototype-sensitive keys', () => {
  const source = String.raw` {"n\u0061me":-0,"name":1e-400,"__proto__":{"polluted":true},"constructor":[null,"unpaired\uD800"]} `;
  const document = indexSource(source);
  const [first, alias, proto, ctor] = document.entries(document.nodes[0]);
  assert.deepEqual([first.name, alias.name, first.occurrence, alias.occurrence], ['name', 'name', 0, 1]);
  assert.deepEqual([first.sibling, alias.sibling, proto.sibling, ctor.sibling], [0, 1, 2, 3]);
  assert.equal(source.slice(first.keyStart, first.keyEnd), '"n\\u0061me"');
  assert.equal(document.token(alias), '1e-400');
  assert.equal(Object.is(document.integer(first), -0), true);
  assert.equal(document.integer(alias), undefined);
  assert.equal(document.entries(proto)[0].parent, proto.id);
  assert.equal(document.string(document.entries(ctor)[1]), 'unpaired\uD800');
  assert.equal({}.polluted, undefined);
  for (const [text, offset] of [['[1,]', 3], ['{"a":}', 5], ['\uFEFF0', 0], ['1e+', 3], ['"\\u0z00"', 4], ['0true', 1]]) {
    assert.throws(() => indexSource(text), { reason: 'syntax', offset });
  }
  for (const text of ['4.0000000000000001', '9007199254740993', '-9007199254740992', '1e-400', '1e' + '9'.repeat(100)]) {
    assert.equal(exactInteger(text), undefined);
  }
  for (const [text, expected] of [['10e-1', 1], ['-9007199254740991', -9007199254740991], ['90071992547409910e-1', 9007199254740991],
    ['0e' + '9'.repeat(100), 0], ['1e+' + '0'.repeat(100), 1], ['25.000', 25]]) assert.equal(exactInteger(text), expected);
  assert.throws(() => indexSource(' '.repeat(interpretationLimit + 1)), { reason: 'interpretation-limit', offset: interpretationLimit });
  assert.throws(() => indexSource('['.repeat(nestingLimit + 1) + ']'.repeat(nestingLimit + 1)), { reason: 'nesting-limit', offset: nestingLimit });
  assert.throws(() => indexSource('[' + '0,'.repeat(nodeLimit - 1) + '0]'), { reason: 'node-limit' });
  assert.throws(() => indexSource('{"' + 'a'.repeat(tokenLimit) + '":0}'), { reason: 'key-limit' });
  assert.equal(exactInteger('1e' + '0'.repeat(tokenLimit - 2)), 1);
  assert.equal(exactInteger('1e' + '0'.repeat(tokenLimit - 1)), undefined);
});

assert.deepEqual(Object.keys(inputs), Object.keys(expected));
for (const [name, original] of Object.entries(inputs)) {
  test('historical stage reproduces independent SQL expectations for ' + name, async t => {
    const file = fixture(t);
    const candidate = await stageFor(file).stage(reader(original), identity);
    const db = file.open().native;
    const [disposition, players, x01, classic, practice, workspaces] = expected[name];
    assert.deepEqual(['players', 'x01_matches', 'classic_sessions', 'practice_sessions'].map(table => count(db, table)), [players, x01, classic, practice]);
    assert.equal(['x01_workspace', 'classic_workspace', 'practice_workspace'].map(table => count(db, table)).join(''), workspaces);
    assert.equal(candidate.sourceDigest, independentSourceDigest(original));
    assert.equal(candidate.stagingDigest, independentlyHashStage(db));
    assert.equal(one(db, 'SELECT hex(source_digest) AS digest FROM historical_archive').digest.toLowerCase(), candidate.sourceDigest);
    assert.deepEqual(Buffer.concat(rows(db, 'SELECT payload FROM historical_archive_chunk ORDER BY chunk_index').map(row => row.payload)),
      Buffer.from(original ?? '', 'utf16le'));
    assert.equal(count(db, 'command_receipts'), 0);
    assert.equal(count(db, 'historical_authority'), 0);
    assert.equal(count(db, 'historical_import_manifest'), 0);
    assert.deepEqual(rows(db, 'PRAGMA foreign_key_check'), []);
    assert.equal(one(db, 'PRAGMA integrity_check').integrity_check, 'ok');
    const classified = candidate.blockers.length ? count(db, 'historical_source_node') ? 'blocked' : 'uninspectable'
      : candidate.compatibility.length ? 'compatibility' : 'staged';
    assert.equal(classified, disposition, JSON.stringify(candidate.blockers));
    assert.equal(candidate.bootstrapRevision, one(db, 'SELECT revision FROM game_revision').revision);
    assert.equal(candidate.receiptFloor, candidate.bootstrapRevision);
    if (name === 'mixed') {
      assert.deepEqual(rows(db, 'SELECT id,status FROM x01_matches ORDER BY id'), [
        { id: 'archived-match', status: 'COMPLETED' }, { id: 'match', status: 'IN_PROGRESS' },
      ]);
      assert.deepEqual(rows(db, 'SELECT name,is_hidden,nickname,flag FROM players ORDER BY id'), [
        { name: 'Same Name', is_hidden: 0, nickname: null, flag: null },
        { name: 'Same Name', is_hidden: 1, nickname: '', flag: 'ZZ' },
      ]);
      assert.equal(one(db, 'SELECT turn_status FROM x01_workspace').turn_status, 'CHECKOUT');
      assert.equal(one(db, 'SELECT count(*) AS n FROM x01_visits WHERE match_id=?', 'match').n, 0);
      assert.deepEqual(rows(db, 'SELECT id,history_position FROM classic_sessions'), [{ id: 'result', history_position: 2 }]);
      assert.deepEqual(rows(db, 'SELECT id,history_position FROM practice_sessions'), [{ id: 'review', history_position: 2 }]);
      assert.deepEqual(rows(db, 'SELECT domain,last_position FROM game_history_order ORDER BY domain'),
        [{ domain: 'classic', last_position: 2 }, { domain: 'standard', last_position: 2 }]);
      assert.equal(one(db, 'SELECT payload_version FROM practice_format').payload_version, 2);
      const link = one(db, 'SELECT * FROM classic_winning_undo');
      const binding = one(db, "SELECT node_id,target_key FROM historical_binding WHERE target='classic_workspace'");
      const workspaceId = 'classic-import-' + hash().update('DartsTracker/classic-workspace/1\0', 'ascii')
        .update(Buffer.from(identity.archiveId, 'hex')).update(uint64(binding.node_id)).digest('hex');
      assert.equal(link.workspace_id, workspaceId);
      assert.equal(Buffer.from(binding.target_key).toString('utf16le'), '[1]');
      assert.deepEqual(link, { workspace_id: workspaceId, undo_revision: 3, session_id: 'result' });
      assert.deepEqual(rows(db, 'SELECT input_revision,dart_slot FROM classic_undo ORDER BY input_revision'), [
        { input_revision: 1, dart_slot: 0 }, { input_revision: 2, dart_slot: 1 }, { input_revision: 3, dart_slot: 2 },
      ]);
      assert.equal(candidate.bootstrapRevision, 3);
      for (const table of ['x01_workspace', 'classic_workspace', 'practice_workspace']) {
        assert.equal(one(db, 'SELECT input_revision FROM ' + table).input_revision, 3);
      }
      assert.equal(one(db, 'SELECT count(*) AS count FROM practice_attempts WHERE landing_kind IS NULL').count, 20);
      assert.equal(candidate.compatibility.find(entry => entry.kind === 'classic-aggregate').sessionDarts, 0);
      assert.equal(candidate.compatibility.find(entry => entry.kind === 'standard-replay-prefix').coverage.classified, 1);
      t.diagnostic(JSON.stringify({ node: process.version, ...candidate.verification, ...candidate.coverage,
        bytes: candidate.sourceBytes, database: size(file.path), wal: size(file.path + '-wal') }));
    }
    if (name === 'classicSuffix') {
      assert.equal(candidate.bootstrapRevision, 2);
      assert.equal(candidate.playableClassicFrames, 2);
      assert.equal(one(db, "SELECT count(*) AS n FROM historical_item WHERE kind='classic-frame'").n, 3);
      assert.equal(count(db, 'classic_undo'), 2);
      assert.ok(candidate.blockers.some(blocker => blocker.code === 'classic-undo-suffix-incomplete'));
    }
    if (name === 'committedCheckout') {
      const reservation = one(db, "SELECT node_id FROM historical_binding WHERE generated=1 AND target='x01_legs'");
      const generated = 'x01-recovered-' + hash().update('DartsTracker/x01-recovered-leg/1\0', 'ascii')
        .update(Buffer.from(identity.archiveId, 'hex')).update(uint64(reservation.node_id)).digest('hex');
      assert.deepEqual(rows(db, 'SELECT id,sequence,winner_player_id FROM x01_legs ORDER BY sequence'), [
        { id: 'leg', sequence: 1, winner_player_id: 'a' }, { id: generated, sequence: 2, winner_player_id: null },
      ]);
      assert.equal(one(db, 'SELECT finished_at FROM x01_matches').finished_at, null);
      assert.equal(one(db, 'SELECT player_id FROM x01_workspace').player_id, 'b');
    }
    if (name === 'manualBust') {
      assert.equal(one(db, 'SELECT turn_status FROM x01_workspace').turn_status, 'BUST');
      assert.equal(count(db, 'x01_visits'), 0);
    }
    if (name === 'v1PaddedVisitTotals') {
      const entry = candidate.compatibility.find(entry => entry.kind === 'x01-aggregate' && entry.visits.length);
      assert.deepEqual(entry.visits.map(visit => visit.total), [40, 0, 180, 0, 0, 0, 81]);
      assert.ok(entry.visits.every(visit => visit.observedDarts === undefined && visit.landings === undefined));
      assert.equal(entry.visits[4].attemptedTotal, 80);
      assert.equal(entry.visits[6].checkout, 'legacy-reported');
    }
    if (name === 'practiceV2') {
      assert.deepEqual(rows(db, 'SELECT ordinal,kind,landing_kind FROM practice_attempts ORDER BY ordinal'), [
        { ordinal: 1, kind: 'reported-outcome', landing_kind: null },
        { ordinal: 3, kind: 'detailed', landing_kind: 'bull' },
        { ordinal: 5, kind: 'reported-outcome', landing_kind: null },
      ]);
      assert.equal(one(db, 'SELECT next_ordinal FROM practice_sessions').next_ordinal, 7);
    }
  });
}

const faults = {
  reservation: /^INSERT INTO historical_stage_progress/,
  header: /^INSERT INTO historical_archive /,
  chunks: /^INSERT INTO historical_archive_chunk /,
  index: /^INSERT INTO historical_source_node /,
  fields: /^INSERT INTO historical_field_decision /,
  generated: (sql, bindings) => /^INSERT INTO historical_binding /.test(sql) &&
    bindings.some((value, index) => index % 5 === 4 && value === 1),
  gameplay: /^INSERT INTO x01_visits /,
  winning: /^INSERT INTO classic_winning_undo /,
  allocator: /^UPDATE game_history_order /,
  bootstrap: /^UPDATE game_revision /,
};

function interrupted(file, pattern, afterCommit = false) {
  let injected = false;
  const owner = stageFor(file, { open: async () => {
    const connection = file.open();
    const { runAsync, execAsync } = connection;
    let matched = false;
    connection.runAsync = async (sql, bindings) => {
      if (!injected && (typeof pattern === 'function' ? pattern(sql, bindings) : pattern.test(sql))) {
        matched = true;
        if (!afterCommit) {
          injected = true;
          throw new Error('synthetic statement fault');
        }
      }
      return runAsync(sql, bindings);
    };
    connection.execAsync = async sql => {
      await execAsync(sql);
      if (matched && sql === 'COMMIT' && !injected) {
        injected = true;
        throw new Error('synthetic lost COMMIT acknowledgement');
      }
    };
    return connection;
  } });
  return { owner, injected: () => injected };
}

for (const [phase, sql] of Object.entries(faults)) {
  for (const lostCommit of [false, true]) {
    test('staging resumes ' + phase + (lostCommit ? ' after real COMMIT with lost acknowledgement' : ' after confirmed rollback'), async t => {
      const file = fixture(t);
      const fault = interrupted(file, sql, lostCommit);
      await assert.rejects(fault.owner.stage(reader(inputs.mixed), identity),
        lostCommit ? { name: 'TransactionOutcomeUnknownError', phase: 'commit' } : /synthetic statement fault/);
      assert.equal(fault.injected(), true);
      const version = file.open().native;
      const claimed = one(version, "SELECT 1 AS present FROM sqlite_schema WHERE name='historical_stage_progress'");
      if (claimed) {
        const ordinary = createDatabaseOwner(async () => file.open());
        await assert.rejects(ordinary.initialize(), /cannot be opened for gameplay/);
      }
      assert.equal(count(version, 'historical_authority'), 0);
      assert.equal(count(version, 'historical_import_manifest'), 0);
      const stage = stageFor(file);
      const candidate = await stage.stage(reader(inputs.mixed), identity);
      assert.equal(candidate.stagingDigest, independentlyHashStage(version));
      assert.equal((await stage.stage(reader(inputs.mixed), identity)).stagingDigest, candidate.stagingDigest);
      assert.equal(count(version, 'command_receipts'), 0);
      assert.equal(count(version, 'classic_winning_undo'), 1);
    });
  }
}

test('digest, close and reopen failures and a lost seal acknowledgement preserve a resumable baseline', async t => {
  for (const fault of ['digest', 'close', 'reopen', 'seal']) {
    const file = fixture(t);
    let fired = false;
    let opens = 0;
    const stage = stageFor(file, {
      open: async () => {
        if (fault === 'reopen' && ++opens === 2) {
          fired = true;
          throw new Error('synthetic reopen fault');
        }
        const connection = file.open();
        const { closeAsync, runAsync, execAsync } = connection;
        let seal = false;
        connection.closeAsync = async () => {
          if (fault === 'close' && !fired) {
            fired = true;
            throw new Error('synthetic close fault');
          }
          return closeAsync();
        };
        connection.runAsync = async (sql, params) => {
          const result = await runAsync(sql, params);
          if (fault === 'seal' && sql.startsWith('UPDATE historical_stage_progress') && params[1] instanceof Uint8Array) seal = true;
          return result;
        };
        connection.execAsync = async sql => {
          await execAsync(sql);
          if (seal && sql === 'COMMIT' && !fired) {
            fired = true;
            throw new Error('synthetic seal fault');
          }
        };
        return connection;
      },
      createSha256: () => {
        const provider = hash();
        return { update: bytes => {
          if (fault === 'digest' && Buffer.from(bytes).equals(Buffer.from('DartsTracker/stage/1\0')) && !fired) {
            fired = true;
            throw new Error('synthetic digest fault');
          }
          provider.update(bytes);
        }, digest: () => provider.digest() };
      },
    });
    await assert.rejects(stage.stage(reader(inputs.mixed), identity));
    assert.equal(fired, true);
    const db = file.open().native;
    assert.equal(one(db, 'SELECT revision FROM game_revision').revision, 3);
    assert.equal(count(db, 'command_receipts'), 0);
    const resumed = await stageFor(file).stage(reader(inputs.mixed), identity);
    assert.equal(resumed.stagingDigest, independentlyHashStage(db));
  }
});

test('resume refuses mismatched capture, fence, BLOB, binding, unexpected rows and nonempty gameplay', async t => {
  const file = fixture(t);
  const stage = stageFor(file);
  await stage.stage(reader(inputs.mixed), identity);
  await assert.rejects(stage.stage(reader(inputs.manualBust), identity), /reservation mismatch/);
  await assert.rejects(stage.stage(reader(inputs.mixed), { ...identity, fenceEpoch: '8f'.repeat(16) }), /reservation mismatch/);
  for (const [sql, pattern] of [
    ['UPDATE historical_archive_chunk SET payload=zeroblob(length(payload))', /historical_archive_chunk/],
    ["UPDATE historical_binding SET target_key=x'6100' WHERE target='x01_workspace'", /historical_binding/],
    ["INSERT INTO players VALUES ('stray','stray',NULL,NULL,0,'2024-01-01T00:00:00Z')", /players/],
    ['UPDATE historical_source_node SET value_start=value_start+1 WHERE node_id=0', /historical_source_node/],
    ["UPDATE players SET name=x'6100' WHERE id='a'", /storage class.*players\.name/],
    ["UPDATE x01_matches SET start_score=9007199254740992 WHERE id='match'", /range|storage class/i],
  ]) {
    const other = fixture(t);
    await stageFor(other).stage(reader(inputs.mixed), identity);
    const db = other.open().native;
    db.exec(sql);
    await assert.rejects(stageFor(other).stage(reader(inputs.mixed), identity), pattern);
    assert.equal(count(db, 'historical_archive'), 1);
    assert.equal(count(db, 'historical_authority'), 0);
  }
  const live = fixture(t);
  const owner = createDatabaseOwner(async () => live.open());
  await owner.query({ kind: 'run', sql: "INSERT INTO players(id,name,created_at) VALUES ('present','present','2024-01-01T00:00:00Z')" });
  await assert.rejects(stageFor(live).stage(reader(null), identity), /expected 1 affected rows/);
  assert.equal(count(live.open().native, 'players'), 1);
  assert.equal(one(live.open().native, "SELECT count(*) AS n FROM sqlite_schema WHERE name='historical_stage_progress'").n, 0);
  const older = fixture(t);
  const oldOwner = createDatabaseOwner(async () => older.open(), migrations.slice(0, 4));
  await oldOwner.initialize();
  await oldOwner.close();
  await assert.rejects(stageFor(older).stage(reader(null), identity), /unclaimed schema 005/);
  assert.equal(one(older.open().native, 'PRAGMA user_version').user_version, 4);
});

test('budget refusal and cancellation keep resumable capture evidence', async t => {
  const file = fixture(t);
  let preflightCalls = 0;
  const limited = stageFor(file, { preflight: () => {
    if (++preflightCalls === 2) throw new Error('synthetic staging volume limit');
  } });
  await assert.rejects(limited.stage(reader(inputs.mixed), identity), /volume limit/);
  const db = file.open().native;
  assert.equal(count(db, 'historical_archive'), 1);
  assert.equal(count(db, 'historical_archive_chunk'), 1);
  assert.equal(count(db, 'historical_source_node'), 0);
  const controller = new AbortController();
  await assert.rejects(stageFor(file, { yieldBetweenBatches: async () => { controller.abort(); } })
    .stage(reader(inputs.mixed), identity, { signal: controller.signal }), /cancelled/);
  assert.equal(count(db, 'historical_archive_chunk'), 1);
  const candidate = await stageFor(file).stage(reader(inputs.mixed), identity);
  assert.equal(candidate.stagingDigest, independentlyHashStage(db));
});

test('large synthetic capacity and performance are measured with file-backed SQLite', async t => {
  const file = fixture(t);
  const players = Array.from({ length: 4000 }, (_, i) => ({ id: 'player-' + i, name: 'Synthetic ' + i, createdAt: '2024-01-01T00:00:00Z' }));
  const original = JSON.stringify({ version: 4, state: { players } });
  const memory = process.memoryUsage().rss;
  let peak = memory;
  let wal = 0;
  const candidate = await stageFor(file, { yieldBetweenBatches: async () => {
    peak = Math.max(peak, process.memoryUsage().rss);
    wal = Math.max(wal, size(file.path + '-wal'));
  } }).stage(reader(original), identity);
  const db = file.open().native;
  assert.equal(count(db, 'players'), players.length);
  assert.equal(candidate.stagingDigest, independentlyHashStage(db));
  t.diagnostic(JSON.stringify({ node: process.version, ...candidate.verification, ...candidate.coverage, bytes: candidate.sourceBytes,
    database: size(file.path), peakWal: wal, sampledPeakRssIncrease: peak - memory }));
});
