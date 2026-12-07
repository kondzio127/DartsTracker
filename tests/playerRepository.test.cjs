const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/sqlite.cjs');
const { createDatabaseOwner } = require('../build/engine-tests/src/database/databaseOwner.js');
const { createPlayerRepository } = require('../build/engine-tests/src/database/repositories/playerRepository.js');

const createdAt = '2024-03-01T08:30:00.123+01:00';
const create = (commandId, expectedRevision, id, fields = {}) => ({
  kind: 'create', commandId, expectedRevision, player: { id, name: id, createdAt, ...fields },
});
const edit = (commandId, expectedRevision, playerId, changes) => ({ kind: 'edit', commandId, expectedRevision, playerId, changes });
const visibility = (commandId, expectedRevision, playerId, hidden) => ({ kind: 'set-hidden', commandId, expectedRevision, playerId, hidden });

async function setup(t) {
  const file = fixture(t);
  const owner = createDatabaseOwner(async () => file.open());
  await owner.initialize();
  return { file, owner, repository: createPlayerRepository(owner), db: file.connections[0] };
}

test('player repository persists domain fields and orders names with stable ID ties', async t => {
  const { repository } = await setup(t);
  assert.deepEqual(await repository.snapshot(), { revision: 0, players: [] });
  assert.equal(await repository.findPlayer('missing'), null);
  const metadata = { name: "Zoe O'Neil", nickname: 'Z', flag: 'GB', isHidden: true };
  const result = await repository.execute(create('first', 0, 'P-2', metadata));
  assert.deepEqual(result, { status: 'committed', committedRevision: 1, snapshot: {
    revision: 1, players: [{ id: 'P-2', createdAt, ...metadata }],
  } });
  assert.deepEqual(await repository.findPlayer('P-2'), { id: 'P-2', createdAt, ...metadata });
  await repository.execute(create('second', 1, 'P-1', { name: metadata.name }));
  await repository.execute(create('third', 2, 'P-3', { name: 'Amy' }));
  assert.deepEqual((await repository.listPlayers()).map(player => player.id), ['P-3', 'P-1', 'P-2']);
  assert.deepEqual((await repository.listPlayers('visible')).map(player => player.id), ['P-3', 'P-1']);
  assert.deepEqual((await repository.listPlayers('hidden')).map(player => player.id), ['P-2']);
});

test('partial edits preserve identity and omitted fields; hide and restore keep match references valid', async t => {
  const { owner, repository } = await setup(t);
  await repository.execute(create('add', 0, 'a', { name: 'A', nickname: 'Nick', flag: 'PL' }));
  await owner.transaction([
    { kind: 'run', sql: "INSERT INTO x01_matches (id, start_score, status, created_at) VALUES ('m', 501, 'COMPLETED', 'now')" },
    { kind: 'run', sql: "INSERT INTO x01_match_players VALUES ('m', 'a', 0)" },
  ]);
  await repository.execute(edit('rename', 1, 'a', { name: 'New name' }));
  assert.deepEqual(await repository.findPlayer('a'), {
    id: 'a', name: 'New name', nickname: 'Nick', flag: 'PL', createdAt, isHidden: false,
  });
  await repository.execute(edit('clear', 2, 'a', { nickname: undefined, flag: undefined }));
  const hidden = await repository.execute(visibility('hide', 3, 'a', true));
  assert.equal(hidden.status, 'committed');
  assert.deepEqual(await repository.listPlayers('visible'), []);
  assert.deepEqual(await repository.findPlayer('a'), {
    id: 'a', name: 'New name', nickname: undefined, flag: undefined, createdAt, isHidden: true,
  });
  assert.equal((await owner.query({ kind: 'first', sql: "SELECT player_id FROM x01_match_players WHERE match_id = 'm'" })).player_id, 'a');
  assert.equal((await repository.execute(visibility('restore', 4, 'a', false))).status, 'committed');
  assert.equal((await repository.listPlayers('visible'))[0].id, 'a');
});

test('duplicate player IDs and missing targets roll back revision and receipt writes', async t => {
  const { owner, repository } = await setup(t);
  await repository.execute(create('add', 0, 'a', { name: 'Original' }));
  assert.deepEqual(await repository.execute(create('duplicate', 1, 'a', { name: 'Other' })), {
    status: 'rejected', reason: 'duplicate-player-id',
  });
  for (const command of [edit('edit-missing', 1, 'missing', { name: 'Other' }), visibility('hide-missing', 1, 'missing', true)]) {
    assert.deepEqual(await repository.execute(command), { status: 'rejected', reason: 'player-not-found' });
  }
  const snapshot = await repository.snapshot();
  assert.equal(snapshot.revision, 1);
  assert.deepEqual(snapshot.players.map(player => player.name), ['Original']);
  assert.deepEqual((await owner.query({ kind: 'all', sql: 'SELECT command_id FROM command_receipts' })).map(row => row.command_id), ['add']);
});

test('invalid player commands reject before persistence and cannot change identity or timestamps', async t => {
  const { db, repository } = await setup(t);
  const exec = db.execAsync;
  let begins = 0;
  db.execAsync = async sql => { if (sql === 'BEGIN') begins++; await exec(sql); };
  for (const command of [
    create('', 0, 'a'), create('create', -1, 'a'), create('create', 0, ''), create('create', 0, 'a', { name: '  ' }),
    create('create', 0, 'a', { createdAt: '' }), create('create', 0, 'a', { nickname: 42 }),
    create('create', 0, 'a', { flag: null }), create('create', 0, 'a', { isHidden: 'yes' }),
    create('a\0suffix', 0, 'a'), create('create', 0, 'a\0suffix'), create('create', 0, 'a', { name: '\uD800' }),
    create('create', 0, 'a', { unexpected: 'unknown' }), { ...create('create', 0, 'a'), hidden: true },
    { ...create('create', 0, 'a'), player: undefined }, { ...create('create', 0, 'a'), kind: 'delete' },
    edit('edit', 0, 'a', { id: 'b' }), edit('edit', 0, 'a', { createdAt: 'today' }), edit('edit', 0, 'a', { name: undefined }),
    edit('edit', 0, 'a', { nickname: null }), edit('edit', 0, 'a', []), edit('edit', 0, 'a', null),
    visibility('hide', 0, 'a', 'true'), null,
  ]) {
    await assert.rejects(repository.execute(command), TypeError);
    await assert.rejects(repository.recover(command), TypeError);
  }
  assert.equal(begins, 0);
  assert.deepEqual(await repository.snapshot(), { revision: 0, players: [] });
});

test('a stale revision cannot overwrite a player or take an unused command ID', async t => {
  const { owner, repository } = await setup(t);
  await repository.execute(create('add', 0, 'a', { name: 'Before' }));
  assert.deepEqual(await repository.execute(edit('stale', 0, 'a', { name: 'After' })), { status: 'stale', revision: 1 });
  assert.deepEqual(await repository.execute(create('future', 2, 'b')), { status: 'stale', revision: 1 });
  assert.equal((await repository.findPlayer('a')).name, 'Before');
  assert.equal((await owner.query({ kind: 'first', sql: 'SELECT count(*) AS count FROM command_receipts' })).count, 1);
});

test('concurrent commands at one revision produce one effect and one receipt', async t => {
  const { owner, repository } = await setup(t);
  const results = await Promise.all([repository.execute(create('a', 0, 'a')), repository.execute(create('b', 0, 'b'))]);
  assert.deepEqual(results.map(result => result.status).sort(), ['committed', 'stale']);
  const committed = results.find(result => result.status === 'committed');
  assert.deepEqual(await repository.snapshot(), committed.snapshot);
  assert.equal(committed.snapshot.players.length, 1);
  const receipts = await owner.query({ kind: 'all', sql: 'SELECT command_id, committed_revision FROM command_receipts' });
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].command_id, committed.snapshot.players[0].id);
  assert.equal(receipts[0].committed_revision, 1);
});

test('concurrent duplicate retries and retries after reopening acknowledge the same commit', async t => {
  const { file, db, repository } = await setup(t);
  const command = create('same', 0, 'a');
  const first = await Promise.all([repository.execute(command), repository.execute(command)]);
  assert.equal(first[0].status, 'committed');
  assert.deepEqual(first[0], first[1]);
  await db.closeAsync();
  const reopened = createPlayerRepository(createDatabaseOwner(async () => file.open()));
  assert.deepEqual(await reopened.recover(command), first[0]);
  assert.deepEqual(await reopened.execute(command), first[0]);
  assert.deepEqual((await reopened.snapshot()).players.map(player => player.id), ['a']);
});

test('receipt identity binds the revision, player, values and edit field names', async t => {
  const { repository } = await setup(t);
  await repository.execute(create('add', 0, 'a'));
  // Reusing the ID at the current revision also rolls back the successful revision guard.
  assert.deepEqual(await repository.execute(create('add', 1, 'b')), { status: 'conflict' });
  assert.deepEqual(await repository.execute(create('add', 0, 'a', { name: 'Changed' })), { status: 'conflict' });
  const first = await repository.execute(edit('edit', 1, 'a', { nickname: 'GB' }));
  assert.equal(first.status, 'committed');
  assert.deepEqual(await repository.execute(edit('edit', 1, 'a', { flag: 'GB' })), { status: 'conflict' });
  const both = await repository.execute(edit('both', 2, 'a', { flag: 'PL', nickname: 'Nick' }));
  assert.deepEqual(await repository.execute(edit('both', 2, 'a', { nickname: 'Nick', flag: 'PL' })), both);
  assert.equal((await repository.snapshot()).revision, 3);
  assert.equal(await repository.findPlayer('b'), null);
});

test('failure before commit rolls back all effects and allows retry using the original identity', async t => {
  const { file, db, owner, repository } = await setup(t);
  const exec = db.execAsync;
  const fault = new Error('Simulated failure after statements and before commit');
  db.execAsync = async sql => {
    if (sql === 'COMMIT') {
      db.execAsync = exec;
      assert.equal(db.native.isTransaction, true);
      throw fault;
    }
    await exec(sql);
  };
  const command = create('add', 0, 'a');
  assert.deepEqual(await repository.execute(command), { status: 'retryable', revision: 0, cause: fault });
  assert.deepEqual(await repository.snapshot(), { revision: 0, players: [] });
  assert.deepEqual(await owner.query({ kind: 'all', sql: 'SELECT * FROM command_receipts' }), []);
  const independent = file.open();
  assert.equal((await independent.getFirstAsync('SELECT revision FROM game_revision')).revision, 0);
  assert.deepEqual(await independent.getAllAsync('SELECT * FROM players'), []);
  assert.deepEqual(await independent.getAllAsync('SELECT * FROM command_receipts'), []);
  assert.equal((await repository.recover(command)).status, 'retryable');
  assert.equal((await repository.execute(command)).committedRevision, 1);
});

test('losing the acknowledgement after commit recovers the original receipt and latest projection', { timeout: 5000 }, async t => {
  const { owner, repository } = await setup(t);
  let committed;
  let release;
  const durable = new Promise(resolve => { committed = resolve; });
  const delayed = new Promise(resolve => { release = resolve; });
  const faulty = createPlayerRepository({
    ...owner,
    async transaction(requests) {
      const result = await owner.transaction(requests);
      if (requests[0].kind === 'run') {
        committed();
        await delayed;
        throw new Error('Simulated lost acknowledgement after commit');
      }
      return result;
    },
  });
  const command = create('first', 0, 'a', { name: 'Old name' });
  const pending = faulty.execute(command);
  try {
    await durable;
    assert.equal((await repository.execute(edit('second', 1, 'a', { name: 'New name' }))).status, 'committed');
  } finally {
    release();
  }
  const result = await pending;
  assert.equal(result.status, 'committed');
  assert.equal(result.committedRevision, 1);
  assert.equal(result.snapshot.revision, 2);
  assert.equal(result.snapshot.players[0].name, 'New name');
  assert.deepEqual(await repository.execute(command), result);
});

test('an unreadable acknowledgement stays uncertain until the same command is recovered from disk', async t => {
  const { file, db, owner } = await setup(t);
  const readError = new Error('Simulated unreadable database');
  const faulty = createPlayerRepository({
    ...owner,
    async transaction(requests) {
      if (requests[0].kind === 'first') throw readError;
      await owner.transaction(requests);
      throw new Error('Simulated lost acknowledgement after commit');
    },
  });
  const command = create('add', 0, 'a');
  assert.deepEqual(await faulty.execute(command), { status: 'uncertain', cause: readError });
  assert.deepEqual(await faulty.recover(command), { status: 'uncertain', cause: readError });
  await db.closeAsync();
  const reopened = createPlayerRepository(createDatabaseOwner(async () => file.open()));
  const recovered = await reopened.recover(command);
  assert.equal(recovered.status, 'committed');
  assert.equal(recovered.committedRevision, 1);
  assert.deepEqual(recovered.snapshot.players.map(player => player.id), ['a']);
});

test('a failed BEGIN leaves the command safely retryable at the same durable revision', async t => {
  const { file, db, repository } = await setup(t);
  const exec = db.execAsync;
  const fault = new Error('BEGIN did not reach SQLite');
  db.execAsync = async sql => {
    if (sql === 'BEGIN') { db.execAsync = exec; throw fault; }
    await exec(sql);
  };
  const command = create('add', 0, 'a');
  assert.deepEqual(await repository.execute(command), { status: 'retryable', revision: 0, cause: fault });
  const independent = file.open();
  assert.deepEqual(await independent.getAllAsync('SELECT * FROM command_receipts'), []);
  assert.deepEqual(await independent.getAllAsync('SELECT * FROM players'), []);
  assert.equal((await repository.execute(command)).committedRevision, 1);
});

test('a lost SQLite COMMIT acknowledgement reopens the owner and reconciles the durable receipt', async t => {
  const { file, db, repository } = await setup(t);
  const exec = db.execAsync;
  db.execAsync = async sql => {
    await exec(sql);
    if (sql === 'COMMIT') {
      assert.equal(db.native.isTransaction, false);
      throw new Error('Committed by SQLite before the acknowledgement was lost');
    }
  };
  const command = create('add', 0, 'a');
  assert.equal((await repository.execute(command)).committedRevision, 1);
  assert.equal(db.closed, true);
  assert.equal(file.connections.length, 2);
  const independent = file.open();
  assert.equal((await independent.getFirstAsync('SELECT revision FROM game_revision')).revision, 1);
  assert.equal((await independent.getFirstAsync('SELECT id FROM players')).id, 'a');
  assert.deepEqual((await independent.getAllAsync('SELECT command_id, committed_revision FROM command_receipts'))
    .map(row => ({ ...row })), [{ command_id: 'add', committed_revision: 1 }]);
  assert.equal((await repository.execute(command)).committedRevision, 1);
});

test('an advanced revision without its expected receipt slot is uncertain', async t => {
  const { file, repository } = await setup(t);
  const command = create('add', 0, 'a');
  await repository.execute(command);
  const competitor = create('other', 0, 'b');
  assert.deepEqual(await repository.recover(competitor), { status: 'stale', revision: 1 });
  await file.open().execAsync('DELETE FROM command_receipts'); // Simulate an invariant violation, not a supported operation.
  assert.equal((await repository.recover(command)).status, 'uncertain');
  assert.equal((await repository.execute(competitor)).status, 'uncertain');
  assert.deepEqual((await repository.snapshot()).players.map(player => player.id), ['a']);
});

test('case-sensitive IDs, Unicode and legacy blank IDs keep their exact identity', async t => {
  const { file, repository } = await setup(t);
  const independent = file.open();
  await independent.execAsync("INSERT INTO players (id, name, created_at) VALUES ('', '', '')");
  const name = 'Łukasz 🎯';
  await repository.execute(create('lower', 0, 'a', { name }));
  await repository.execute(create('upper', 1, 'A', { name }));
  assert.deepEqual((await repository.listPlayers()).filter(player => player.name === name).map(player => player.id), ['A', 'a']);
  assert.equal((await repository.findPlayer('A')).name, name);
  assert.equal((await repository.findPlayer('a')).name, name);
  assert.equal((await repository.findPlayer('')).createdAt, '');
  assert.equal((await repository.execute(edit('legacy', 2, '', { name: 'Legacy' }))).committedRevision, 3);
  assert.equal((await independent.getFirstAsync("SELECT name FROM players WHERE id='' ")).name, 'Legacy');
});
