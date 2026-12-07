const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/sqlite.cjs');
const { AffectedRowCountError, createDatabaseOwner } = require('../build/engine-tests/src/database/databaseOwner.js');
const { TransactionOutcomeUnknownError } = require('../build/engine-tests/src/database/transactionBoundary.js');

const insertPlayer = id => ({ kind: 'run', sql: "INSERT INTO players (id, name, created_at) VALUES (?, ?, 'now')", params: [id, id] });
const allPlayers = { kind: 'all', sql: 'SELECT id, name FROM players ORDER BY id' };

test('guarded transactions return successful zero and one row counts in batch order', async t => {
  const owner = createDatabaseOwner(async () => fixture(t).open());
  const [zero, one, rows] = await owner.transaction([
    { kind: 'run', sql: "UPDATE players SET name = 'Missing' WHERE id = 'missing'", expectedChanges: 0 },
    { ...insertPlayer('a'), expectedChanges: 1 },
    allPlayers,
  ]);
  assert.equal(zero.changes, 0);
  assert.equal(one.changes, 1);
  assert.deepEqual(rows.map(row => row.id), ['a']);
});

test('a zero-row guard failure rolls back the preceding write and skips the dependent write', async t => {
  const db = fixture(t).open();
  const run = db.runAsync;
  const executed = [];
  db.runAsync = async (sql, params) => {
    executed.push(params[0]);
    return run(sql, params);
  };
  const owner = createDatabaseOwner(async () => db);
  await assert.rejects(owner.transaction([
    insertPlayer('before'),
    { kind: 'run', sql: "UPDATE players SET name = 'Changed' WHERE id = ?", params: ['missing'], expectedChanges: 1 },
    insertPlayer('after'),
  ]), { name: 'AffectedRowCountError', statementIndex: 1, expected: 1, actual: 0 });
  assert.deepEqual(executed, ['before', 'missing']);
  assert.deepEqual(await owner.query(allPlayers), []);
});

test('a multiple-row guard failure restores the affected rows and releases the queue', async t => {
  const owner = createDatabaseOwner(async () => fixture(t).open());
  await owner.transaction([insertPlayer('a'), insertPlayer('b')]);
  await assert.rejects(owner.transaction([
    { kind: 'run', sql: "UPDATE players SET name = 'Changed'", expectedChanges: 1 },
  ]), error => error instanceof AffectedRowCountError && error.actual === 2);
  assert.deepEqual((await owner.query(allPlayers)).map(row => row.name), ['a', 'b']);
  assert.equal((await owner.transaction([{ ...insertPlayer('c'), expectedChanges: 1 }]))[0].changes, 1);
});

test('constraint failures after a guarded statement roll back its writes', async t => {
  const owner = createDatabaseOwner(async () => fixture(t).open());
  await assert.rejects(owner.transaction([
    { ...insertPlayer('a'), expectedChanges: 1 },
    { kind: 'run', sql: "INSERT INTO x01_match_players VALUES ('missing', 'a', 0)", expectedChanges: 1 },
  ]), /FOREIGN KEY/);
  assert.deepEqual(await owner.query(allPlayers), []);
});

test('invalid guards reject synchronously before opening the database', t => {
  const f = fixture(t);
  let opens = 0;
  const owner = createDatabaseOwner(async () => { opens++; return f.open(); });
  for (const expectedChanges of [undefined, null, -1, 0.5, NaN, Infinity, '1', true, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => owner.transaction([{ ...insertPlayer('a'), expectedChanges }]), TypeError);
  }
  for (const kind of ['first', 'all']) {
    assert.throws(() => owner.transaction([{ kind, sql: 'SELECT 1', expectedChanges: 1 }]), TypeError);
  }
  assert.throws(() => owner.query({ ...insertPlayer('a'), expectedChanges: 1 }), TypeError);
  assert.equal(opens, 0);
});

test('queued guards and parameters are snapshotted and later callers run after rollback', async t => {
  const db = fixture(t).open();
  const get = db.getFirstAsync;
  let entered;
  let release;
  const started = new Promise(resolve => { entered = resolve; });
  const hold = new Promise(resolve => { release = resolve; });
  db.getFirstAsync = async (sql, params) => {
    if (sql === 'SELECT 1 AS hold') { entered(); await hold; }
    return get(sql, params);
  };
  const owner = createDatabaseOwner(async () => db);
  const held = owner.query({ kind: 'first', sql: 'SELECT 1 AS hold' });
  await started;
  const request = { ...insertPlayer('before'), expectedChanges: 0 };
  const rejected = assert.rejects(owner.transaction([request]), { expected: 0, actual: 1 });
  const next = owner.transaction([{ ...insertPlayer('next'), expectedChanges: 1 }]);
  const bytes = Buffer.from([1, 2]);
  const queuedBlob = owner.query({ kind: 'first', sql: 'SELECT ? AS bytes', params: [bytes] });
  request.expectedChanges = 1;
  request.params[0] = 'changed';
  bytes[0] = 99;
  release();
  await Promise.all([held, rejected, next]);
  assert.deepEqual(Array.from((await queuedBlob).bytes), [1, 2]);
  assert.deepEqual((await owner.query(allPlayers)).map(row => row.id), ['next']);
});

test('submitted transaction control and misleading guarded SQL are rejected before any write', async t => {
  const file = fixture(t);
  let opens = 0;
  const owner = createDatabaseOwner(async () => { opens++; return file.open(); });
  for (const sql of ['BEGIN', 'END', 'ROLLBACK TO inner', 'SAVEPOINT inner', 'RELEASE inner', '\uFEFF ; -- comment\n /* more */ cOmMiT']) {
    assert.throws(() => owner.query({ kind: 'run', sql }), /transaction control/);
    assert.throws(() => owner.transaction([insertPlayer('before'), { kind: 'first', sql }, insertPlayer('after')]), /transaction control/);
  }
  for (const sql of ['SELECT 1', 'CREATE TABLE extra(id)', 'WITH ids AS (SELECT 1) SELECT * FROM ids',
    'UPDATE players SET name = id RETURNING id']) {
    assert.throws(() => owner.transaction([{ kind: 'run', sql, expectedChanges: 1 }]), /expectedChanges/);
  }
  assert.equal(opens, 0);
  assert.equal((await owner.transaction([{ ...insertPlayer('a'), sql: '/* RETURNING */ ' + insertPlayer('a').sql, expectedChanges: 1 }]))[0].changes, 1);
  assert.deepEqual((await file.open().getAllAsync(allPlayers.sql)).map(row => row.id), ['a']);
});

test('real deferred foreign-key failure at COMMIT confirms rollback and releases the queue', async t => {
  const file = fixture(t);
  const owner = createDatabaseOwner(async () => file.open());
  await owner.query({ kind: 'run', sql: 'CREATE TABLE deferred(player_id TEXT REFERENCES players(id) DEFERRABLE INITIALLY DEFERRED)' });
  const rejected = assert.rejects(owner.transaction([
    { ...insertPlayer('before'), expectedChanges: 1 },
    { kind: 'run', sql: "INSERT INTO deferred VALUES ('missing')", expectedChanges: 1 },
  ]), error => !(error instanceof TransactionOutcomeUnknownError) && /FOREIGN KEY/.test(error.message));
  const read = owner.query(allPlayers);
  await rejected;
  assert.deepEqual(await read, []);
  assert.equal(file.connections[0].native.isTransaction, false);
  const independent = file.open();
  assert.deepEqual(await independent.getAllAsync('SELECT * FROM deferred'), []);
  assert.deepEqual(await independent.getAllAsync(allPlayers.sql), []);
});

test('failed rollback quarantines the connection until closing it can be confirmed', async t => {
  const file = fixture(t);
  const db = file.open();
  const owner = createDatabaseOwner(async () => file.connections.length === 1 ? db : file.open());
  await owner.initialize();
  const exec = db.execAsync;
  const close = db.closeAsync;
  const rollbackError = new Error('Rollback could not reach SQLite');
  const closeError = new Error('Close could not reach SQLite');
  let closeAttempts = 0;
  db.execAsync = async sql => { if (sql === 'ROLLBACK') throw rollbackError; await exec(sql); };
  db.closeAsync = async () => { if (++closeAttempts <= 2) throw closeError; await close(); };
  const independent = file.open();

  await assert.rejects(owner.transaction([
    { ...insertPlayer('uncommitted'), expectedChanges: 1 },
    { ...insertPlayer('guard-failure'), expectedChanges: 0 },
  ]), error => error instanceof TransactionOutcomeUnknownError && error.phase === 'statements'
    && error.cause instanceof AffectedRowCountError && error.cleanupError === rollbackError);
  assert.equal(db.native.isTransaction, true);
  await assert.rejects(owner.query(allPlayers), error => error === closeError);
  assert.equal(file.connections.length, 2);
  assert.deepEqual(await independent.getAllAsync(allPlayers.sql), []);
  assert.deepEqual(await owner.query(allPlayers), []);
  assert.equal(db.closed, true);
  await owner.transaction([{ ...insertPlayer('after'), expectedChanges: 1 }]);
  assert.deepEqual((await independent.getAllAsync(allPlayers.sql)).map(row => row.id), ['after']);
});
