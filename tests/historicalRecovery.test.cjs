const assert = require('node:assert/strict');
const test = require('node:test');
const { performance } = require('node:perf_hooks');
const { importFixture, manifest, now, activeX01, command, applied, journalFixture, createRepositoryPorts } = require('./helpers/historicalSqlite.cjs');
const { createPersistenceCoordinator } = require('../build/engine-tests/src/application/persistenceCoordinator.js');
const { commandBytes, slotBytes } = require('../build/engine-tests/src/application/pendingCommand.js');

const hide = (expected, id, value = true) => command('player','set-hidden',expected,{ playerId: 'p', hidden: value }, id);
const canonical = (expected, epoch = manifest.authorityEpoch) => JSON.stringify([2,epoch,'player','set-hidden',expected,['p',true]]);
const sqlRevision = db => db.prepare('SELECT revision FROM game_revision').get().revision;
const evidence = (db, id, expected, content = canonical(expected), slot = expected + 1) =>
  db.prepare('INSERT INTO command_receipts VALUES (?,?,?)').run(id,content,slot);
const slot = (input, committedRevision = null) => slotBytes({ command: commandBytes(input), committedRevision });

test('private staging, prepared and mismatched ownership refuse writes; lease guard runs inside the SQLite transaction', async t => {
  const f = await importFixture(t, { activate: false });
  const cmd = hide(1, 'guarded');
  assert.equal((await f.ports.execute(cmd)).reason, 'authority');
  const staging = createRepositoryPorts(f.owner, { kind: 'private-staging' });
  assert.equal((await staging.recover(cmd)).reason, 'authority');
  const prepared = createRepositoryPorts(f.owner, { kind: 'prepared-import' });
  assert.equal((await prepared.execute(cmd)).reason, 'authority');
  const legacy = createRepositoryPorts(f.owner, { kind: 'isolated-legacy', schemaVersion: 5 });
  const { authorityEpoch: _epoch, ...old } = cmd.command;
  assert.equal((await legacy.execute({ domain: 'player', command: old })).reason, 'authority');
  assert.equal(sqlRevision(f.db), 1);
  f.db.exec("UPDATE historical_authority SET phase='active'");
  const wrong = createRepositoryPorts(f.owner, { ...f.context, manifest: { ...manifest, reconciliationId: 'f'.repeat(32) } });
  assert.equal((await wrong.recover(cmd)).reason, 'authority');
  // The planner sees a live lease. Change the durable token on a separate
  // connection just before the guarded transaction begins.
  const raced = createRepositoryPorts({ ...f.owner, async commitImportedCommand(stamp, requests) {
    assert.equal(requests[0].kind, 'run');
    f.db.exec("UPDATE synthetic_lease SET token='other-owner'");
    return f.owner.commitImportedCommand(stamp, requests);
  } }, f.context);
  assert.equal((await raced.execute(cmd)).reason, 'authority');
  assert.equal(sqlRevision(f.db), 1);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM command_receipts').get().n, 0);
  f.db.exec("UPDATE synthetic_lease SET token='test-owner'");
  await applied(f.ports, cmd);
  f.loseLease();
  assert.equal((await f.ports.recover(cmd)).reason, 'authority');
});

test('imported recovery checks epoch, horizon, slot occupant and canonical conflict in the specified order', async t => {
  const { db, ports } = await importFixture(t, { frames: 3 });
  const first = hide(3, 'first');
  const second = hide(4, 'second', false);
  const retryable = await ports.recover(first);
  assert.equal(retryable.status, 'retryable');
  assert.equal(retryable.revision, 3);
  assert.equal((await ports.recover(hide(2, 'old'))).reason, 'pre-baseline');
  assert.equal((await ports.recover(hide(4, 'future'))).reason, 'receipt');
  for (const authorityEpoch of [undefined, '0'.repeat(32)]) {
    const unscoped = { ...first, command: { ...first.command, authorityEpoch } };
    assert.equal((await ports.execute(unscoped)).reason, 'epoch');
    assert.equal((await ports.recover(unscoped)).reason, 'epoch');
  }
  await applied(ports, first);
  await applied(ports, second);
  assert.equal((await ports.recover(first)).committedRevision, 4);
  assert.deepEqual(await ports.recover(hide(3, 'other')), { status: 'stale', revision: 5 });
  assert.deepEqual(await ports.recover(hide(4, 'first')), { status: 'conflict' });
  assert.equal((await ports.recover(hide(4, 'first'), true)).reason, 'receipt');
  assert.equal((await ports.recover(hide(4, 'other'), true)).reason, 'receipt');
  db.exec("DELETE FROM command_receipts WHERE command_id='second'");
  assert.equal((await ports.recover(hide(4,'first'))).reason, 'receipt');
  assert.equal((await ports.recover(first)).committedRevision, 4);
  for (const payload of [
    '[3,"unsupported"]', canonical(3, '9'.repeat(32)), canonical(3).replace('set-hidden','unknown'),
    canonical(3).replace('["p",true]','["p",1]'), canonical(4), ' ' + canonical(3),
    JSON.stringify([1,'player','set-hidden',3,['p',true]]),
  ]) {
    db.prepare("UPDATE command_receipts SET command_content=? WHERE command_id='first'").run(payload);
    assert.equal((await ports.recover(first)).reason, 'receipt', payload);
    assert.equal((await ports.recover(hide(4,'first'))).reason, 'receipt', payload);
  }
});

test('coordinator quarantines retained pre-baseline, wrong-epoch, sealed and corrupt pending evidence', async t => {
  const f = await importFixture(t, { frames: 3 });
  const journals = journalFixture(t);
  const journal = journals.open();
  const coordinator = () => createPersistenceCoordinator(f.ports, journal, { id: () => 'coordinator', now: () => 'fixture' });
  for (const [encoded, reason] of [
    [slot(hide(1,'prior')), 'pre-baseline'],
    [slot({ domain: 'player', command: { ...hide(3,'wrong').command, authorityEpoch: '0'.repeat(32) } }), 'epoch'],
    [slot({ domain: 'player', command: { ...hide(3,'unscoped').command, authorityEpoch: undefined } }), 'epoch'],
    [slot(hide(3,'unproven'), 4), 'receipt'],
    ['[8,"bad pending evidence"]', 'pending'],
  ]) {
    assert.equal(await journal.compareAndSet(null,encoded),true);
    const c = coordinator();
    assert.equal((await c.recover()).reason, reason);
    assert.equal((await c.retryPending()).reason, reason);
    assert.equal(c.isBlocked(), true);
    assert.equal(await journal.read(), encoded);
    assert.equal(await journal.compareAndSet(encoded,null),true);
  }
  const exact = hide(3,'sealed');
  await applied(f.ports, exact);
  assert.equal(await journal.compareAndSet(null,slot(exact,4)),true);
  assert.equal((await coordinator().recover()).reason,'pending');
  assert.equal(await journal.compareAndSet(slot(exact,4),slot(exact)),true);
  assert.equal((await journal.acknowledge(slot(exact),slot(exact,4),{
    domain: 'player', commandId: 'sealed', committedRevision: 4, authorityEpoch: manifest.authorityEpoch,
  })).first,true);
  assert.equal((await coordinator().recover()).firstAcknowledgement,false);
  assert.equal(await journal.read(),null);
});

test('exact imported receipt can acknowledge independently of a failed readiness scan', async t => {
  const f = await importFixture(t);
  const cmd = hide(1,'exact');
  await applied(f.ports,cmd);
  await applied(f.ports,hide(2,'lost'));
  f.db.exec("DELETE FROM command_receipts WHERE command_id='lost'");
  const journal = journalFixture(t).open();
  await journal.compareAndSet(null,slot(cmd));
  const c = createPersistenceCoordinator(f.ports,journal,{ id: () => 'again', now: () => 'now' });
  const result = await c.recover();
  assert.equal(result.status,'committed');
  assert.equal(result.acknowledgement.authorityEpoch,manifest.authorityEpoch);
  assert.equal(journal.count(),1);
  assert.equal(await journal.read(),null);
  assert.equal(c.needsRestoration(),true);
  assert.equal(c.isBlocked(),true);
});

test('receipt-only probe certifies an imported commit while its gameplay projection is unreadable', async t => {
  const f = await importFixture(t,{ seed(db,baseline) {
    activeX01(db,baseline);
    db.prepare("INSERT INTO x01_matches(id,start_score,status,created_at) VALUES ('deleted',40,'ABANDONED',?)").run(now);
  } });
  const remove = command('x01','delete-match',1,{ matchId:'deleted' });
  await applied(f.ports,remove);
  f.db.exec('DELETE FROM x01_workspace_scores');
  const journal = journalFixture(t).open();
  await journal.compareAndSet(null,slot(remove));
  assert.deepEqual(await f.ports.recover(remove),{ status:'committed',committedRevision:2 });
  const c = createPersistenceCoordinator(f.ports,journal,{ id: () => 'again', now: () => now });
  const result = await c.recover();
  assert.equal(result.status,'committed');
  assert.equal(result.acknowledgement.committedRevision,2);
  assert.equal(journal.count(),1);
  assert.equal(await journal.read(),null);
  assert.equal(c.isBlocked(),true);
});

test('interval verifier rejects missing, below-floor, future, noncanonical and wrong-epoch receipts', async t => {
  const f = await importFixture(t,{ frames: 3 });
  const { db, owner, context } = f;
  const verify = () => owner.verifyImportedReceipts(context);
  assert.deepEqual(await verify(), { revision: 3, floor: 3 });
  db.exec('UPDATE game_revision SET revision=5');
  evidence(db,'first',3);
  evidence(db,'second',4);
  assert.deepEqual(await verify(), { revision: 5, floor: 3 });
  for (const [id, expected] of [['below',1], ['at',2], ['above',5]]) {
    evidence(db,id,expected);
    await assert.rejects(verify(), /receipt/);
    db.prepare('DELETE FROM command_receipts WHERE command_id=?').run(id);
  }
  db.exec("DELETE FROM command_receipts WHERE command_id='first'");
  await assert.rejects(verify(), /receipt/);
  for (const content of ['{}', canonical(3,'0'.repeat(32)), canonical(3).replace('set-hidden','unknown'), canonical(4)]) {
    evidence(db,'first',3,content);
    await assert.rejects(verify(), /receipt/);
    db.exec("DELETE FROM command_receipts WHERE command_id='first'");
  }
});

test('paginated interval scan pins one WAL snapshot through a competing SQL commit', async t => {
  const f = await importFixture(t);
  const { db, owner, context } = f;
  db.exec('BEGIN; UPDATE game_revision SET revision=1101');
  for (let i = 1; i <= 1100; i++) evidence(db,'page-'+i,i);
  db.exec('COMMIT');
  const connection = f.file.connections[0];
  const all = connection.getAllAsync;
  let pages = 0;
  connection.getAllAsync = async (sql, params) => {
    const result = await all(sql,params);
    if (sql.includes('FROM command_receipts') && sql.includes('LIMIT')) {
      assert.ok(result.length <= 512);
      if (++pages === 1) db.exec("DELETE FROM command_receipts WHERE command_id='page-900'");
    }
    return result;
  };
  assert.deepEqual(await owner.verifyImportedReceipts(context), { revision: 1101, floor: 1 });
  assert.equal(pages,3);
  await assert.rejects(owner.verifyImportedReceipts(context), /receipt/);
});

test('receipt interval timings and healthy commits share the writer proof', async t => {
  const f = await importFixture(t);
  const { db, owner, context } = f;
  let seeded = 0;
  let pages = 0;
  let peakRows = 0;
  let peakUnits = 0;
  const conn = f.file.connections[0];
  const getAll = conn.getAllAsync;
  conn.getAllAsync = async (sql,params) => {
    const rows = await getAll(sql,params);
    if (sql.includes('FROM command_receipts') && sql.includes('LIMIT')) {
      pages++;
      peakRows = Math.max(peakRows,rows.length);
      peakUnits = Math.max(peakUnits,rows.reduce((sum,row) => sum + row.command_content.length,0));
    }
    return rows;
  };
  const samples = [];
  const receiptContent = n => n % 3 === 0 ? canonical(n) : JSON.stringify([2,manifest.authorityEpoch,'x01','record-dart',n,[
    { matchId:'synthetic-match',legId:'synthetic-leg',playerId:'p',inputRevision:n },
    { visitId:'visit-'+n,nextLegId:'leg-'+n,now },
    { kind:'dart',source:'dartboard',landing:{ kind:'number',segment:20,multiplier:3 },intendedTarget:{ kind:'unknown' } },
  ]]);
  for (const count of [0,1000,10000,50000]) {
    db.exec('BEGIN');
    const ids = db.prepare('INSERT INTO command_receipts VALUES (?,?,?)');
    for (let n = seeded + 1; n <= count; n++) {
      const content = receiptContent(n);
      ids.run('performance-'+n,content,n+1);
    }
    db.prepare('UPDATE game_revision SET revision=?').run(count + 1);
    db.exec('COMMIT');
    seeded = count;
    pages = peakRows = peakUnits = 0;
    const started = performance.now();
    assert.deepEqual(await owner.verifyImportedReceipts(context),{ revision: count + 1, floor: 1 });
    const ms = +(performance.now() - started).toFixed(2);
    assert.equal(pages,Math.floor(count / 512) + 1);
    assert.ok(peakRows <= 512);
    samples.push({ receipts: count, ms, pages, peakRows, peakUnits });
  }
  db.exec("UPDATE command_receipts SET command_content='{}' WHERE committed_revision=49153");
  await assert.rejects(owner.verifyImportedReceipts(context), /receipt/);
  db.prepare('UPDATE command_receipts SET command_content=? WHERE committed_revision=49153').run(receiptContent(49152));
  let scans = 0;
  const measured = createRepositoryPorts({ ...owner, verifyImportedReceipts(scope) {
    scans++;
    return owner.verifyImportedReceipts(scope);
  } },context);
  await measured.restore();
  for (let i=0;i<3;i++) await applied(measured,hide(seeded+1+i,'healthy-'+i));
  assert.equal(scans,1);
  t.diagnostic(JSON.stringify({ node:process.version, samples }));
});

test('last safe revision can commit and recover while further commands cannot advance', async t => {
  // Synthetic endpoint manifest for the edge case, not a plausible historical bootstrap.
  const max = Number.MAX_SAFE_INTEGER;
  const f = await importFixture(t,{ baseline: max - 1 });
  const last = hide(max-1,'last');
  assert.equal((await applied(f.ports,last)).committedRevision,max);
  const { ports } = await f.reopen();
  assert.equal((await ports.recover(last)).committedRevision,max);
  await assert.rejects(ports.execute(hide(max,'overflow')), /room to advance/);
  assert.equal(sqlRevision(f.db),max);
});
