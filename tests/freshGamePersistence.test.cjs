const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join, dirname, resolve } = require('node:path');
const { spawnSync } = require('node:child_process');
const { fixture } = require('./helpers/sqlite.cjs');
const { now, dart, quick, deferred, submit, createPlayers } = require('./helpers/persistence.cjs');
const { openFreshGameDatabase } = require('../build/engine-tests/src/database/freshGameDatabase.js');
const { createDatabaseOwner } = require('../build/engine-tests/src/database/databaseOwner.js');
const { commandBytes } = require('../build/engine-tests/src/application/pendingCommand.js');

const player = id => ({ kind: 'create', player: { id, name: id, createdAt: now } });
const classic = { kind: 'start', workspaceId: 'classic', playerIds: ['a'], maxTarget: 1, now };
const practice = { kind: 'start', sessionId: 'practice', playerIds: ['a'], now };
const manual = { kind: 'start-match', matchId: 'manual', legId: 'leg', now,
  config: { playerIds: ['a'], startScore: 40, bestOfLegs: 1, visitCompletionPolicy: 'manual' } };
const prepareSql = /^INSERT INTO pending_game_command/;
const gameplaySql = /^INSERT INTO command_receipts/;
const ackSql = /^UPDATE command_receipts SET acknowledged/;
const sealSql = /^UPDATE pending_game_command SET sealed_receipt_id/;
const cleanupSql = /^DELETE FROM pending_game_command/;

function harness(t) {
  let runtime;
  t.after(() => runtime?.close());
  const file = fixture(t);
  const path = join(fs.realpathSync.native(dirname(file.path)), 'fresh #●.db');
  const marker = join(dirname(path), 'installation.json');
  const read = () => fs.existsSync(marker) ? JSON.parse(fs.readFileSync(marker, 'utf8')) : null;
  const write = record => {
    const fd = fs.openSync(marker + '.next', 'w');
    try { fs.writeFileSync(fd, JSON.stringify(record)); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(marker + '.next', marker);
  };
  write({ state: 'new', path });
  let serial = 0;
  const f = {
    path, marker, read, write, file, hook: null,
    binding: {
      read: async () => read(),
      async compareAndSet(expected, next) {
        if (JSON.stringify(read()) !== JSON.stringify(expected)) return false;
        await f.bindingFault?.('before', next);
        write(next);
        await f.bindingFault?.('after', next);
        return true;
      },
    },
    get c() { return runtime.coordinator; },
    async open(useDefaultTransport = false) {
      runtime = await openFreshGameDatabase({
        path, binding: f.binding, metadata: { id: () => 'command-' + ++serial, now: () => now },
        ...(useDefaultTransport ? {} : { connect: uri => {
          assert.equal(new URL(uri).searchParams.get('mode'), 'rw');
          const db = file.open(uri);
          for (const method of ['execAsync', 'runAsync', 'getFirstAsync', 'getAllAsync', 'closeAsync']) {
            const original = db[method];
            db[method] = (...args) => f.hook ? f.hook(method, args, () => original(...args), db) : original(...args);
          }
          return db;
        } }),
      });
      return runtime;
    },
    async close() {
      if (runtime) { await runtime.close(); runtime = undefined; }
    },
    async restart() { await f.close(); return f.open(); },
    inspect(callback) {
      const db = file.open(path);
      try { return callback(db.native); } finally { db.closeAsync(); }
    },
    state() {
      return f.inspect(db => ({
        revision: db.prepare('SELECT revision FROM game_revision').get().revision,
        receipts: db.prepare('SELECT * FROM command_receipts ORDER BY committed_revision').all(),
        pending: db.prepare('SELECT * FROM pending_game_command').get(),
        players: db.prepare('SELECT * FROM players ORDER BY id').all(),
      }));
    },
  };
  return f;
}

function loseCommit(f, target, before = false) {
  let targetRan = false;
  f.hook = async (method, [sql], proceed) => {
    if (targetRan && method === 'execAsync' && sql === 'COMMIT') {
      f.hook = null;
      if (!before) await proceed();
      throw new Error('Interrupted ' + (before ? 'before' : 'after') + ' COMMIT');
    }
    const result = await proceed();
    if ((method === 'runAsync' || method === 'execAsync') && target.test(sql)) targetRan = true;
    return result;
  };
}

async function restore(c) {
  assert.equal(await c.refresh(true), true);
  return c.publication().coherent;
}

test('fresh startup seeds one epoch and reopens the same schema and revision', async t => {
  const f = harness(t);
  const opened = await f.open(true);
  assert.deepEqual(opened.recovery, { status: 'idle' });
  assert.equal(f.read().state, 'established');
  assert.match(opened.authorityEpoch, /^[0-9a-f]{32}$/);
  assert.equal(f.read().epoch, opened.authorityEpoch);
  assert.equal(f.c.isBlocked(), false);
  assert.deepEqual(f.c.publication().coherent.players, []);
  assert.equal(f.c.publication().revision, 0);
  await assert.rejects(f.open(true), /already has an owner/);
  f.inspect(db => {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 6);
    assert.equal(db.prepare('SELECT authority_epoch FROM game_store_identity').get().authority_epoch, opened.authorityEpoch);
    assert.equal(db.prepare('SELECT payload_version FROM practice_format').get().payload_version, 1);
    assert.deepEqual(db.prepare('SELECT last_position FROM game_history_order ORDER BY domain').all().map(r => r.last_position), [0, 0]);
    for (const table of ['historical_archive', 'historical_import_manifest', 'historical_authority', 'pending_game_command', 'command_receipts']) {
      assert.equal(db.prepare('SELECT count(*) hits FROM ' + table).get().hits, 0, table);
    }
  });
  await f.close();
  const reopened = await f.open(true);
  assert.equal(reopened.authorityEpoch, opened.authorityEpoch);
  assert.equal(reopened.coordinator.publication().revision, 0);
  assert.deepEqual(await opened.coordinator.recover(), { status: 'blocked' });
});

for (const [point, durable, next] of [
  ['reservation', false, 'refuse'],
  ['migration rollback', false, 'refuse'],
  ['migration commit', true, 'establish'],
  ['establishment before CAS', true, 'establish'],
  ['establishment after CAS', true, 'reopen'],
]) {
  test('interrupted first initialization at ' + point, async t => {
    const f = harness(t);
    if (point === 'reservation') {
      f.bindingFault = (phase, value) => {
        if (value.state === 'provisioning' && phase === 'after') throw new Error('Lost provisioning acknowledgement');
      };
    } else if (point.startsWith('migration')) {
      loseCommit(f, /^INSERT INTO game_store_identity/, !durable);
    } else {
      f.bindingFault = (phase, value) => {
        if (value.state === 'established' && point.includes(phase)) throw new Error('Interrupted establishment');
      };
    }
    await assert.rejects(f.open(), /acknowledgement|Interrupted|transaction outcome/);
    f.bindingFault = undefined;
    assert.equal(f.read().state, next === 'reopen' ? 'established' : 'provisioning');
    const epoch = f.read().epoch;
    if (next === 'refuse') {
      const before = fs.existsSync(f.path) ? fs.readFileSync(f.path) : null;
      await assert.rejects(f.open(), /missing|schema 006/);
      assert.deepEqual(fs.existsSync(f.path) ? fs.readFileSync(f.path) : null, before);
      return;
    }
    const reopened = await f.open();
    assert.equal(reopened.authorityEpoch, epoch);
    assert.equal(f.read().state, 'established');
    assert.equal(f.c.publication().revision, 0);
  });
}

for (const [name, mutate, reason] of [
  ['missing', f => fs.unlinkSync(f.path), /missing/],
  ['corrupt', f => fs.writeFileSync(f.path, 'Invalid SQLite format'.repeat(32)), /database/],
  ['wrong epoch', f => f.write({ ...f.read(), epoch: '0'.repeat(32) }), /identity mismatch/],
  ['missing marker', f => fs.unlinkSync(f.marker), /binding is missing/],
  ['new marker beside a database', f => f.write({ state: 'new', path: f.path }), /already exists/],
  ['newer schema', f => f.inspect(db => db.exec('PRAGMA user_version=7')), /newer/],
  ['missing journal table', f => f.inspect(db => db.exec('DROP TABLE pending_game_command')), /schema/],
  ['missing journal guard', f => f.inspect(db => db.exec('DROP TRIGGER pending_game_command_pins_receipt')), /schema/],
]) {
  test('established ' + name + ' fails closed and preserves the file', async t => {
    const f = harness(t);
    await f.open();
    await f.close();
    mutate(f);
    const before = fs.existsSync(f.path) ? fs.readFileSync(f.path) : null;
    await assert.rejects(f.open(), reason);
    assert.deepEqual(fs.existsSync(f.path) ? fs.readFileSync(f.path) : null, before);
  });
}

test('schema 005 and a nonempty provisioning baseline cannot acquire fresh authority', async t => {
  const f = harness(t);
  const path = f.path;
  const owner = createDatabaseOwner(async () => f.file.open(path));
  await owner.initialize();
  await owner.close();
  f.write({ path, epoch: '1'.repeat(32), state: 'established' });
  await assert.rejects(f.open(), /schema 006/);
  assert.equal(f.inspect(db => db.prepare('PRAGMA user_version').get().user_version), 5);
  fs.unlinkSync(path);
  f.write({ path, state: 'new' });
  await f.open();
  await createPlayers(f.c, ['a']);
  await f.close();
  f.write({ ...f.read(), state: 'provisioning' });
  await assert.rejects(f.open(), /fresh baseline/);
  assert.equal(f.state().players.length, 1);
});

for (const before of [true, false]) {
  test('prepare COMMIT interruption ' + (before ? 'before' : 'after') + ' durability', async t => {
    const f = harness(t);
    await f.open();
    const input = f.c.prepare('player', 0, () => player('a'));
    loseCommit(f, prepareSql, before);
    assert.equal((await f.c.submit(input)).status, 'uncertain');
    assert.equal(f.c.isBlocked(), true);
    const prepared = f.state();
    assert.equal(prepared.revision, 0);
    assert.deepEqual(prepared.receipts, []);
    assert.equal(prepared.pending?.command_id, before ? undefined : input.command.commandId);
    const reopened = await f.restart();
    assert.equal(reopened.recovery.status, before ? 'idle' : 'retryable');
    if (before) return;
    assert.equal(Buffer.from(prepared.pending.command_bytes).toString('utf8'), commandBytes(input));
    assert.equal((await f.c.recover()).status, 'retryable');
    assert.equal((await submit(f.c, 'classic', 0, classic)).status, 'blocked');
    const result = await f.c.retryPending();
    assert.equal(result.acknowledgement.commandId, input.command.commandId);
    assert.equal(f.state().revision, 1);
    assert.equal(f.state().players[0].created_at, now);
    assert.equal((await f.c.submit(input)).firstAcknowledgement, false);
    assert.equal(f.state().receipts.length, 1);
  });
}

test('a confirmed gameplay rollback retains the exact slot and permits one explicit retry', async t => {
  const f = harness(t);
  await f.open();
  const input = f.c.prepare('player', 0, () => player('a'));
  f.hook = async (method, [sql], proceed) => {
    const result = await proceed();
    if (method === 'runAsync' && /^INSERT INTO players/.test(sql)) { f.hook = null; throw new Error('Dependent write failed'); }
    return result;
  };
  assert.equal((await f.c.submit(input)).status, 'retryable');
  const rolledBack = f.state();
  assert.equal(rolledBack.revision, 0);
  assert.deepEqual(rolledBack.players, []);
  assert.deepEqual(rolledBack.receipts, []);
  assert.equal(Buffer.from(rolledBack.pending.command_bytes).toString(), commandBytes(input));
  assert.equal((await f.c.retryPending()).status, 'committed');
  assert.equal((await f.c.retryPending()).status, 'idle');
  assert.equal(f.state().receipts.length, 1);
});

test('failed rollback closes the writer and unreadable replacement stays locked across domains', async t => {
  const f = harness(t);
  await f.open();
  const input = f.c.prepare('player', 0, () => player('a'));
  const writer = f.file.connections.at(-1);
  f.hook = async (method, [sql], proceed, db) => {
    if (db === writer && method === 'execAsync' && sql === 'ROLLBACK') throw new Error('Rollback transport failed');
    if (db !== writer && method === 'getFirstAsync' && /SELECT revision FROM game_revision/.test(sql)) throw new Error('Unreadable revision');
    const result = await proceed();
    if (method === 'runAsync' && /^INSERT INTO players/.test(sql)) throw new Error('Dependent write failed');
    return result;
  };
  assert.ok(['uncertain', 'quarantined'].includes((await f.c.submit(input)).status));
  assert.equal(writer.closed, true);
  assert.equal(f.state().revision, 0);
  assert.equal(f.state().pending.command_id, input.command.commandId);
  assert.equal((await f.restart()).recovery.status, 'quarantined');
  assert.equal((await f.c.retryPending()).status, 'quarantined');
  for (const [domain, fields] of [['x01', manual], ['classic', classic], ['standard-practice', practice]]) {
    assert.equal((await submit(f.c, domain, 0, fields)).status, 'blocked');
  }
  f.hook = null;
  assert.equal((await f.c.recover()).status, 'retryable');
  assert.equal((await f.c.retryPending()).status, 'committed');
});

for (const [phase, target, before, acknowledged, sealed, hasSlot] of [
  ['gameplay COMMIT response', gameplaySql, false, 1, false, false],
  ['acknowledgement rollback', ackSql, true, 0, false, true],
  ['seal COMMIT response', sealSql, false, 1, true, true],
  ['cleanup rollback', cleanupSql, true, 1, true, true],
  ['cleanup COMMIT response', cleanupSql, false, 1, false, false],
]) {
  test('restart reconciles ' + phase + ' without replay', async t => {
    const f = harness(t);
    await f.open();
    const input = f.c.prepare('player', 0, () => player('a'));
    loseCommit(f, target, before);
    const result = await f.c.submit(input);
    const committed = f.state();
    assert.equal(committed.revision, 1);
    assert.equal(committed.players.length, 1);
    assert.equal(committed.receipts[0].acknowledged, acknowledged);
    assert.equal(Boolean(committed.pending), hasSlot);
    assert.equal(Boolean(committed.pending?.sealed_receipt_id), sealed);
    assert.ok(['uncertain', 'committed'].includes(result.status));
    const reopened = await f.restart();
    assert.equal(reopened.recovery.status, hasSlot ? 'committed' : 'idle');
    if (hasSlot) assert.equal(reopened.recovery.firstAcknowledgement, !acknowledged);
    assert.equal((await f.c.recover()).status, 'idle');
    assert.equal((await f.c.submit(input)).firstAcknowledgement, false);
    assert.equal(f.state().receipts[0].acknowledged, 1);
    assert.equal(f.state().receipts.length, 1);
    assert.equal(f.state().pending, undefined);
  });
}

test('receipt proof can acknowledge while coherent restoration continues to lock gameplay', async t => {
  const f = harness(t);
  await f.open();
  const input = f.c.prepare('player', 0, () => player('a'));
  let dispatched = false;
  f.hook = async (method, [sql], proceed) => {
    if (dispatched && method === 'getAllAsync' && /FROM players ORDER BY id/.test(sql)) throw new Error('Unreadable projection');
    const result = await proceed();
    if (method === 'runAsync' && gameplaySql.test(sql)) dispatched = true;
    return result;
  };
  const result = await f.c.submit(input);
  assert.equal(result.status, 'committed');
  assert.equal(f.state().receipts[0].acknowledged, 1);
  assert.equal(f.state().pending, undefined);
  assert.equal(f.c.needsRestoration(), true);
  assert.equal((await submit(f.c, 'classic', 1, classic)).status, 'blocked');
  assert.equal((await f.c.recover()).status, 'quarantined');
  f.hook = null;
  assert.equal((await f.c.recover()).status, 'idle');
  assert.equal(f.c.publication().coherent.players[0].id, 'a');
});

for (const [label, tamper] of [
  ['malformed UTF-8', db => db.exec("UPDATE pending_game_command SET command_bytes=x'ff'")],
  ['conflicting repository', db => db.exec("UPDATE pending_game_command SET repository='x01'")],
  ['advanced revision without a receipt', db => db.exec('UPDATE game_revision SET revision=1')],
]) {
  test(label + ' cannot clear the journal or authorize retry', async t => {
    const f = harness(t);
    await f.open();
    loseCommit(f, prepareSql);
    assert.equal((await submit(f.c, 'player', 0, player('a'))).status, 'uncertain');
    await f.close();
    f.inspect(tamper);
    const before = f.state();
    assert.equal((await f.open()).recovery.status, 'quarantined');
    assert.equal((await f.c.retryPending()).status, 'quarantined');
    assert.equal((await submit(f.c, 'x01', 0, manual)).status, 'blocked');
    assert.deepEqual(f.state(), before);
  });
}

test('missing pending metadata cannot hide an unacknowledged receipt', async t => {
  const f = harness(t);
  await f.open();
  loseCommit(f, ackSql, true);
  assert.equal((await submit(f.c, 'player', 0, player('a'))).status, 'uncertain');
  await f.close();
  f.inspect(db => db.exec('DELETE FROM pending_game_command'));
  assert.equal((await f.open()).recovery.status, 'quarantined');
  assert.equal((await f.c.retryPending()).status, 'quarantined');
  assert.equal(f.c.publication().coherent, undefined);
  await assert.rejects(f.c.refresh(), /receipt/);
  await assert.rejects(f.c.loadHistory({ domain: 'classic' }), /receipt/);
  assert.equal(f.state().revision, 1);
  assert.equal(f.state().receipts[0].acknowledged, 0);
});

test('pending commands protect both their own receipt and a competing receipt in the expected slot', async t => {
  const f = harness(t);
  await f.open();
  loseCommit(f, ackSql, true);
  assert.equal((await submit(f.c, 'player', 0, player('a'))).status, 'uncertain');
  assert.throws(() => f.inspect(db => db.exec('DELETE FROM command_receipts')), /needed by a pending command/);
  assert.equal((await f.c.recover()).status, 'committed');
  loseCommit(f, prepareSql);
  assert.equal((await submit(f.c, 'classic', 0, classic)).status, 'uncertain');
  assert.throws(() => f.inspect(db => db.exec('DELETE FROM command_receipts')), /needed by a pending command/);
  assert.equal((await f.restart()).recovery.status, 'stale');
  assert.equal(f.c.isBlocked(), false);
  assert.equal(f.c.publication().coherent.revision, 1);
  assert.equal(f.state().pending, undefined);
  assert.equal(f.state().receipts.length, 1);
});

test('pending BLOB equality is enforced inside the gameplay write transaction', async t => {
  const f = harness(t);
  await f.open();
  await createPlayers(f.c, ['a']);
  const first = f.c.prepare('player', 1, () => ({ kind: 'edit', playerId: 'a', changes: { name: 'Changed' } }));
  const alternate = { ...first, command: { ...first.command, changes: { name: 'Changed', nickname: undefined } } };
  const bytes = Buffer.from(commandBytes(alternate));
  assert.notEqual(commandBytes(first), commandBytes(alternate));
  f.hook = async (method, [sql], proceed, db) => {
    const result = await proceed();
    if (method === 'execAsync' && sql === 'BEGIN IMMEDIATE') {
      f.hook = null;
      db.native.prepare('UPDATE pending_game_command SET command_bytes=?').run(bytes);
    }
    return result;
  };
  assert.equal((await f.c.submit(first)).status, 'quarantined');
  assert.equal(f.state().revision, 1);
  assert.equal(f.state().players[0].name, 'a');
  assert.equal(Buffer.from(f.state().pending.command_bytes).toString(), commandBytes(first));
  assert.equal((await f.c.retryPending()).status, 'committed');
  assert.equal(f.state().players[0].name, 'Changed');
});

test('competing domains serialize, stale commands do not advance revision, and acknowledged ID conflicts settle', async t => {
  const f = harness(t);
  await f.open();
  await createPlayers(f.c, ['a']);
  const c = f.c;
  const first = c.prepare('classic', 1, () => classic);
  const competitor = c.prepare('standard-practice', 1, () => practice);
  const outcomes = await Promise.all([c.submit(first), c.submit(competitor)]);
  assert.deepEqual(outcomes.map(result => result.status), ['committed', 'stale']);
  assert.equal(f.state().revision, 2);
  const conflict = { ...competitor, command: { ...competitor.command, commandId: first.command.commandId } };
  assert.equal((await c.submit(conflict)).status, 'conflict');
  assert.equal((await c.submit(first)).firstAcknowledgement, false);
  assert.equal((await submit(c, 'standard-practice', 2, practice)).status, 'committed');
  assert.equal(f.state().revision, 3);
});

test('a revoked scoring lease cannot dispatch after slow preparation', async t => {
  const f = harness(t);
  await f.open();
  await createPlayers(f.c, ['a']);
  await submit(f.c, 'classic', 1, classic);
  const c = f.c;
  const context = (await restore(c)).classic.context;
  const lease = c.captureInput('classic');
  const entered = deferred();
  const resume = deferred();
  f.hook = async (method, [sql], proceed) => {
    if (method === 'runAsync' && prepareSql.test(sql)) {
      entered.resolve();
      await resume.promise;
    }
    return proceed();
  };
  const cmd = c.prepare('classic', 2, () => ({ kind: 'dart', context, hit: true, historyId: 'won', now }));
  const outcome = c.submit(cmd, lease);
  await entered.promise;
  c.invalidateInput('classic');
  resume.resolve();
  assert.deepEqual(await outcome, { status: 'rejected', reason: 'stale-ui-input' });
  assert.equal(f.state().revision, 2);
  assert.equal(f.state().pending, undefined);
});

test('reopen restores Manual checkout, Classic winning Undo and Standard paused and review workspaces', async t => {
  const f = harness(t);
  await f.open();
  let revision = await createPlayers(f.c, ['a']);
  const step = async (domain, fields) => {
    const result = await submit(f.c, domain, revision, fields);
    assert.equal(result.status, 'committed', JSON.stringify(result));
    revision++;
  };
  await step('x01', manual);
  await step('classic', classic);
  await step('standard-practice', practice);
  let data = await restore(f.c);
  const metadata = { visitId: 'checkout-visit', nextLegId: 'next-leg', now };
  await step('x01', { kind: 'record-dart', context: data.x01.context, input: dart(20, 2), metadata });
  await step('classic', { kind: 'dart', context: data.classic.context, hit: true, historyId: 'winning-classic', now });
  await step('standard-practice', { kind: 'record', context: data.activePractice.workspace.input, input: quick(true), now });
  data = await restore(f.c);
  await step('standard-practice', { kind: 'pause', context: data.practice.workspace.token });
  const paused = await restore(f.c);
  assert.deepEqual((await f.restart()).coordinator.publication().coherent, paused);
  assert.equal(paused.activeX01.leg.turnStatus, 'CHECKOUT');
  assert.equal(paused.activeX01.leg.visits.length, 0);
  assert.equal(paused.activeX01.draft.length, 1);
  assert.equal(paused.classic.winnerPlayerId, 'a');
  assert.equal(paused.classic.statesByPlayer.a.dartsThrown, 1);
  assert.equal(paused.activePractice.current.status, 'paused');
  assert.equal(paused.activePractice.current.attempts.length, 1);
  await step('x01', { kind: 'confirm-visit', context: paused.x01.context, metadata });
  await step('classic', { kind: 'undo', context: paused.classic.context });
  await step('standard-practice', { kind: 'resume', context: paused.practice.workspace.token });
  data = await restore(f.c);
  assert.equal(data.classic.statesByPlayer.a.dartsThrown, 0);
  assert.equal(data.classic.completedSessionId, undefined);
  for (let target = 2; target <= 20; target++) {
    assert.equal(data.activePractice.workspace.input.target.segment, target);
    await step('standard-practice', { kind: 'record', context: data.activePractice.workspace.input, input: quick(true), now });
    data = await restore(f.c);
  }
  const review = (await f.restart()).coordinator.publication().coherent;
  assert.deepEqual(review, data);
  assert.equal(review.activePractice.review.status, 'completed');
  assert.equal(review.activePractice.review.attempts.length, 20);
  for (const domain of ['x01', 'classic', 'standard-practice']) assert.equal(await f.c.loadHistory({ domain }), true);
  const archive = f.c.publication().histories;
  assert.equal(archive.x01.rows[0].status, 'COMPLETED');
  assert.equal(archive.x01.rows[0].legs[0].visits[0].totalScore, 40);
  assert.equal(archive.x01.rows[0].legs[0].visits[0].isCheckout, true);
  assert.deepEqual(archive.classic.rows, []);
  await step('standard-practice', { kind: 'undo-winning', context: review.practice.workspace.token });
  assert.equal((await restore(f.c)).activePractice.current.attempts.length, 19);
});

for (const committed of [false, true]) test('process exit after ' + (committed ? 'gameplay COMMIT' : 'prepare COMMIT') + ' preserves the original command', async t => {
  const f = harness(t);
  await f.open();
  await f.close();
  const program = `
    const fs = require('node:fs');
    const { DatabaseSync } = require('node:sqlite');
    const { openFreshGameDatabase } = require(process.argv[1]);
    const path = process.argv[2], marker = process.argv[3], write = process.argv[5];
    const { commandBytes } = require(process.argv[4]);
    (async () => {
      const runtime = await openFreshGameDatabase({
        path, binding: { read: async () => JSON.parse(fs.readFileSync(marker)), compareAndSet: async () => false },
        metadata: { id: () => 'interrupted-command', now: () => '2025-08-19T09:30:00.137+01:00' },
        connect(uri) {
          const db = new DatabaseSync(uri);
          let prepared = false;
          return {
            async execAsync(sql) { db.exec(sql); if (prepared && sql === 'COMMIT') process.exit(39); },
            async runAsync(sql, params) {
              const result = db.prepare(sql).run(...params);
              if (sql.startsWith(write)) prepared = true;
              return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
            },
            async getFirstAsync(sql, params = []) { return db.prepare(sql).get(...params) ?? null; },
            async getAllAsync(sql, params = []) { return db.prepare(sql).all(...params); },
            async closeAsync() { db.close(); },
            async isInTransactionAsync() { return db.isTransaction; },
          };
        },
      });
      const c = runtime.coordinator;
      const input = c.prepare('player', 0, ({ now }) => ({ kind: 'create', player: { id: 'a', name: 'Å 🎯', createdAt: now, nickname: undefined } }));
      fs.writeSync(1, commandBytes(input) + '\\n');
      await c.submit(input);
      process.exit(1);
    })().catch(error => { console.error(error); process.exit(2); });`;
  const child = spawnSync(process.execPath, ['-e', program,
    resolve('build/engine-tests/src/database/freshGameDatabase.js'), f.path, f.marker,
    resolve('build/engine-tests/src/application/pendingCommand.js'),
    committed ? 'INSERT INTO command_receipts' : 'INSERT INTO pending_game_command'], { encoding: 'utf8' });
  assert.equal(child.status, 39, child.stderr);
  assert.equal(f.state().revision, committed ? 1 : 0);
  assert.equal(Buffer.from(f.state().pending.command_bytes).toString(), child.stdout.trimEnd());
  const { recovery } = await f.open();
  assert.equal(recovery.status, committed ? 'committed' : 'retryable');
  const settled = committed ? recovery : await f.c.retryPending();
  assert.equal(settled.acknowledgement.commandId, 'interrupted-command');
  assert.equal(settled.firstAcknowledgement, true);
  assert.equal((await f.c.recover()).status, 'idle');
  assert.equal(f.state().receipts.length, 1);
  assert.equal(f.state().players[0].created_at, now);
  assert.equal(f.state().players[0].name, 'Å 🎯');
});

test('records desktop transaction and startup timings', async t => {
  const f = harness(t);
  const elapsed = start => performance.now() - start;
  const start = performance.now();
  await f.open();
  const initialize = elapsed(start);
  const samples = { preparation: [], gameplay: [], acknowledgement: [], cleanup: [] };
  let begin;
  let phase;
  f.hook = async (method, [sql], proceed) => {
    if (method === 'execAsync' && (sql === 'BEGIN' || sql === 'BEGIN IMMEDIATE')) {
      begin = performance.now();
      phase = undefined;
    } else if (method === 'runAsync') {
      if (prepareSql.test(sql)) phase = 'preparation';
      if (gameplaySql.test(sql)) phase = 'gameplay';
      if (ackSql.test(sql)) phase = 'acknowledgement';
      if (cleanupSql.test(sql)) phase = 'cleanup';
    }
    const result = await proceed();
    if (phase && method === 'execAsync' && sql === 'COMMIT') samples[phase].push(elapsed(begin));
    return result;
  };
  await createPlayers(f.c, Array.from({ length: 12 }, (_, i) => 'player-' + i));
  await f.close();
  const opening = performance.now();
  await f.open();
  const reopen = elapsed(opening);
  loseCommit(f, sealSql);
  assert.equal((await submit(f.c, 'player', 12, player('recovery'))).status, 'uncertain');
  await f.close();
  const recovering = performance.now();
  assert.equal((await f.open()).recovery.status, 'committed');
  const milliseconds = n => Number(n.toFixed(2));
  const averages = Object.fromEntries(Object.entries(samples).map(([name, values]) => {
    assert.equal(values.length, 12);
    return [name, milliseconds(values.reduce((sum, n) => sum + n, 0) / values.length)];
  }));
  t.diagnostic(JSON.stringify({ node: process.version, initialize: milliseconds(initialize),
    reopen: milliseconds(reopen), recovery: milliseconds(elapsed(recovering)), ...averages }));
});

test('foreign epoch with a hot WAL is refused without opening a writer or checkpointing', async t => {
  const f = harness(t);
  await f.open();
  await f.close();
  const source = f.path + '.source';
  fs.copyFileSync(f.path, source);
  const writer = f.file.open(source);
  writer.native.exec('PRAGMA wal_autocheckpoint=0; UPDATE practice_format SET payload_version=2');
  fs.copyFileSync(source, f.path);
  fs.copyFileSync(source + '-wal', f.path + '-wal');
  assert.ok(fs.statSync(f.path + '-wal').size > 32);
  f.write({ ...f.read(), epoch: '0'.repeat(32) });
  const paths = [f.path, f.path + '-wal'];
  const before = paths.map(path => fs.readFileSync(path));
  const connections = f.file.connections.length;
  await assert.rejects(f.open(), /identity mismatch/);
  paths.forEach((path, index) => assert.ok(fs.existsSync(path) && before[index].equals(fs.readFileSync(path)),
    'read-only refusal must preserve ' + path));
  assert.equal(f.file.connections.length, connections, 'do not request a write-capable connection');
});

for (const [name, suffix, contents] of [
  ['orphan SHM', '-shm', Buffer.alloc(32768)],
  ['invalid nonempty WAL', '-wal', Buffer.alloc(64)],
  ['unexpected rollback journal', '-journal', Buffer.alloc(1024)],
]) test(`established installation refuses ${name} and preserves the evidence`, async t => {
  const f = harness(t);
  await f.open();
  await f.close();
  const original = fs.readFileSync(f.path);
  fs.writeFileSync(f.path + suffix, contents);
  const connections = f.file.connections.length;
  await assert.rejects(f.open(), /sidecar|WAL|journal/);
  assert.equal(f.file.connections.length, connections);
  assert.deepEqual(fs.readFileSync(f.path), original);
  assert.deepEqual(fs.readFileSync(f.path + suffix), contents);
});

test('ordinary owner with the fresh migration list cannot mutate a version 006 installation', async t => {
  const f = harness(t);
  await f.open();
  await f.close();
  const { freshGameMigrations } = require('../build/engine-tests/src/database/migrations.js');
  const ordinary = createDatabaseOwner(async () => f.file.open(f.path), freshGameMigrations);
  try {
    await assert.rejects(ordinary.query({ kind: 'run', sql: 'UPDATE game_revision SET revision=1' }), /fresh ownership/);
    assert.equal(f.state().revision, 0);
  } finally { await ordinary.close(); }
});

test('mislabeling schema 006 as 005 does not grant an ordinary owner write access', async t => {
  const f = harness(t);
  await f.open();
  await f.close();
  f.inspect(db => db.exec('PRAGMA user_version=5'));
  const ordinary = createDatabaseOwner(async () => f.file.open(f.path));
  try {
    await assert.rejects(ordinary.query({ kind: 'run', sql: 'UPDATE game_revision SET revision=1' }), /fresh ownership/);
    assert.equal(f.state().revision, 0);
  } finally { await ordinary.close(); }
});

test('revoking the trusted binding after durable preparation prevents gameplay dispatch', async t => {
  const f = harness(t);
  const opened = await f.open();
  const original = f.read();
  const input = f.c.prepare('player', 0, () => player('a'));
  let prepared = false;
  f.hook = async (method, [sql], proceed) => {
    const result = await proceed();
    if (method === 'runAsync' && prepareSql.test(sql)) prepared = true;
    if (prepared && method === 'execAsync' && sql === 'COMMIT') {
      f.hook = null;
      f.write({ ...original, epoch: '0'.repeat(32) });
    }
    return result;
  };
  assert.equal((await f.c.submit(input)).status, 'uncertain');
  assert.equal((await f.c.recover()).status, 'quarantined');
  assert.equal(f.c.isBlocked(), true);
  assert.deepEqual(await f.c.submit(f.c.prepare('classic', 0, () => classic)), { status: 'blocked' });
  const interrupted = f.state();
  assert.equal(interrupted.revision, 0);
  assert.equal(interrupted.receipts.length, 0);
  assert.deepEqual(interrupted.pending.command_bytes, Uint8Array.from(Buffer.from(commandBytes(input))));
  await f.close();
  assert.deepEqual(await opened.coordinator.retryPending(), { status: 'blocked' });
  f.write(original);
  assert.equal((await f.open()).recovery.status, 'retryable');
  assert.equal((await f.c.retryPending()).status, 'committed');
  assert.equal(f.state().revision, 1);
});

test('concurrent first opens admit only the owner that reserved provisioning', async t => {
  const f = harness(t);
  const entered = deferred();
  const resume = deferred();
  let reservations = 0;
  f.bindingFault = async (phase, record) => {
    if (phase !== 'before' || record.state !== 'provisioning') return;
    reservations++;
    entered.resolve();
    await resume.promise;
  };
  const first = f.open();
  try {
    await entered.promise;
    await assert.rejects(f.open(true), /already has an owner/);
    assert.deepEqual(f.read(), { state: 'new', path: f.path });
    assert.equal(fs.existsSync(f.path), false);
  } finally { resume.resolve(); }
  assert.equal((await first).authorityEpoch, f.read().epoch);
  assert.equal(reservations, 1);
  assert.equal(f.state().revision, 0);
});

test('disposal drains a committed Manual checkout with a lost response and drops a queued Classic Undo', async t => {
  const f = harness(t);
  const opened = await f.open();
  const c = opened.coordinator;
  let revision = await createPlayers(c, ['a']);
  const step = async (domain, fields) => {
    assert.equal((await submit(c, domain, revision++, fields)).status, 'committed');
  };
  await step('x01', manual);
  await step('classic', classic);
  let data = await restore(c);
  const metadata = { visitId: 'dispose-visit', nextLegId: 'next-leg', now };
  await step('x01', { kind: 'record-dart', context: data.x01.context, input: dart(20, 2), metadata });
  await step('classic', { kind: 'dart', context: data.classic.context, hit: true, historyId: 'dispose-win', now });
  data = await restore(c);
  const input = c.prepare('x01', revision, () => ({ kind: 'confirm-visit', context: data.x01.context, metadata }));
  const undo = c.prepare('classic', revision, () => ({ kind: 'undo', context: data.classic.context }));
  const classicLease = c.captureInput('classic');
  const entered = deferred();
  const resume = deferred();
  let wroteReceipt = false;
  f.hook = async (method, [sql], proceed) => {
    const result = await proceed();
    if (method === 'runAsync' && gameplaySql.test(sql)) wroteReceipt = true;
    if (wroteReceipt && method === 'execAsync' && sql === 'COMMIT') {
      f.hook = null;
      entered.resolve();
      await resume.promise;
      throw new Error('Caller lost the already durable checkout response');
    }
    return result;
  };
  const dispatched = c.submit(input, c.captureInput('x01'));
  let queued;
  let closing;
  try {
    await entered.promise;
    queued = c.submit(undo, classicLease);
    closing = f.close();
    await assert.rejects(f.open(), /already has an owner/);
  } finally { resume.resolve(); }
  const outcome = await dispatched;
  assert.equal(outcome.status, 'committed');
  assert.equal(outcome.acknowledgement.commandId, input.command.commandId);
  assert.equal(outcome.cleanupPending, false);
  assert.deepEqual(await queued, { status: 'blocked' });
  await closing;
  assert.equal(await c.refresh(true), false);
  await f.open();
  const durable = f.state();
  assert.equal(durable.revision, revision + 1);
  assert.equal(durable.pending, undefined);
  assert.equal(durable.receipts.filter(row => row.command_id === input.command.commandId && row.acknowledged === 1).length, 1);
  assert.equal(durable.receipts.some(row => row.command_id === undo.command.commandId), false);
  await f.c.loadHistory({ domain: 'x01' });
  const visits = f.c.publication().histories.x01.rows[0].legs[0].visits;
  assert.equal(visits.length, 1);
  assert.equal(visits[0].totalScore, 40);
  assert.equal(f.c.publication().coherent.classic.winnerPlayerId, 'a');
});

test('Classic winning Undo with a lost seal response is acknowledged only once after reopening', async t => {
  const f = harness(t);
  await f.open();
  let revision = await createPlayers(f.c, ['a']);
  assert.equal((await submit(f.c, 'classic', revision++, classic)).status, 'committed');
  let data = await restore(f.c);
  assert.equal((await submit(f.c, 'classic', revision++, {
    kind: 'dart', context: data.classic.context, hit: true, historyId: 'undo-win', now,
  })).status, 'committed');
  data = await restore(f.c);
  const input = f.c.prepare('classic', revision, () => ({ kind: 'undo', context: data.classic.context }));
  loseCommit(f, sealSql);
  assert.equal((await f.c.submit(input, f.c.captureInput('classic'))).status, 'uncertain');
  const sealed = f.state();
  assert.equal(sealed.revision, revision + 1);
  assert.equal(sealed.pending.sealed_receipt_id, input.command.commandId);
  assert.equal(sealed.receipts.at(-1).acknowledged, 1);
  const reopened = await f.restart();
  assert.equal(reopened.recovery.status, 'committed');
  assert.equal(reopened.recovery.firstAcknowledgement, false);
  assert.equal(reopened.coordinator.publication().coherent.classic.statesByPlayer.a.dartsThrown, 0);
  assert.equal(f.state().pending, undefined);
  assert.equal(f.state().revision, revision + 1);
  await f.c.loadHistory({ domain: 'classic' });
  assert.deepEqual(f.c.publication().histories.classic.rows, []);
});

test('Standard completion survives lost cleanup without duplicating the review or twentieth attempt', async t => {
  const f = harness(t);
  await f.open();
  let revision = await createPlayers(f.c, ['a']);
  assert.equal((await submit(f.c, 'standard-practice', revision++, practice)).status, 'committed');
  for (let target = 1; target < 20; target++) {
    const data = await restore(f.c);
    const context = data.activePractice.workspace.input;
    assert.equal(context.target.segment, target);
    const outcome = await submit(f.c, 'standard-practice', revision++, { kind: 'record', context, input: quick(true), now });
    assert.equal(outcome.status, 'committed');
  }
  const data = await restore(f.c);
  const input = f.c.prepare('standard-practice', revision, () => ({
    kind: 'record', context: data.activePractice.workspace.input, input: quick(true), now,
  }));
  loseCommit(f, cleanupSql);
  const outcome = await f.c.submit(input, f.c.captureInput('standard-practice'));
  assert.equal(outcome.status, 'committed');
  assert.equal(outcome.cleanupPending, true);
  assert.equal(f.c.isBlocked(), true);
  assert.equal(f.state().pending, undefined);
  assert.equal((await f.restart()).recovery.status, 'idle');
  const review = f.c.publication().coherent.activePractice.review;
  assert.equal(review.status, 'completed');
  assert.equal(review.attempts.length, 20);
  await f.c.loadHistory({ domain: 'standard-practice' });
  assert.equal(f.c.publication().histories['standard-practice'].rows.length, 1);
  assert.equal(f.state().revision, revision + 1);
  assert.equal(f.state().receipts.filter(row => row.command_id === input.command.commandId).length, 1);
});
