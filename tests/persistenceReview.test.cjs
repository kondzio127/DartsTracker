const test = require('node:test');
const assert = require('node:assert/strict');
const { now, quick, deferred, persistenceFixture, submit, createPlayers } = require('./helpers/persistence.cjs');
const { commandBytes, slotBytes } = require('../build/engine-tests/src/application/pendingCommand.js');

const player = id => ({ kind: 'create', player: { id, name: id, createdAt: now } });
async function counts(f) {
  const db = f.file.open();
  try {
    const row = await db.getFirstAsync('SELECT (SELECT revision FROM game_revision) AS revision, (SELECT count(*) FROM command_receipts) AS receipts');
    return [row.revision, row.receipts];
  } finally { await db.closeAsync(); }
}

test('an empty journal after receipt-only acknowledgement still requires readable startup workspaces', async t => {
  const f = persistenceFixture(t);
  const base = f.ports();
  let unavailable = false;
  const c = f.compose({ ...base, restore() {
    if (unavailable) throw new Error('Synchronous restoration failure');
    return base.restore();
  } });
  await c.recover();
  await createPlayers(c, ['a']);
  const input = c.prepare('player', 1, () => player('b'));
  const stored = commandBytes(input);
  const oldSlot = slotBytes({ command: stored, committedRevision: null });
  await f.journal.compareAndSet(null, oldSlot);
  assert.equal((await base.execute(input)).status, 'committed');
  await f.journal.acknowledge(oldSlot, slotBytes({ command: stored, committedRevision: 2 }), {
    domain: 'player', commandId: input.command.commandId, committedRevision: 2,
  });
  unavailable = true;
  const recovered = await c.recover();
  assert.equal(recovered.status, 'committed');
  assert.equal(recovered.cleanupPending, false);
  assert.equal(c.needsRestoration(), true);
  assert.deepEqual(await c.submit(c.prepare('player', 2, () => player('c'))), { status: 'blocked' });
  assert.deepEqual(await counts(f), [2, 2]);

  await c.dispose();
  await f.restart();
  const replacement = f.compose({ ...f.ports(), restore() { return Promise.reject(new Error('Unavailable')); } });
  assert.equal((await replacement.recover()).status, 'idle');
  assert.equal(replacement.isBlocked(), true);
  assert.equal(await replacement.loadHistory({ domain: 'classic' }), true);
  assert.deepEqual(await replacement.submit(replacement.prepare('player', 2, () => player('c'))), { status: 'blocked' });
});

test('a sealed journal cannot substitute for a missing gameplay receipt after recreation', async t => {
  const f = persistenceFixture(t);
  let c = f.compose();
  await c.recover();
  const cmd = c.prepare('player', 0, () => player('a'));
  assert.equal((await f.ports().execute(cmd)).status, 'committed');
  const bytes = commandBytes(cmd);
  const unsealed = slotBytes({ command: bytes, committedRevision: null });
  const sealed = slotBytes({ command: bytes, committedRevision: 1 });
  await f.journal.compareAndSet(null, unsealed);
  await f.journal.acknowledge(unsealed, sealed, { domain: 'player', commandId: cmd.command.commandId, committedRevision: 1 });
  await f.file.open().runAsync('DELETE FROM command_receipts WHERE command_id=?', [cmd.command.commandId]);
  c = await f.restart();
  assert.equal((await c.recover()).status, 'uncertain');
  assert.equal((await c.retryPending()).status, 'uncertain');
  assert.equal(await f.journal.read(), sealed);
  assert.equal(c.isBlocked(), true);
  assert.deepEqual(await counts(f), [1, 0]);
  assert.equal((await f.reads().restore()).players[0].id, 'a');
});

test('an archive response captured before deletion cannot republish while acknowledgement is delayed', async t => {
  const f = persistenceFixture(t);
  const ports = f.ports();
  const journal = f.journal;
  const read = deferred();
  const releaseRead = deferred();
  const ack = deferred();
  const releaseAck = deferred();
  const request = { domain: 'x01', id: 'deleted' };
  let delayRead = false;
  let delayAck = false;
  const c = f.compose({ ...ports, async readHistory(query) {
    const view = await ports.readHistory(query);
    if (delayRead) { read.resolve(); await releaseRead.promise; }
    return view;
  } }, { ...journal, async acknowledge(...args) {
    if (delayAck) { ack.resolve(); await releaseAck.promise; }
    return journal.acknowledge(...args);
  } });
  t.after(() => { releaseRead.resolve(); releaseAck.resolve(); });
  await c.recover();
  await createPlayers(c, ['a']);
  assert.equal((await submit(c, 'x01', 1, { kind: 'start-match', matchId: 'deleted', legId: 'l', now,
    config: { playerIds: ['a'], startScore: 301 } })).status, 'committed');
  assert.equal(await c.loadHistory(request), true);
  assert.equal(c.publication().histories.x01.rows[0].id, 'deleted');
  delayRead = true;
  const stale = c.loadHistory(request);
  await read.promise;
  delayAck = true;
  const deleting = submit(c, 'x01', 2, { kind: 'delete-match', matchId: 'deleted' });
  await ack.promise;
  releaseRead.resolve();
  assert.equal(await stale, false);
  assert.equal(c.publication().histories.x01, undefined);
  assert.deepEqual(await counts(f), [3, 3]);
  releaseAck.resolve();
  assert.equal((await deleting).status, 'committed');
  delayRead = false;
  assert.equal(await c.loadHistory(request), true);
  assert.deepEqual(c.publication().histories.x01.rows, []);
});

test('disposing waits for dispatched reconciliation and prevents queued work or delayed read publication', async t => {
  const f = persistenceFixture(t);
  const base = f.ports();
  const executing = deferred();
  const release = deferred();
  const reading = deferred();
  const releaseRead = deferred();
  const c = f.compose({ ...base, async execute(cmd) {
    const result = await base.execute(cmd);
    executing.resolve();
    await release.promise;
    return result;
  }, async readHistory(request) {
    const data = await base.readHistory(request);
    reading.resolve();
    await releaseRead.promise;
    return data;
  } });
  t.after(() => { release.resolve(); releaseRead.resolve(); });
  await c.recover();
  const late = c.loadHistory({ domain: 'classic' });
  await reading.promise;
  const current = c.submit(c.prepare('player', 0, () => player('a')));
  await executing.promise;
  const queued = c.submit(c.prepare('player', 1, () => player('b')));
  const closing = c.dispose();
  releaseRead.resolve();
  assert.equal(await late, false);
  release.resolve();
  assert.equal((await current).firstAcknowledgement, true);
  assert.deepEqual(await queued, { status: 'blocked' });
  await closing;
  assert.equal(await f.journal.read(), null);
  const replacement = await f.restart();
  assert.equal((await replacement.recover()).status, 'idle');
  assert.equal(await replacement.refresh(true), true);
  assert.deepEqual(replacement.publication().coherent.players.map(p => p.id), ['a']);
  assert.deepEqual(await counts(f), [1, 1]);
});

test('queued contents are immutable and concurrent retries after a synchronous dispatch throw apply at most once', async t => {
  const f = persistenceFixture(t);
  const base = f.ports();
  let calls = 0;
  let generated = 0;
  let timestamps = 0;
  f.metadata.id = () => 'i-' + ++generated;
  f.metadata.now = () => { timestamps++; return now; };
  const c = f.compose({ ...base, execute(cmd) {
    if (calls++ === 0) throw new Error('Synchronous exception before BEGIN');
    return base.execute(cmd);
  } });
  await c.recover();
  const cmd = c.prepare('player', 0, meta => ({ kind: 'create', player: { id: meta.id(), name: 'Original', createdAt: meta.now } }));
  const queued = c.submit(cmd);
  cmd.command.player.name = 'Changed';
  cmd.command.player.id = 'different';
  assert.equal((await queued).status, 'uncertain');
  assert.deepEqual(await counts(f), [0, 0]);
  const result = await Promise.all([c.retryPending(), c.retryPending()]);
  assert.equal(result[0].acknowledgement.commandId, cmd.command.commandId);
  assert.equal(result[1].status, 'idle');
  assert.deepEqual([generated, timestamps, calls], [2, 1, 2]);
  const [stored] = (await f.reads().restore()).players;
  assert.deepEqual([stored.id, stored.name, stored.createdAt], ['i-2', 'Original', now]);
  assert.deepEqual(await counts(f), [1, 1]);
});

test('a gesture cancelled before dispatch remains cancelled after preparation and cleanup acknowledgement failures', async t => {
  const f = persistenceFixture(t);
  const journal = f.journal;
  const ports = f.ports();
  const entered = deferred();
  const release = deferred();
  let failedPrepare = false;
  let failedCleanup = false;
  let pausePrepare = false;
  const c = f.compose(ports, { ...journal, async compareAndSet(expected, value) {
    if (pausePrepare && expected === null) {
      pausePrepare = false;
      await journal.compareAndSet(expected, value);
      entered.resolve();
      await release.promise;
      if (failedPrepare) throw new Error('Journal preparation committed before the error');
      return true;
    }
    if (failedCleanup && value === null) { failedCleanup = false; throw new Error('Cleanup unavailable'); }
    return journal.compareAndSet(expected, value);
  } });
  t.after(() => release.resolve());
  await c.recover();
  const revision = await createPlayers(c, ['a']);
  assert.equal((await submit(c, 'classic', revision, { kind: 'start', workspaceId: 'w', playerIds: ['a'], now })).status, 'committed');
  const input = c.prepare('classic', 2, () => ({ kind: 'dart', context: c.publication().domains.classic.workspace.context,
    hit: true, historyId: 'unused', now }));
  pausePrepare = failedPrepare = failedCleanup = true;
  const request = c.submit(input, c.captureInput('classic'));
  await entered.promise;
  c.invalidateInput('classic');
  release.resolve();
  assert.equal((await request).status, 'uncertain');
  assert.equal((await c.retryPending()).reason, 'stale-ui-input');
  assert.equal(c.isBlocked(), true);
  assert.ok(await journal.read());
  assert.equal((await c.retryPending()).reason, 'stale-ui-input');
  assert.equal(await journal.read(), null);
  assert.deepEqual(await counts(f), [2, 2]);
  assert.equal((await f.reads().restore()).classic.statesByPlayer.a.dartsThrown, 0);
});

for (const [label, bad] of [['malformed', '{"slot":true}'], ['truncated', '[1,"'], ['unsupported', '[41,"command",null]'],
  ['unreadable', undefined]]) {
  test(label + ' pending journal denies writes across recoveries and recreation', async t => {
    const f = persistenceFixture(t);
    await f.reads().restore();
    if (bad !== undefined) await f.journal.compareAndSet(null, bad);
    const compose = () => bad !== undefined ? f.compose() : f.compose(f.ports(), { ...f.journal,
      read: () => Promise.reject(new Error('Journal unreadable')) });
    let c = compose();
    assert.equal((await c.recover()).status, 'uncertain');
    assert.equal((await c.retryPending()).status, 'uncertain');
    await c.dispose();
    await f.restart();
    c = compose();
    assert.equal((await c.recover()).status, 'uncertain');
    assert.equal((await c.submit(c.prepare('player', 0, () => player('a')))).status, 'blocked');
    assert.deepEqual(await counts(f), [0, 0]);
    assert.equal(await f.journal.read(), bad ?? null);
  });
}

test('practice gestures expire across UI generations, rotation, Undo, pause, resume, replacement and recreation', async t => {
  const f = persistenceFixture(t);
  let c = f.compose();
  await c.recover();
  let revision = await createPlayers(c, ['a', 'b']);
  const domain = 'standard-practice';
  const run = async fields => assert.equal((await submit(c, domain, revision++, fields)).status, 'committed');
  const view = () => c.publication().domains[domain]?.workspace ?? c.publication().coherent?.activePractice?.workspace;
  const record = () => ({ kind: 'record', context: view().input, input: quick(false), now });
  const noReplay = async (lease, event) => {
    const cmd = c.prepare(domain, revision, record);
    assert.deepEqual(await c.submit(cmd, lease), { status: 'rejected', reason: 'stale-ui-input' }, event);
    assert.deepEqual(await counts(f), [revision, revision]);
  };
  await run({ kind: 'start', sessionId: 'first', playerIds: ['a', 'b'], now });
  for (const event of ['navigation', 'input mode', 'tutorial']) {
    const current = c.captureInput(domain);
    c.invalidateInput(domain); // The application calls this on each presentation change.
    await noReplay(current, event);
  }
  await run(record());
  await run(record());
  const beforeRotation = c.captureInput(domain);
  await run(record());
  assert.equal(view().input.playerId, 'b');
  await noReplay(beforeRotation);
  await run({ kind: 'undo', context: view().token });
  assert.equal(view().input.playerId, 'a');
  await noReplay(beforeRotation);
  const beforePause = c.captureInput(domain);
  await run({ kind: 'pause', context: view().token });
  await run({ kind: 'resume', context: view().token });
  await noReplay(beforePause);
  const beforeReplacement = c.captureInput(domain);
  await run({ kind: 'start', sessionId: 'second', playerIds: ['a', 'b'], now, replace: view().token });
  await noReplay(beforeReplacement);
  const beforeRestart = c.captureInput(domain);
  await c.dispose();
  c = await f.restart();
  await c.recover();
  assert.equal(await c.refresh(true), true);
  await noReplay(beforeRestart);
  await run(record());
});

test('a Classic winning result and its Undo revoke the gesture from the matching-looking input', async t => {
  const f = persistenceFixture(t);
  const c = f.compose();
  await c.recover();
  await createPlayers(c, ['a']);
  await submit(c, 'classic', 1, { kind: 'start', workspaceId: 'one', playerIds: ['a'], maxTarget: 1, now });
  const context = () => c.publication().domains.classic.workspace.context;
  const lease = c.captureInput('classic');
  const hit = () => ({ kind: 'dart', context: context(), hit: true, historyId: 'win', now });
  assert.equal((await c.submit(c.prepare('classic', 2, hit), lease)).status, 'committed');
  assert.equal((await submit(c, 'classic', 3, { kind: 'undo', context: context() })).status, 'committed');
  assert.equal((await c.submit(c.prepare('classic', 4, hit), lease)).reason, 'stale-ui-input');
  assert.deepEqual(await counts(f), [4, 4]);
  assert.deepEqual((await f.reads().readHistory({ domain: 'classic' })).rows, []);
});

test('late startup validation cannot clear a more recent restoration failure', async t => {
  const f = persistenceFixture(t);
  const ports = f.ports();
  const entered = deferred();
  const release = deferred();
  let reads = 0;
  const c = f.compose({ ...ports, async restore() {
    if (++reads === 2) throw new Error('Latest read failed');
    const data = await ports.restore();
    if (reads === 1) { entered.resolve(); await release.promise; }
    return data;
  } });
  t.after(() => release.resolve());
  const startup = c.recover();
  await entered.promise;
  await assert.rejects(c.refresh(true), /Latest read failed/);
  release.resolve();
  assert.equal((await startup).status, 'idle');
  assert.equal(c.isBlocked(), true);
  assert.equal(await c.refresh(true), true);
  assert.equal(c.isBlocked(), false);
});
