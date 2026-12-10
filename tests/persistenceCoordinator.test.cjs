
const test = require('node:test');
const assert = require('node:assert/strict');
const { now, dart, miss, quick, deferred, persistenceFixture, submit, createPlayers } = require('./helpers/persistence.cjs');
const { commandBytes, readCommand, slotBytes } = require('../build/engine-tests/src/application/pendingCommand.js');
const { createPlayerRepository } = require('../build/engine-tests/src/database/repositories/playerRepository.js');

const newPlayer = (id = 'a') => ({ kind: 'create', player: { id, name: id, nickname: 'keep', flag: 'GB', createdAt: now } });
const readCounts = async db => (await db.getFirstAsync('SELECT (SELECT revision FROM game_revision) AS revision,'
  + ' (SELECT count(*) FROM players) AS players, (SELECT count(*) FROM command_receipts) AS receipts'));
const history = { domain: 'standard-practice' };

test('coherent operational, active and history reads pin the same file snapshot even across a concurrent commit', async t => {
  const f = persistenceFixture(t);
  const c = f.compose();
  assert.equal((await c.recover()).status, 'idle');
  await createPlayers(c, ['a']);
  const first = await f.reads().readAll();
  assert.equal(first.revision, 1);
  const connection = f.file.connections[0];
  const outside = f.file.open();
  const original = connection.getFirstAsync;
  let updated = false;
  connection.getFirstAsync = async (sql, params) => {
    const row = await original(sql, params);
    if (!updated && sql.includes('SELECT revision FROM game_revision')) {
      updated = true;
      outside.native.exec("BEGIN; UPDATE players SET name='after' WHERE id='a'; "
        + "UPDATE game_revision SET revision=2; "
        + "INSERT INTO command_receipts VALUES ('outside','[1,\"player\",\"edit\",1,[\"a\",[[\"name\",\"after\"]]]]',2); COMMIT;");
    }
    return row;
  };
  const pinned = await f.reads().readAll();
  assert.deepEqual(pinned, first);
  const later = await f.reads().restore();
  assert.equal(later.revision, 2);
  assert.equal(later.players[0].name, 'after');
  assert.equal(later.activePractice.revision, 2);
  assert.equal((await f.reads().readHistory(history)).revision, 2);
});

test('journal codec and process-close recovery preserve cleared fields and the original undispatched identity', async t => {
  const f = persistenceFixture(t);
  let c = f.compose();
  assert.deepEqual(await c.submit(c.prepare('player', 0, () => newPlayer())), { status: 'blocked' });
  await c.recover();
  assert.equal((await submit(c, 'player', 0, newPlayer())).status, 'committed');
  const cmd = c.prepare('player', 1, () => ({ kind: 'edit', playerId: 'a', changes: { nickname: undefined } }));
  const stored = commandBytes(cmd);
  const decoded = readCommand(stored);
  assert.equal(Object.hasOwn(decoded.command.changes, 'nickname'), true);
  assert.equal(Object.hasOwn(decoded.command.changes, 'flag'), false);
  assert.deepEqual(decoded, cmd);
  await f.journal.compareAndSet(null, slotBytes({ command: stored, committedRevision: null }));
  c = await f.restart();
  assert.equal((await c.recover()).status, 'retryable');
  assert.equal((await f.reads().readOperational()).players[0].nickname, 'keep');
  assert.deepEqual(await c.submit(c.prepare('player', 1, () => newPlayer('b'))), { status: 'blocked' });
  const result = await c.retryPending();
  assert.equal(result.status, 'committed');
  assert.equal(result.acknowledgement.commandId, cmd.command.commandId);
  assert.equal(result.firstAcknowledgement, true);
  const [a] = (await f.reads().readOperational()).players;
  assert.equal(a.nickname, undefined);
  assert.equal(a.flag, 'GB');
  assert.equal(await f.journal.read(), null);
  const duplicate = await c.submit(cmd);
  assert.equal(duplicate.status, 'committed');
  assert.equal(duplicate.firstAcknowledgement, false);
  assert.equal(f.journal.count(), 2);
});

test('an unreadable dispatch after actual COMMIT fences previously queued mutations across domains', async t => {
  const f = persistenceFixture(t);
  const base = f.ports();
  const c = f.compose({ ...base, async execute(input) {
    const result = await base.execute(input);
    if (input.domain === 'player' && result.status === 'committed') throw new Error('Transport failure after COMMIT');
    return result;
  } });
  await c.recover();
  const first = c.submit(c.prepare('player', 0, () => newPlayer()));
  const recovery = c.recover();
  const queued = submit(c, 'classic', 1, { kind: 'start', workspaceId: 'discarded', playerIds: ['a'], maxTarget: 20, now });
  assert.equal((await first).status, 'uncertain');
  const committed = await recovery;
  assert.equal(committed.acknowledgement.committedRevision, 1);
  assert.deepEqual(await queued, { status: 'blocked' });
  assert.equal((await f.reads().readOperational()).classic, null);
  const next = await submit(c, 'classic', 1, { kind: 'start', workspaceId: 'okay', playerIds: ['a'], maxTarget: 20, now });
  assert.equal(next.status, 'committed');
  assert.equal(f.journal.count(), 2);
});

test('startup resumes a sealed acknowledgement after cleanup interruption without reapplying or recertifying it', async t => {
  const f = persistenceFixture(t);
  const journal = f.journal;
  let failCleanup = true;
  let c = f.compose(f.ports(), { ...journal, async compareAndSet(expected, value) {
    if (value === null && failCleanup) { failCleanup = false; throw new Error('Stopped before deletion'); }
    return journal.compareAndSet(expected, value);
  } });
  await c.recover();
  const original = c.prepare('player', 0, () => newPlayer());
  const command = await c.submit(original);
  assert.equal(command.status, 'committed');
  assert.equal(command.firstAcknowledgement, true);
  assert.equal(command.cleanupPending, true);
  assert.equal(c.isBlocked(), true);
  assert.ok(await journal.read());
  c = await f.restart();
  const recovered = await c.recover();
  assert.deepEqual(recovered.acknowledgement, command.acknowledgement);
  assert.equal(recovered.firstAcknowledgement, false);
  assert.equal(recovered.cleanupPending, false);
  assert.equal(f.journal.count(), 1);
  assert.equal(c.publication().coherent.revision, 1);
});

test('slot-write and journal acknowledgement interruption never silently dispatch or repeat acknowledgement', async t => {
  const f = persistenceFixture(t);
  const journal = f.journal;
  let caseName = 'before';
  let c = f.compose(f.ports(), { ...journal, async compareAndSet(expected, value) {
    if (caseName === 'before') throw new Error('Stopped before recording');
    return journal.compareAndSet(expected, value);
  }, async acknowledge(...args) {
    await journal.acknowledge(...args);
    throw new Error('Stopped after acknowledgement COMMIT');
  } });
  await c.recover();
  const input = c.prepare('player', 0, () => newPlayer());
  assert.equal((await c.submit(input)).status, 'uncertain');
  assert.equal(await journal.read(), null);
  assert.equal((await f.reads().readOperational()).players.length, 0);
  await c.recover();
  caseName = 'after';
  assert.equal((await c.submit(input)).status, 'uncertain');
  assert.equal(journal.count(), 1);
  c = await f.restart();
  const outcome = await c.recover();
  assert.equal(outcome.status, 'committed');
  assert.equal(outcome.firstAcknowledgement, false);
  assert.equal((await f.reads().readOperational()).players.length, 1);
});

test('input leases are checked across queueing and journal preparation; stale operations refresh without new identities', async t => {
  const f = persistenceFixture(t);
  const base = f.ports();
  const journal = f.journal;
  const entered = deferred();
  const release = deferred();
  let delay = false;
  const c = f.compose(base, { ...journal, async compareAndSet(expected, value) {
    const applied = await journal.compareAndSet(expected, value);
    if (delay && expected === null) {
      delay = false;
      entered.resolve();
      await release.promise;
    }
    return applied;
  } });
  await c.recover();
  await createPlayers(c, ['a']);
  const started = await submit(c, 'classic', 1, { kind: 'start', workspaceId: 'live', maxTarget: 2, now, playerIds: ['a'] });
  assert.equal(started.status, 'committed');
  const original = c.publication().domains.classic.workspace.context;
  const input = c.prepare('classic', 2, () => ({ kind: 'dart', context: original, hit: true, historyId: 'win', now }));
  delay = true;
  const waiting = c.submit(input, c.captureInput('classic'));
  await entered.promise;
  c.invalidateInput('classic');
  release.resolve();
  assert.deepEqual(await waiting, { status: 'rejected', reason: 'stale-ui-input' });
  assert.equal((await f.reads().readOperational()).classic.statesByPlayer.a.dartsThrown, 0);
  assert.equal(await journal.read(), null);
  assert.deepEqual(await c.submit(input), { status: 'rejected', reason: 'stale-ui-input' });

  const external = await createPlayerRepository(f.owner).execute({ kind: 'set-hidden', commandId: 'separate-player',
    expectedRevision: 2, hidden: true, playerId: 'a' });
  assert.equal(external.status, 'committed');
  assert.deepEqual(await c.submit(input, c.captureInput('classic')), { status: 'stale', revision: 3 });
  assert.equal(c.publication().coherent.revision, 3);
  const counter = await readCounts(f.file.open());
  assert.deepEqual({ ...counter }, { revision: 3, players: 1, receipts: 3 });
});

test('reversed responses never replace a newer projection or a later history request at the same revision', async t => {
  const f = persistenceFixture(t);
  const base = f.ports();
  const delayOperational = deferred();
  const delayHistory = deferred();
  const opStarted = deferred();
  const histStarted = deferred();
  let blockOperational = true;
  let blockHistory = true;
  const c = f.compose({ ...base, async readOperational() {
    const result = await base.readOperational();
    if (blockOperational) { blockOperational = false; opStarted.resolve(); await delayOperational.promise; }
    return result;
  }, async readHistory(request) {
    const result = await base.readHistory(request);
    if (blockHistory) { blockHistory = false; histStarted.resolve(); await delayHistory.promise; }
    return result;
  } });
  await c.recover();
  const older = c.refresh();
  await opStarted.promise;
  await createPlayers(c, ['a']);
  assert.equal(c.publication().coherent, undefined);
  assert.equal(await c.refresh(true), true);
  delayOperational.resolve();
  assert.equal(await older, false);
  assert.equal(c.publication().coherent.revision, 1);
  const earlierHistory = c.loadHistory({ domain: 'x01', id: 'first' });
  await histStarted.promise;
  assert.equal(await c.loadHistory({ domain: 'x01', id: 'last' }), true);
  delayHistory.resolve();
  assert.equal(await earlierHistory, false);
  assert.equal(c.publication().histories.x01.request.id, 'last');
  await submit(c, 'classic', 1, { kind: 'start', workspaceId: 'separate', now, playerIds: ['a'], maxTarget: 20 });
  const published = c.publication();
  assert.equal(published.revision, 2);
  assert.equal(published.coherent.revision, 1);
  assert.equal(published.domains.player.revision, 1);
  assert.equal(published.domains.classic.revision, 2);
});

test('an older committed result acknowledges its identity without overwriting a newer coherent read', async t => {
  const f = persistenceFixture(t);
  const base = f.ports();
  const committed = deferred();
  const release = deferred();
  const c = f.compose({ ...base, async execute(input) {
    const result = await base.execute(input);
    committed.resolve();
    await release.promise;
    return result;
  } });
  await c.recover();
  const first = c.prepare('player', 0, () => newPlayer());
  const pending = c.submit(first);
  await committed.promise;
  const second = c.prepare('player', 1, () => ({ kind: 'set-hidden', playerId: 'a', hidden: true }));
  assert.equal((await base.execute(second)).status, 'committed');
  assert.equal(await c.refresh(true), true);
  assert.equal(await c.refresh(), false, 'Keep the full restoration at the same revision');
  release.resolve();
  const result = await pending;
  assert.equal(result.acknowledgement.commandId, first.command.commandId);
  assert.equal(result.acknowledgement.committedRevision, 1);
  assert.equal(result.firstAcknowledgement, true);
  assert.equal(c.publication().coherent.revision, 2);
  assert.equal(c.publication().coherent.players[0].isHidden, true);
  assert.equal(c.publication().domains.player, undefined);
});
