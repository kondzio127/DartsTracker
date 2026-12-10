
const test = require('node:test');
const assert = require('node:assert/strict');
const { now, persistenceFixture, submit, createPlayers } = require('./helpers/persistence.cjs');
const { commandBytes, slotBytes } = require('../build/engine-tests/src/application/pendingCommand.js');

const player = id => ({ kind: 'create', player: { id, name: id, createdAt: now } });
const cases = [
  ['player', player('b'), 'INSERT INTO players', 'SELECT * FROM players'],
  ['x01', { kind: 'start-match', matchId: 'm', legId: 'l', now, config: { playerIds: ['a'], startScore: 301 } },
    'INSERT INTO x01_match_players', 'SELECT * FROM x01_match_players'],
  ['classic', { kind: 'start', workspaceId: 'c', playerIds: ['a'], now }, 'INSERT INTO classic_workspace_players',
    'SELECT * FROM classic_workspace_players'],
  ['standard-practice', { kind: 'start', sessionId: 's', playerIds: ['a'], now }, 'INSERT INTO practice_participants',
    'SELECT * FROM practice_participants'],
];

async function durable(db, query) {
  return {
    revision: (await db.getFirstAsync('SELECT revision FROM game_revision')).revision,
    receipts: (await db.getAllAsync('SELECT * FROM command_receipts ORDER BY committed_revision')).map(row => ({ ...row })),
    rows: (await db.getAllAsync(query)).map(row => ({ ...row })),
  };
}

for (const [domain, fields, dependent, query] of cases) {
  test(domain + ': pre-BEGIN, guarded writes and dependent rollback preserve both durable state and receipts', async t => {
    const f = persistenceFixture(t);
    const c = f.compose();
    await c.recover();
    const revision = await createPlayers(c, ['a']);
    const ownerDb = f.file.connections[0];
    const independent = f.file.open();
    const before = await durable(independent, query);
    const candidate = c.prepare(domain, revision, () => fields);
    const exec = ownerDb.execAsync;
    const run = ownerDb.runAsync;
    let fault;
    ownerDb.execAsync = async sql => {
      if (fault === 'begin' && sql === 'BEGIN') { fault = undefined; throw new Error('pre-BEGIN'); }
      await exec(sql);
    };
    ownerDb.runAsync = async (sql, params) => {
      const result = await run(sql, params);
      if (sql.includes(dependent)) {
        if (fault === 'guard') { fault = undefined; return { ...result, changes: 0 }; }
        if (fault === 'dependent') { fault = undefined; throw new Error('after dependent write'); }
      }
      return result;
    };
    fault = 'begin';
    const interrupted = await c.submit(candidate, c.captureInput(domain));
    assert.ok(['uncertain', 'retryable'].includes(interrupted.status));
    assert.equal((await c.recover()).status, 'retryable');
    for (const point of ['guard', 'dependent']) {
      assert.equal(fault, undefined);
      assert.deepEqual(await durable(independent, query), before);
      assert.equal(c.isBlocked(), true);
      fault = point;
      assert.equal((await c.retryPending()).status, 'retryable');
    }
    assert.equal(fault, undefined);
    assert.deepEqual(await durable(independent, query), before);
    const result = await c.retryPending();
    assert.equal(result.status, 'committed');
    assert.equal(result.acknowledgement.commandId, candidate.command.commandId);
    assert.equal(result.firstAcknowledgement, true);
    const after = await durable(independent, query);
    assert.equal(after.revision, revision + 1);
    assert.equal(after.receipts.at(-1).command_id, candidate.command.commandId);
    assert.equal(after.rows.length, before.rows.length + 1);
  });
}

test('failed rollback quarantines the connection and unresolved journal work stays fenced across a restart', async t => {
  const f = persistenceFixture(t);
  const base = f.ports();
  let unreadable = true;
  let c = f.compose({ ...base, async recover(cmd) {
    if (unreadable) throw new Error('Recovery transport unavailable');
    return base.recover(cmd);
  } });
  await c.recover();
  const revision = await createPlayers(c, ['a']);
  const db = f.file.connections[0];
  const independent = f.file.open();
  const before = await durable(independent, 'SELECT * FROM players');
  const run = db.runAsync;
  const exec = db.execAsync;
  db.runAsync = async (sql, params) => {
    const result = await run(sql, params);
    if (sql.includes('INSERT INTO players')) throw new Error('Interrupted after dependent row');
    return result;
  };
  db.execAsync = async sql => {
    if (sql === 'ROLLBACK') throw new Error('Rollback disconnected');
    return exec(sql);
  };
  const cmd = c.prepare('player', revision, () => player('b'));
  // Also interrupt receipt reads on the replacement owner connection during execute.
  const open = f.file.open;
  f.file.open = () => {
    const next = open();
    const first = next.getFirstAsync;
    next.getFirstAsync = async (...args) => {
      if (unreadable && args[0].includes('SELECT revision FROM game_revision')) throw new Error('Unreadable revision');
      return first(...args);
    };
    return next;
  };
  assert.equal((await c.submit(cmd)).status, 'uncertain');
  assert.equal(db.closed, true);
  assert.deepEqual(await durable(independent, 'SELECT * FROM players'), before);
  assert.equal((await c.recover()).status, 'uncertain');
  assert.equal((await c.retryPending()).status, 'uncertain');
  c = await f.restart();
  assert.equal((await c.recover()).status, 'uncertain');
  assert.equal((await submit(c, 'classic', revision, cases[2][1])).status, 'blocked');
  unreadable = false;
  assert.equal((await c.recover()).status, 'retryable');
  assert.equal((await c.retryPending()).acknowledgement.commandId, cmd.command.commandId);
});

test('lost SQLite COMMIT acknowledgement survives newer writes and deletion of related history', async t => {
  const f = persistenceFixture(t);
  let c = f.compose();
  await c.recover();
  const revision = await createPlayers(c, ['a']);
  const independent = f.file.open();
  const db = f.file.connections[0];
  const exec = db.execAsync;
  const run = db.runAsync;
  let wroteReceipt = false;
  let unreadable = true;
  db.runAsync = async (sql, params) => {
    const result = await run(sql, params);
    if (sql.includes('INSERT INTO command_receipts')) wroteReceipt = true;
    return result;
  };
  db.execAsync = async sql => {
    await exec(sql);
    if (sql === 'COMMIT' && wroteReceipt) throw new Error('Lost acknowledgement after actual SQLite COMMIT');
  };
  const open = f.file.open;
  f.file.open = () => {
    const next = open();
    const first = next.getFirstAsync;
    next.getFirstAsync = async (...args) => {
      if (unreadable && args[0].includes('SELECT revision FROM game_revision')) throw new Error('Unreadable revision');
      return first(...args);
    };
    return next;
  };
  const original = c.prepare('x01', revision, () => cases[1][1]);
  assert.equal((await c.submit(original, c.captureInput('x01'))).status, 'uncertain');
  assert.equal(db.closed, true);
  const originalWrite = await durable(independent, 'SELECT * FROM x01_matches');
  assert.equal(originalWrite.rows[0].id, 'm');
  assert.equal(originalWrite.receipts.at(-1).command_id, original.command.commandId);
  c = await f.restart();
  assert.equal((await c.recover()).status, 'uncertain');
  unreadable = false;
  const outside = f.ports();
  const active = (await f.reads().readOperational()).x01;
  assert.equal((await outside.execute(c.prepare('x01', revision + 1, () => ({ kind: 'abandon-match', context: active.context, now })))).status, 'committed');
  assert.equal((await outside.execute(c.prepare('x01', revision + 2, () => ({ kind: 'delete-match', matchId: 'm' })))).status, 'committed');
  const recovered = await c.recover();
  assert.equal(recovered.status, 'committed');
  assert.equal(recovered.acknowledgement.committedRevision, revision + 1);
  assert.equal(recovered.firstAcknowledgement, true);
  assert.equal(c.publication().coherent.revision, revision + 3);
  assert.equal(c.publication().coherent.x01, null);
  assert.deepEqual((await f.reads().readHistory({ domain: 'x01' })).rows, []);
  const replayed = await c.submit(original, c.captureInput('x01'));
  assert.equal(replayed.status, 'committed');
  assert.equal(replayed.firstAcknowledgement, false);
  assert.equal((await durable(independent, 'SELECT * FROM x01_matches')).receipts.length, revision + 3);
});

for (const [name, operation] of [
  ['missing receipt slot', 'DELETE FROM command_receipts WHERE command_id=?'],
  ['invalid receipt content', "UPDATE command_receipts SET command_content='{}' WHERE command_id=?"],
]) {
  test(name + ' cannot authorise a retry or unlock an unrelated scoring mode', async t => {
    const f = persistenceFixture(t);
    let c = f.compose();
    await c.recover();
    const input = c.prepare('player', 0, () => player('a'));
    await f.journal.compareAndSet(null, slotBytes({ command: commandBytes(input), committedRevision: null }));
    assert.equal((await f.ports().execute(input)).status, 'committed');
    const independent = f.file.open();
    await independent.runAsync(operation, [input.command.commandId]);
    const before = await durable(independent, 'SELECT * FROM players');
    c = await f.restart();
    assert.equal((await c.recover()).status, 'uncertain');
    assert.equal((await c.retryPending()).status, 'uncertain');
    assert.equal((await submit(c, 'classic', 1, cases[2][1])).status, 'blocked');
    assert.equal((await f.reads().readHistory({ domain: 'classic' })).revision, 1);
    assert.deepEqual(await durable(independent, 'SELECT * FROM players'), before);
    assert.ok(await f.journal.read());
  });
}

test('cross-domain identity conflict and invalid command leave durable records and journal unchanged', async t => {
  const f = persistenceFixture(t);
  const c = f.compose();
  await c.recover();
  const input = c.prepare('player', 0, () => player('a'));
  assert.equal((await c.submit(input)).status, 'committed');
  const db = f.file.open();
  const before = await durable(db, 'SELECT * FROM players');
  const conflicting = { domain: 'classic', command: { ...cases[2][1], commandId: input.command.commandId, expectedRevision: 1 } };
  assert.equal((await c.submit(conflicting, c.captureInput('classic'))).status, 'conflict');
  const invalid = await submit(c, 'classic', 1, { ...cases[2][1], maxTarget: -2 });
  assert.equal(invalid.status, 'rejected');
  assert.equal(await f.journal.read(), null);
  assert.deepEqual(await durable(db, 'SELECT * FROM players'), before);
});

test('verified receipt acknowledges a command even while its domain projection is unreadable', async t => {
  const f = persistenceFixture(t);
  const c = f.compose();
  await c.recover();
  await c.refresh(true);
  const db = f.file.connections[0];
  const run = db.runAsync;
  const all = db.getAllAsync;
  let inserted = false;
  let unreadable = true;
  db.runAsync = async (sql, params) => {
    const result = await run(sql, params);
    if (sql.includes('INSERT INTO players')) inserted = true;
    return result;
  };
  db.getAllAsync = async (sql, params) => {
    if (unreadable && inserted && sql.includes('FROM players ORDER BY id')) throw new Error('Player projection is unreadable');
    return all(sql, params);
  };
  const input = c.prepare('player', 0, () => player('a'));
  const result = await c.submit(input);
  assert.equal(result.acknowledgement.commandId, input.command.commandId);
  assert.equal(result.firstAcknowledgement, true);
  assert.equal(c.publication().domains.player, undefined);
  assert.equal(c.publication().revision, 1);
  assert.equal(c.publication().coherent.revision, 0);
  const verify = f.file.open();
  assert.equal((await durable(verify, 'SELECT * FROM players')).rows[0].id, 'a');
  const next = c.prepare('classic', 1, () => cases[2][1]);
  assert.equal(c.needsRestoration(), true);
  assert.deepEqual(await c.submit(next, c.captureInput('classic')), { status: 'blocked' });
  assert.equal((await durable(verify, 'SELECT * FROM classic_workspace')).revision, 1);
  unreadable = false;
  assert.equal(await c.refresh(), true);
  assert.equal(c.isBlocked(), true);
  assert.equal(await c.refresh(true), true);
  assert.equal(c.isBlocked(), false);
  assert.equal(c.publication().coherent.players[0].id, 'a');
  assert.equal((await c.submit(input)).firstAcknowledgement, false);
});
