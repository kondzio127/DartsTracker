const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join, dirname, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { fixture } = require('./helpers/sqlite.cjs');
const { now } = require('./helpers/persistence.cjs');
const { openNativeFreshGameDatabase } = require('../build/engine-tests/src/database/nativeFreshGameRuntime.js');
const { verifyScoring, proveScoring } = require('../build/engine-tests/native-harness/scoring.js');
const { planPatches } = require('../native-harness/prepare.cjs');

const gameEpoch = '5'.repeat(32);
const logicalPath = 'darts-sqlite-harness-v1/fixture/game.db';

function host(t) {
  let runtime;
  t.after(async () => { if (runtime) await runtime.close().catch(() => undefined); });
  const f = fixture(t);
  const path = f.path;
  const marker = join(dirname(path), 'installation.json');
  const read = () => fs.readFileSync(marker, 'utf8');
  const write = record => fs.writeFileSync(marker, JSON.stringify(record));
  write({ state: 'new', path: logicalPath, revision: 0 });
  let held = false;
  let commandId = 0;
  const events = [];
  const state = {
    path, marker, events, read: () => JSON.parse(read()), write, hook: null, casHook: null, revoked: false,
    get held() { return held; },
    async open() {
      if (held) throw new Error('Fixture lease busy');
      held = true;
      runtime = await openNativeFreshGameDatabase({
        path: logicalPath,
        async readRecord() {
          if (state.revoked) throw new Error('Fixture lease revoked');
          return fs.existsSync(marker) ? read() : null;
        },
        async replaceRecord(expected, next) {
          if (read() !== expected) return false;
          const record = JSON.parse(next);
          await state.casHook?.('before', record);
          events.push(record.intent ? 'arm' : 'record-' + record.state + '-' + record.revision);
          write(record);
          await state.casHook?.('after', record);
          return true;
        },
        async requireVacant() { assert.equal(fs.existsSync(path), false); },
        async createEmpty() { fs.closeSync(fs.openSync(path, 'wx')); },
        async witness() {
          const info = fs.statSync(path);
          return { stamp: info.ino + ':' + info.size + ':' + info.mtimeMs, wal: fs.existsSync(path + '-wal') };
        },
        async release() { held = false; },
      }, {
        async newEpoch() { return gameEpoch; },
        metadata: { id: () => 'synthetic-' + ++commandId, now: () => now },
        async connect(mode) {
          events.push(mode);
          const uri = pathToFileURL(path);
          if (mode === 'immutable') uri.searchParams.set('immutable', '1');
          uri.searchParams.set('mode', mode === 'existing-writer' ? 'rw' : 'ro');
          const db = f.open(mode === 'memory' ? ':memory:' : uri.href);
          let phase;
          return {
            ...db,
            async execAsync(sql) {
              if (sql.startsWith('BEGIN')) phase = undefined;
              if (sql === 'COMMIT') await state.hook?.('before', phase, db);
              await db.execAsync(sql);
              if (sql === 'COMMIT' && phase) {
                events.push('sqlite-' + phase);
                await state.hook?.('after', phase, db);
              }
            },
            async runAsync(sql, params) {
              const result = await db.runAsync(sql, params);
              if (/^INSERT INTO pending_game_command/.test(sql)) phase = 'prepare';
              if (/^INSERT INTO command_receipts/.test(sql)) phase = 'gameplay';
              if (/^INSERT INTO game_store_identity/.test(sql)) phase = 'initialize';
              if (/^UPDATE pending_game_command SET sealed_receipt_id/.test(sql)) phase = 'seal';
              if (/^DELETE FROM pending_game_command/.test(sql)) phase = 'cleanup';
              return result;
            },
            async closeAsync() {
              await state.hook?.('close', phase, db);
              await db.closeAsync();
            },
          };
        },
      });
      return runtime;
    },
    async close() {
      if (runtime) { await runtime.close(); runtime = undefined; }
    },
    command(c) {
      return c.prepare('player', c.publication().revision, ({ id }) => ({
        kind: 'create', player: { id: id(), name: 'Café 🎯 結果', createdAt: now },
      }));
    },
    inspect(inspect) {
      const db = f.open(path);
      try { return inspect(db.native); } finally { db.closeAsync(); }
    },
  };
  return state;
}

test('isolated patch targets the installed expo-sqlite sources and never enables CREATE in the harness modes', () => {
  const packagePath = require.resolve('expo-sqlite/package.json');
  const files = [...planPatches(dirname(packagePath))];
  assert.equal(files.length, 7);
  const output = files.map(([, source]) => source).join('\n');
  assert.match(output, /dartsHarnessOpenModes/);
  assert.match(output, /exsqlite3_open_v2/);
  assert.match(output, /SQLITE_OPEN_READONLY/);
  assert.match(output, /SQLITE_OPEN_READWRITE/);
  assert.match(output, /SQLITE_OPEN_NOFOLLOW/);
  assert.doesNotMatch(output, /SQLITE_OPEN_CREATE/);
});

test('native composition arms before SQLite COMMIT and confirms the revision before journal seal and cleanup', async t => {
  const f = host(t);
  const runtime = await f.open();
  assert.equal(runtime.recovery.status, 'idle');
  assert.deepEqual(f.read(), { state: 'established', path: logicalPath, epoch: gameEpoch, revision: 0 });
  f.events.length = 0;
  const c = runtime.coordinator;
  const input = f.command(c);
  assert.equal((await c.submit(input)).status, 'committed');
  assert.deepEqual(f.events, ['sqlite-prepare', 'arm', 'sqlite-gameplay', 'record-established-1', 'sqlite-seal', 'sqlite-cleanup']);
  assert.equal(f.inspect(db => db.prepare('SELECT name FROM players').get().name), 'Café 🎯 結果');
  await f.close();
  assert.equal((await f.open()).coordinator.publication().revision, 1);
});

test('coherent same-epoch rollback and a wrong binding are refused before requesting a writer', async t => {
  const f = host(t);
  await f.open();
  await f.close();
  const zero = fs.readFileSync(f.path);
  const runtime = await f.open();
  assert.equal((await runtime.coordinator.submit(f.command(runtime.coordinator))).status, 'committed');
  await f.close();
  const one = fs.readFileSync(f.path);
  fs.writeFileSync(f.path, zero);
  f.events.length = 0;
  await assert.rejects(f.open(), /independent installation evidence/);
  assert.deepEqual(f.events, ['memory', 'immutable']);
  assert.deepEqual(fs.readFileSync(f.path), zero);
  fs.writeFileSync(f.path, one);
  f.write({ ...f.read(), epoch: '2'.repeat(32) });
  f.events.length = 0;
  await assert.rejects(f.open(), /identity mismatch/);
  assert.deepEqual(f.events, ['memory', 'immutable']);
  assert.deepEqual(fs.readFileSync(f.path), one);
});

for (const boundary of ['gameplay', 'floor-before', 'floor-after']) {
  test('lost ' + boundary + ' response reconciles only the matching durable SQLite commit', async t => {
    const f = host(t);
    const runtime = await f.open();
    const c = runtime.coordinator;
    const input = f.command(c);
    let injected = false;
    if (boundary === 'gameplay') {
      f.hook = (moment, phase) => {
        if (moment === 'after' && phase === 'gameplay' && !injected) { injected = true; throw new Error('Lost SQLite COMMIT'); }
      };
    } else {
      f.casHook = (moment, record) => {
        if (moment === boundary.slice(6) && !record.intent && record.revision === 1 && !injected) {
          injected = true;
          throw new Error('Lost external floor replacement');
        }
      };
    }
    const outcome = await c.submit(input);
    assert.equal(injected, true);
    assert.equal(outcome.status, 'committed');
    assert.equal(outcome.acknowledgement.commandId, input.command.commandId);
    assert.equal(f.read().revision, 1);
    assert.equal(f.read().intent, undefined);
    await f.close();
    const reopened = await f.open();
    assert.equal(reopened.recovery.status, 'idle');
    assert.equal((await reopened.coordinator.submit(input)).firstAcknowledgement, false);
    assert.equal(f.inspect(db => db.prepare('SELECT count(*) AS count FROM command_receipts').get().count), 1);
  });
}

test('a durable intent without its next revision quarantines instead of retrying ambiguously', async t => {
  const f = host(t);
  const runtime = await f.open();
  f.casHook = (moment, record) => {
    if (moment === 'after' && record.intent) throw new Error('Interrupted after arm, before SQLite commit');
  };
  const input = f.command(runtime.coordinator);
  const result = await runtime.coordinator.submit(input);
  assert.ok(result.status === 'uncertain' || result.status === 'quarantined');
  assert.equal(runtime.coordinator.isBlocked(), true);
  assert.equal(f.read().intent.commandId, input.command.commandId);
  assert.equal(f.inspect(db => db.prepare('SELECT revision FROM game_revision').get().revision), 0);
  assert.equal(f.inspect(db => db.prepare('SELECT command_id FROM pending_game_command').get().command_id), input.command.commandId);
  await f.close();
  await assert.rejects(f.open(), /no provable outcome/);
});

test('a pending prepare with no armed commit survives restart and explicit retry', async t => {
  const f = host(t);
  const { coordinator: c } = await f.open();
  const input = f.command(c);
  f.hook = (moment, phase) => {
    if (moment === 'after' && phase === 'prepare') throw new Error('Lost prepare COMMIT');
  };
  assert.equal((await c.submit(input)).status, 'uncertain');
  assert.equal(f.read().revision, 0);
  assert.equal(f.read().intent, undefined);
  await f.close();
  f.hook = null;
  const reopened = await f.open();
  assert.equal(reopened.recovery.status, 'retryable');
  assert.equal((await reopened.coordinator.retryPending()).acknowledgement.commandId, input.command.commandId);
  assert.equal(f.read().revision, 1);
});

test('a lease revoked during the external arm cannot reach SQLite COMMIT', async t => {
  const f = host(t);
  const { coordinator: c } = await f.open();
  const input = f.command(c);
  f.casHook = (moment, record) => {
    if (moment === 'after' && record.intent) f.revoked = true;
  };
  const outcome = await c.submit(input);
  assert.ok(outcome.status === 'uncertain' || outcome.status === 'quarantined');
  assert.equal(c.isBlocked(), true);
  assert.equal(f.read().intent.commandId, input.command.commandId);
  assert.equal(f.events.includes('sqlite-gameplay'), false);
  assert.equal(f.inspect(db => db.prepare('SELECT revision FROM game_revision').get().revision), 0);
  await f.close();
  f.revoked = false;
  await assert.rejects(f.open(), /no provable outcome/);
});

test('unreadable or contradictory armed evidence cannot promote the external floor', async t => {
  const f = host(t);
  const runtime = await f.open();
  f.casHook = (moment, record) => {
    if (moment === 'before' && !record.intent && record.revision === 1) throw new Error('External evidence unavailable');
  };
  const input = f.command(runtime.coordinator);
  const outcome = await runtime.coordinator.submit(input);
  assert.ok(outcome.status === 'uncertain' || outcome.status === 'quarantined');
  await f.close();
  assert.equal(f.read().intent.commandId, input.command.commandId);
  f.inspect(db => db.exec("UPDATE pending_game_command SET command_bytes=x'FF'"));
  f.casHook = null;
  f.events.length = 0;
  await assert.rejects(f.open());
  assert.deepEqual(f.events, ['memory', 'immutable']);
  assert.equal(f.read().revision, 0);
});

test('native provisioning preserves a durable schema when the initialization response is lost', async t => {
  const f = host(t);
  f.hook = (moment, phase) => {
    if (moment === 'after' && phase === 'initialize') throw new Error('Lost schema COMMIT');
  };
  await assert.rejects(f.open(), /transaction outcome/);
  assert.equal(f.read().state, 'provisioning');
  f.hook = null;
  const runtime = await f.open();
  assert.equal(runtime.recovery.status, 'idle');
  assert.equal(f.read().state, 'established');
  assert.equal(runtime.authorityEpoch, gameEpoch);
});

test('failed native close retains the lease and permits a later confirmed close', async t => {
  const f = host(t);
  await f.open();
  f.hook = moment => { if (moment === 'close') throw new Error('Failed close'); };
  await assert.rejects(f.close(), /Failed close/);
  assert.equal(f.held, true);
  await assert.rejects(f.open(), /lease busy/);
  f.hook = null;
  await f.close();
  assert.equal(f.held, false);
});

test('the launcher scoring scenario runs and restores using the same coordinator on file-backed SQLite', async t => {
  const f = host(t);
  const { coordinator } = await f.open();
  await verifyScoring(coordinator, () => undefined);
  assert.equal(f.read().revision, 28);
  await proveScoring(coordinator);
  await f.close();
  const reopened = await f.open();
  assert.equal(reopened.coordinator.publication().revision, 28);
  await proveScoring(reopened.coordinator);
});
