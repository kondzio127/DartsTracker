const assert = require('node:assert/strict');
const test = require('node:test');
const { importFixture, manifest, now, activeClassic, activeX01, standardReview, command, applied } = require('./helpers/historicalSqlite.cjs');
const { historyBindingKey } = require('../build/engine-tests/src/database/repositories/historicalMembership.js');

function sourceFixture(db, archive) {
  const node = db.prepare('INSERT INTO historical_source_node VALUES (?,?,?,?,?,?,?,?,?,?)');
  node.run(archive,0,null,0,null,null,null,0,512,'object');
  const object = (id,parent,index) => node.run(archive,id,parent,index,null,null,null,id*4,id*4+3,'object');
  const member = (id,index,kind) => node.run(archive,id,0,index,0,id*4-3,id*4-1,id*4,512,kind);
  const item = db.prepare('INSERT INTO historical_item VALUES (?,?,?,?,?)');
  const bind = db.prepare('INSERT INTO historical_binding VALUES (?,?,?,?,0)');
  member(1,0,'object');
  item.run(archive,1,'x01-workspace','normalized',null);
  bind.run(archive,1,'x01_matches',historyBindingKey('x-open'));
  member(2,1,'object');
  item.run(archive,2,'x01-match','duplicate',4);
  member(3,2,'array');
  object(4,3,0);
  object(5,3,1);
  object(6,3,2);
  item.run(archive,4,'x01-match','normalized',null);
  item.run(archive,5,'x01-match','compatibility',null);
  item.run(archive,6,'x01-match','normalized',null);
  bind.run(archive,4,'x01_matches',historyBindingKey('first'));
  bind.run(archive,6,'x01_matches',historyBindingKey('third'));
  member(7,3,'array');
  object(8,7,79999);
  object(9,7,80000);
  item.run(archive,8,'classic-session','normalized',null);
  item.run(archive,9,'classic-session','compatibility',null);
  bind.run(archive,8,'classic_sessions',historyBindingKey('c-win'));
  member(10,4,'array');
  object(11,10,119999);
  item.run(archive,11,'practice-session','normalized',null);
  bind.run(archive,11,'practice_sessions',historyBindingKey('review'));
  db.prepare("INSERT INTO historical_field_decision VALUES (?,5,4,0,5,'compatibility','value',10,NULL)").run(archive);
  db.prepare("INSERT INTO historical_field_decision VALUES (?,5,5,0,NULL,'unsupported','uninspectable',11,NULL)").run(archive);
}

test('source order, compatibility evidence and normalized membership survive removal and re-completion', async t => {
  const f = await importFixture(t, { frames: 2, seed(db, baseline, archive) {
    activeClassic(db,baseline,2,{ finish:true });
    activeX01(db,baseline);
    standardReview(db,baseline);
    db.exec("UPDATE game_history_order SET last_position=80001 WHERE domain='classic'");
    const match = db.prepare("INSERT INTO x01_matches(id,start_score,status,created_at) VALUES (?,40,'ABANDONED',?)");
    match.run('first','2020-01-01');
    match.run('third','2024-01-01');
    match.run('newer','2025-01-01');
    sourceFixture(db,archive);
  } });
  const { db, ports, reads } = f;
  let x = await reads.readHistoricalMembership('x01');
  assert.deepEqual(x.members.map(row => [row.id, row.position, row.origin?.nodeId]), [
    ['first',1,4], [undefined,2,5], ['third',3,6], ['newer',undefined,undefined],
  ]);
  assert.deepEqual(x.activeOutsideHistory.map(row => [row.id,row.origin.nodeId]), [['x-open',1]]);
  const display = await reads.readHistory({ domain:'x01' });
  assert.ok(display.rows.findIndex(row => row.id === 'third') < display.rows.findIndex(row => row.id === 'first'));
  const compatibility = await reads.readCompatibilityEvidence(manifest.archiveId,5);
  assert.equal(compatibility.mappingVersion,1);
  assert.equal(compatibility.kind,'x01-match');
  assert.deepEqual(compatibility.decisions.map(row => [row.fieldCode,row.evidenceState,row.valueNode]), [[4,'value',5],[5,'uninspectable',null]]);
  assert.equal(await reads.readCompatibilityEvidence(manifest.archiveId,2),null); // Alias resolves through its proven canonical root.

  const initial = await ports.restore();
  const remove = command('x01','delete-match',2,{ matchId:'first' });
  await applied(ports,remove);
  x = await reads.readHistoricalMembership('x01');
  assert.deepEqual(x.members.map(row => [row.id,row.origin?.nodeId]), [[undefined,5],['third',6],['newer',undefined]]);
  const reuse = command('x01','start-match',3,{ matchId:'first',legId:'unused',now,config:{ startScore:40,playerIds:['p'] } });
  assert.deepEqual(await ports.execute(reuse),{ status:'rejected',reason:'duplicate-match-id' });
  await applied(ports,command('x01','delete-match',3,{ matchId:'x-open' }));
  assert.equal((await reads.readHistoricalMembership('x01')).activeOutsideHistory.length,0);
  assert.equal((await ports.recover(remove)).committedRevision,3);

  assert.deepEqual((await reads.readHistoricalMembership('classic')).members.map(row => [row.id,row.position]),
    [['c-win',80000],[undefined,80001]]);
  await applied(ports,command('classic','undo',4,{ context:initial.classic.context }));
  assert.deepEqual((await reads.readHistoricalMembership('classic')).members.map(row => [row.id,row.position]),[[undefined,80001]]);
  const afterUndo = await ports.restore();
  const oldWin = command('classic','dart',5,{ context:afterUndo.classic.context,historyId:'c-win',hit:true,now });
  assert.deepEqual(await ports.execute(oldWin),{ status:'rejected',reason:'history-id-reserved' });
  await applied(ports,command('classic','dart',5,{ ...oldWin.command, commandId:'new-finish',historyId:'c-new' }));
  const classic = await reads.readHistoricalMembership('classic');
  assert.deepEqual(classic.members.map(row => [row.id,row.position,row.origin?.nodeId]), [[undefined,80001,9],['c-new',80002,undefined]]);

  const before = (await reads.readHistoricalMembership('standard-practice')).members[0];
  await applied(ports,command('standard-practice','undo-winning',6,{ context:initial.practice.workspace.token }));
  assert.deepEqual((await reads.readHistoricalMembership('standard-practice')).members,[]);
  const active = await ports.restore();
  await applied(ports,command('standard-practice','record',7,{
    context:active.activePractice.workspace.input,input:{ kind:'reported-outcome',outcome:'hit' },now,
  }));
  const refinish = (await reads.readHistoricalMembership('standard-practice')).members[0];
  assert.equal(refinish.id,'review');
  assert.equal(refinish.position,120002);
  assert.deepEqual(refinish.origin,before.origin);

  await applied(ports,command('x01','start-match',8,{
    matchId:'newest',legId:'first-leg',now:'2025-01-01',config:{ startScore:40,playerIds:['p'] },
  }));
  const mixed = await reads.readHistoricalMembership('x01');
  assert.deepEqual(mixed.members.map(row => [row.id,row.position]),[[undefined,2],['third',3],['newer',undefined],['newest',undefined]]);
  const projection = await ports.restore();
  await applied(ports,command('standard-practice','done',9,{ context:projection.practice.workspace.token }));
  db.exec("DELETE FROM practice_sessions WHERE id='review'"); // Simulate a future history deletion.
  assert.deepEqual((await reads.readHistoricalMembership('standard-practice')).members,[]);
  assert.deepEqual(await ports.execute(command('standard-practice','start',10,{ sessionId:'review',playerIds:['p'],now })),
    { status:'rejected',reason:'duplicate-session-id' });
  assert.equal(db.prepare("SELECT count(*) AS n FROM historical_binding WHERE target_key=?").get(historyBindingKey('first')).n,1);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('reset or replacement drops a Classic winning link and preserves its result', async t => {
  for (const kind of ['reset','start']) {
    const f = await importFixture(t,{ frames:1, seed(db,baseline) { activeClassic(db,baseline,1,{ finish:true }); } });
    const { classic } = await f.ports.restore();
    const request = kind === 'reset' ? { context:classic.context } : { workspaceId:'replacement',playerIds:['p'],maxTarget:1,now };
    await applied(f.ports,command('classic',kind,1,request));
    assert.equal(f.db.prepare('SELECT id FROM classic_sessions').get().id,'c-win');
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM classic_winning_undo').get().n,0);
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM classic_undo').get().n,0);
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
  }
});
