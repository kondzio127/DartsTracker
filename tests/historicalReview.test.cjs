const assert = require('node:assert/strict');
const test = require('node:test');
const { importFixture, manifest, now, activeClassic, standardReview, command, applied, journalFixture, createRepositoryPorts } = require('./helpers/historicalSqlite.cjs');
const { commandBytes, slotBytes } = require('../build/engine-tests/src/application/pendingCommand.js');
const { createPersistenceCoordinator } = require('../build/engine-tests/src/application/persistenceCoordinator.js');
const { canonicalReceipt } = require('../build/engine-tests/src/database/repositories/canonicalReceipt.js');

const revision = db => db.prepare('SELECT revision FROM game_revision').get().revision;
const position = (db, domain) => db.prepare('SELECT last_position FROM game_history_order WHERE domain=?').get(domain).last_position;
const current = (expected, id) => command('player','set-hidden',expected,{ playerId:'p',hidden:true },id);
const receipt = expected => JSON.stringify([2,manifest.authorityEpoch,'player','set-hidden',expected,['p',true]]);
const encodedSlot = (input, committedRevision = null) => slotBytes({ command:commandBytes(input),committedRevision });
function seedReceipts(db, count) {
  db.exec('BEGIN');
  const insert = db.prepare('INSERT INTO command_receipts VALUES (?,?,?)');
  for (let i=1;i<=count;i++) insert.run('prior-'+i,receipt(i),i+1);
  db.prepare('UPDATE game_revision SET revision=?').run(count+1);
  db.exec('COMMIT');
}

test('prepared and active certificates pin all source evidence through ordinary SQL and REPLACE paths', async t => {
  const f = await importFixture(t,{ activate:false, seed(db,_b,archive) {
    db.prepare("INSERT INTO historical_source_node VALUES (?,0,NULL,0,NULL,NULL,NULL,0,2,'object')").run(archive);
    db.prepare("INSERT INTO historical_item VALUES (?,0,'player','normalized',NULL)").run(archive);
    db.prepare("INSERT INTO historical_binding VALUES (?,0,'players',?,0)").run(archive,Buffer.from('["p"]','utf16le'));
    db.prepare("INSERT INTO historical_field_decision VALUES (?,0,1,0,0,'exact','value',1,NULL)").run(archive);
  } });
  const { db } = f;
  const tables = [
    ['historical_archive','source_digest=zeroblob(32)'], ['historical_archive_chunk','payload=zeroblob(4)'],
    ['historical_source_node','value_end=1'], ['historical_item',"disposition='unsupported'"],
    ['historical_binding','generated=1'], ['historical_field_decision','rule_code=2'],
  ];
  const original = tables.map(([table]) => db.prepare('SELECT * FROM '+table).all());
  for (const phase of ['prepared','active']) {
    if (phase === 'active') db.exec("UPDATE historical_authority SET phase='active'");
    for (const [table, change] of tables) {
      assert.throws(() => db.exec('UPDATE '+table+' SET '+change), /Certified historical evidence/);
      assert.throws(() => db.exec('DELETE FROM '+table), /Certified historical evidence/);
      assert.throws(() => db.exec('INSERT OR REPLACE INTO '+table+' SELECT * FROM '+table), /Certified historical evidence/);
    }
    const other = '2'.repeat(32);
    const fence = '3'.repeat(32);
    const capture = db.prepare("INSERT INTO historical_archive VALUES (?,'darts-tracker-store-v1',?,1,0,0,zeroblob(32))");
    assert.throws(() => capture.run(Buffer.from(other),fence), /CHECK/);
    assert.throws(() => capture.run(other,Buffer.from(fence)), /CHECK/);
    capture.run(other,fence);
    assert.throws(() => db.prepare("INSERT OR REPLACE INTO historical_archive VALUES (?,'darts-tracker-store-v1',?,1,0,0,zeroblob(32))")
      .run(other,'d'.repeat(32)), /Certified historical evidence/);
    assert.throws(() => db.prepare("UPDATE OR REPLACE historical_archive SET source_fence_epoch=? WHERE archive_id=?")
      .run('d'.repeat(32),other), /Certified historical evidence/);
    db.prepare("INSERT INTO historical_source_node VALUES (?,0,NULL,0,NULL,NULL,NULL,0,2,'object')").run(other);
    db.prepare("INSERT INTO historical_item VALUES (?,0,'player','unsupported',NULL)").run(other);
    assert.throws(() => db.prepare('UPDATE OR REPLACE historical_item SET archive_id=? WHERE archive_id=?').run(manifest.archiveId,other),
      /Certified historical evidence/);
    db.prepare('DELETE FROM historical_archive WHERE archive_id=?').run(other);
    assert.deepEqual(tables.map(([table]) => db.prepare('SELECT * FROM '+table).all()),original);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  }
});

test('all repositories deny prepared, unscoped and mismatched legacy composition', async t => {
  const f = await importFixture(t,{ activate:false });
  const requests = [
    current(1,'hide'),
    command('classic','start',1,{ workspaceId:'c',maxTarget:2,playerIds:['p'],now }),
    command('standard-practice','start',1,{ sessionId:'s',playerIds:['p'],now }),
    command('x01','start-match',1,{ matchId:'m',legId:'l',config:{ startScore:40,playerIds:['p'] },now }),
  ];
  for (const input of requests) assert.equal((await f.ports.execute(input)).reason,'authority');
  f.db.exec("UPDATE historical_authority SET phase='active'");
  for (const schemaVersion of [2,3,4,5]) {
    const legacy = createRepositoryPorts(f.owner,{ kind:'isolated-legacy',schemaVersion });
    for (const input of requests) {
      const { authorityEpoch:_epoch,...old } = input.command;
      assert.equal((await legacy.execute({ domain:input.domain,command:old })).reason,'authority');
    }
  }
  for (const input of requests) {
    const unscoped = { ...input,command:{ ...input.command,authorityEpoch:undefined } };
    assert.equal((await f.ports.execute(unscoped)).reason,'epoch');
    assert.equal((await f.ports.recover(unscoped)).reason,'epoch');
  }
  assert.equal(revision(f.db),1);
});

test('receipt proof rejects owner-side changes and external same-revision changes at page boundaries', async t => {
  const f = await importFixture(t);
  seedReceipts(f.db,1540);
  await f.ports.restore();
  const remove = { kind:'run',sql:'DELETE FROM command_receipts WHERE committed_revision=513' };
  await f.owner.query(remove);
  assert.equal((await f.ports.execute(current(1541,'never'))).reason,'receipt');
  const put = f.db.prepare('INSERT INTO command_receipts VALUES (?,?,?)');
  put.run('prior-512',receipt(512),513);
  await f.ports.restore();
  for (const slot of [512,513,514,1025,1537]) {
    const content = slot === 513 ? receipt(slot) : '[2,"substituted"]';
    f.db.prepare('UPDATE command_receipts SET command_content=? WHERE committed_revision=?').run(content,slot);
    assert.equal((await f.ports.execute(current(1541,'never'))).reason,'receipt');
    f.db.prepare('UPDATE command_receipts SET command_content=? WHERE committed_revision=?').run(receipt(slot-1),slot);
    await f.ports.restore();
  }
  assert.equal(revision(f.db),1541);
  assert.equal((await f.ports.recover(current(10,'prior-10'))).committedRevision,11);
});

test('a same-revision change between planning and BEGIN IMMEDIATE invalidates the write proof', async t => {
  const f = await importFixture(t);
  seedReceipts(f.db,520);
  const raced = createRepositoryPorts({ ...f.owner, commitImportedCommand(stamp, requests) {
    f.db.exec('DELETE FROM command_receipts WHERE committed_revision=513');
    return f.owner.commitImportedCommand(stamp,requests);
  } },f.context);
  await raced.restore();
  assert.equal((await raced.execute(current(521,'interrupted'))).reason,'receipt');
  assert.equal(revision(f.db),521);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM command_receipts WHERE command_id='interrupted'").get().n,0);
});

test('quarantined connection cannot transfer receipt proof to its reopened connection', async t => {
  const f = await importFixture(t);
  seedReceipts(f.db,520);
  await f.ports.restore();
  const connection = f.file.connections[0];
  const exec = connection.execAsync;
  connection.execAsync = async sql => {
    if (sql === 'ROLLBACK') throw new Error('Simulated rollback loss');
    return exec(sql);
  };
  await assert.rejects(f.owner.transaction([{ kind:'run',sql:'INSERT INTO missing_table VALUES (1)' }]),
    /outcome could not be confirmed/);
  assert.equal(connection.closed,true);
  f.db.exec('DELETE FROM command_receipts WHERE committed_revision=513');
  const reopened = await f.owner.receiptContinuity();
  assert.equal(typeof reopened.connection,'object');
  assert.equal((await f.ports.execute(current(521,'after-reopen'))).reason,'receipt');
  assert.equal(revision(f.db),521);
});

test('acknowledgement evidence paired to an unsealed restored slot cannot authorize cleanup or retry', async t => {
  const f = await importFixture(t);
  const first = current(1,'paired');
  await applied(f.ports,first);
  const journal = journalFixture(t).open();
  await journal.compareAndSet(null,encodedSlot(first));
  const ack = { commandId:'paired',domain:'player',authorityEpoch:manifest.authorityEpoch,committedRevision:2 };
  assert.equal((await journal.acknowledge(encodedSlot(first),encodedSlot(first,2),ack)).first,true);
  const restored = encodedSlot(current(2,'paired'));
  await journal.compareAndSet(encodedSlot(first,2),restored);
  const c = createPersistenceCoordinator(f.ports,journal,{ id:()=>'pending',now:()=>now });
  assert.equal((await c.recover()).reason,'pending');
  assert.equal((await c.retryPending()).reason,'pending');
  assert.equal(await journal.read(),restored);
  assert.equal(revision(f.db),2);
});

test('loss of a previously observed seal quarantines the still-present slot', async t => {
  const f = await importFixture(t);
  const fixtureJournal = journalFixture(t).open();
  const journal = {
    ...fixtureJournal,
    async compareAndSet(expected,next) {
      if (expected !== null && next === null) return false; // Acknowledge commits, cleanup does not.
      return fixtureJournal.compareAndSet(expected,next);
    },
  };
  const c = createPersistenceCoordinator(f.ports,journal,{ id:()=>'reused',now:()=>now });
  assert.equal((await c.recover()).status,'idle');
  const input = current(1,'reused');
  assert.equal((await c.submit(input)).cleanupPending,true);
  assert.equal(await fixtureJournal.read(),encodedSlot(input,2));
  await fixtureJournal.compareAndSet(encodedSlot(input,2),encodedSlot(input));
  assert.equal((await c.recover()).reason,'pending');
  assert.equal(await fixtureJournal.read(),encodedSlot(input));
  assert.equal(fixtureJournal.count(),1);
});

test('canonical receipts reject future workspace tokens in every timed domain', () => {
  const good = [
    ['classic','reset',[{ workspaceId:'c',inputRevision:1,playerId:'p',dartSlot:0 }]],
    ['x01','clear-visit',[{ matchId:'m',legId:'l',playerId:'p',inputRevision:1 }]],
    ['standard-practice','start',['s',['p'],now,{ sessionId:'previous',inputRevision:1 }]],
  ];
  for (const [repo,kind,tuple] of good) {
    const encoded = JSON.stringify([2,manifest.authorityEpoch,repo,kind,1,tuple]);
    assert.equal(canonicalReceipt(encoded,manifest.authorityEpoch).expectedRevision,1);
    assert.throws(() => canonicalReceipt(encoded.replace('"inputRevision":1','"inputRevision":2'),manifest.authorityEpoch),
      /workspace revision/);
  }
});

test('both lanes settle concurrent allocation and lost acknowledgement without double allocation', async t => {
  const f = await importFixture(t,{ frames:1,seed(db,baseline) {
    activeClassic(db,baseline,1);
    standardReview(db,baseline);
  } });
  const initial = await f.ports.restore();
  await applied(f.ports,command('standard-practice','undo-winning',1,{ context:initial.practice.workspace.token }));
  const ready = await f.ports.restore();
  const win = command('classic','dart',2,{ context:ready.classic.context,hit:true,historyId:'winner',now });
  const finish = expected => command('standard-practice','record',expected,{
    context:ready.activePractice.workspace.input,input:{ kind:'reported-outcome',outcome:'hit' },now,
  });
  let begin;
  let release;
  const entered = new Promise(resolve => { begin=resolve; });
  const held = new Promise(resolve => { release=resolve; });
  const raced = createRepositoryPorts({ ...f.owner, async commitImportedCommand(stamp,requests) {
    begin();
    await held;
    return f.owner.commitImportedCommand(stamp,requests);
  } },f.context);
  const loser = raced.execute(finish(2));
  await entered;
  try { await applied(f.ports,win); } finally { release(); }
  assert.deepEqual(await loser,{ status:'stale',revision:3 });
  assert.equal((await f.ports.execute(win)).committedRevision,3);
  assert.equal(position(f.db,'classic'),1);
  assert.equal(position(f.db,'standard'),120001);
  const interrupted = createRepositoryPorts({ ...f.owner, async commitImportedCommand(stamp,requests) {
    await f.owner.commitImportedCommand(stamp,requests);
    throw new Error('Simulated commit acknowledgement loss');
  } },f.context);
  assert.equal((await applied(interrupted,finish(3))).committedRevision,4);
  const { ports } = await f.reopen();
  assert.equal((await ports.recover(finish(3))).committedRevision,4);
  assert.equal(position(f.db,'standard'),120002);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM practice_sessions WHERE id='review' AND history_position=120002").get().n,1);
});

test('Standard ordinal and evidence exhaustion leave terminal allocation, receipt and gameplay unchanged', async t => {
  for (const exhausted of ['ordinal','evidence']) {
    const max = Number.MAX_SAFE_INTEGER;
    const f = await importFixture(t,{ seed(db,baseline) {
      standardReview(db,baseline);
      db.exec('DELETE FROM practice_attempts WHERE ordinal=20');
      db.prepare("UPDATE practice_sessions SET status='active',ended_at=NULL,winner_player_id=NULL,history_position=NULL,next_ordinal=?,evidence_revision=? WHERE id='review'")
        .run(exhausted === 'ordinal' ? max : 21,exhausted === 'evidence' ? max : 21);
    } });
    const state = await f.ports.restore();
    const input = command('standard-practice','record',1,{
      context:state.activePractice.workspace.input,input:{ kind:'reported-outcome',outcome:'hit' },now,
    });
    assert.equal((await f.ports.execute(input)).reason,exhausted === 'ordinal' ? 'invalid-attempt' : 'evidence-limit');
    if (exhausted === 'evidence') {
      assert.equal((await f.ports.execute(command('standard-practice','undo',1,{ context:state.practice.workspace.token }))).reason,'evidence-limit');
    }
    assert.equal(revision(f.db),1);
    assert.equal(position(f.db,'standard'),120001);
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM practice_attempts').get().n,19);
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM command_receipts').get().n,0);
    await applied(f.ports,current(1,'unrelated'));
  }
});
