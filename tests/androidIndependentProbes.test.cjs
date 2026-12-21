// Independent diagnostic reproductions for the uploaded 2.6c.3 snapshot.
// Place under tests/ in the isolated worktree and compile with the existing test setup.
// These assertions intentionally FAIL on the reviewed snapshot. Adapt fault hooks if
// the implementation changes. Manual confirmation and cap tests enforce the stated
// handover policy; an explicitly approved alternative requires updated assertions.
// Helper adapted from the supplied androidResponsiveness.test.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { join, dirname } = require('node:path');
const { realpathSync } = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { fixture } = require('./helpers/sqlite.cjs');
const { dart, quick, now } = require('./helpers/persistence.cjs');
const { createGameplay, MAX_PENDING } = require('../build/engine-tests/android-gameplay/controller.js');
const { openFreshGameDatabase } = require('../build/engine-tests/src/database/freshGameDatabase.js');
const { capturePracticeInput } = require('../build/engine-tests/src/application/practiceOperations.js');
const { getPlayerMatchStats, aggregatePlayerStats } = require('../build/engine-tests/src/utils/stats.js');
const { getPracticePlayerStats } = require('../build/engine-tests/src/utils/practiceStats.js');

async function app(t, { configure = () => {}, players = 1 } = {}) {
  let owner, game;
  t.after(() => owner?.close());
  const path = join(realpathSync.native(dirname(fixture(t).path)), 'game.db');
  let record = { state: 'new', path }, serial = 0;
  const binding = {
    async read() { return record; },
    async compareAndSet(expected, next) { assert.deepEqual(record, expected); record = next; return true; },
  };
  async function restart(abrupt = false) {
    if (!abrupt) await game?.flush();
    // Abrupt: the old controller and its unsent queue are dropped, as on process death.
    await owner?.close();
    game = createGameplay(async () => {
      owner = await openFreshGameDatabase({ path, binding, metadata: { id: () => 'id-' + ++serial, now: () => now } });
      configure(owner.coordinator);
      return owner;
    });
    await game.start();
    assert.equal(game.phase(), 'ready');
  }
  await restart();
  const read = () => game.screen();
  for (let i = 0; i < players; i++) {
    assert.ok(await read().addPlayer(['Ada', 'Ben', 'Cy'][i]));
  }
  const rows = sql => {
    const db = new DatabaseSync(path, { readOnly: true });
    try { return db.prepare(sql).all(); } finally { db.close(); }
  };
  return { read, game: () => game, restart, kill: () => restart(true), rows, playerIds: read().players.map(p => p.id) };
}
const context = read => ({ matchId: read().currentMatch.id, legId: read().currentLegId,
  playerId: read().currentLegState.currentPlayerId, legSnapshot: read().currentLegState });
const remaining = read => read().currentLegState.scoresByPlayer[read().currentLegState.currentPlayerId];
// Detailed records without generated identifiers, ordered by throw.
const darts = rows => rows(`SELECT v.sequence, v.player_id, v.credited_total AS total_score, v.created_at, v.remaining_before, v.remaining_after, v.is_bust,
    v.is_checkout, d.position, d.score, d.segment, d.multiplier, d.source, d.intention
  FROM x01_visits v JOIN x01_visit_darts d ON d.match_id=v.match_id AND d.leg_id=v.leg_id AND d.visit_id=v.id
  ORDER BY v.sequence, d.position`).map(row => ({ ...row }));
const strip = match => JSON.parse(JSON.stringify(match, (key, value) =>
  ['id', 'legId', 'matchId', 'createdAt', 'finishedAt', 'startingPlayerId'].includes(key) ? undefined : value));


test('probe retained stale action accepts repeated old gesture', async t => {
 const {read,game,playerIds,rows}=await app(t);
 await read().startMatch({playerIds,startScore:501,visitCompletionPolicy:'automatic'});
 const old=read().recordDetailedDart, ctx=context(read);
 const first=old(dart(20),ctx); const second=old(dart(20),ctx);
 console.log('STALE',first.outcome,second.outcome,game().pending(),read().currentLegState.turnDarts.length);
 await game().flush(); console.log('STALE SAVED',read().currentLegState.turnDarts.map(d=>d.score));
 assert.equal(read().currentLegState.turnDarts.length,1);
});
test('probe rejected atomic undo-visit leaves the committed visit intact', async t => {
 let rejectUndo=false, injected=0;
 const {read,game,playerIds,rows,restart}=await app(t,{configure:c=>{const submit=c.submit;c.submit=async(req,...rest)=>{
 if (rejectUndo && req.command.kind === 'undo-visit') {
   injected++;
   return {status:'rejected',reason:'injected'};
 }
 return submit(req,...rest);};}});
 await read().startMatch({playerIds,startScore:501,visitCompletionPolicy:'automatic'});
 for(const x of [20,5,1])read().recordDetailedDart(dart(x),context(read));
 await game().flush(); rejectUndo=true;
 read().undoDart(context(read)); await game().flush();
 assert.equal(injected, 1);
 assert.equal(game().phase(), 'locked');
 await game().start();
 await restart();
 assert.equal(read().currentLegState.turnDarts.length, 0);
 assert.equal(read().currentLegState.visits.length, 1);
 assert.deepEqual(darts(rows).map(d => d.score), [20,5,1]);
});
test('probe queue capacity bypass for repeated pause using same old action',async t=>{
 let release;const gate=new Promise(r=>release=r);let hold=false;
 const {read,game,playerIds}=await app(t,{configure:c=>{const submit=c.submit;c.submit=async(...args)=>{if(hold)await gate;return submit(...args);};}});
 await read().changePractice({type:'start',playerIds}); hold=true;
 for(let i=0;i<9;i++)read().recordPracticeAttempt(capturePracticeInput(read().practice.current),quick(false));
 const sessionId=read().practice.current.id; const change=read().changePractice;
 for(let i=0;i<5;i++)change({type:'pause',sessionId});
 const count=game().pending(); console.log('PAUSE QUEUE',count,read().practice.current.status);
 release(); await game().flush(); console.log('PAUSE FINAL',game().phase(),game().pending());
 assert.ok(count<=MAX_PENDING);
});
// 2.6c.3 second UAT revision: Manual confirmation advances the working projection and saves in the background.
test('probe manual confirm advances immediately and saves the exact visit',async t=>{
 let release;const gate=new Promise(r=>release=r);let hold=false;
 const {read,game,playerIds}=await app(t,{players:2,configure:c=>{const submit=c.submit;c.submit=async(...args)=>{if(hold)await gate;return submit(...args);};}});
 await read().startMatch({playerIds,startScore:501,visitCompletionPolicy:'manual'}); hold=true;
 for(let i=0;i<3;i++)read().recordDetailedDart(dart(20),context(read));
 const confirmation = read().confirmX01Visit(context(read));
 const phase=game().phase(); const player=read().currentLegState.currentPlayerId;
 console.log('CONFIRM',phase,game().pending(),player,playerIds[1]);
 assert.equal(phase,'ready'); assert.equal(player,playerIds[1]);
 release(); await confirmation; await game().flush();
 assert.equal(read().currentLegState.scoresByPlayer[playerIds[0]],441);
 assert.equal(read().currentLegState.currentPlayerId,playerIds[1]);
});
test('probe Check again retries rejected input without explicit retry',async t=>{
 let reject=false;
 const {read,game,playerIds}=await app(t,{configure:c=>{const submit=c.submit;c.submit=async(...args)=>reject?{status:'rejected',reason:'injected'}:submit(...args);}});
 await read().startMatch({playerIds,startScore:501,visitCompletionPolicy:'manual'}); reject=true;
 read().recordDetailedDart(dart(20),context(read)); await game().flush(); console.log('REJECT',game().phase(),game().pending());
 reject=false; await game().start(); await game().flush(); console.log('CHECK AGAIN',game().phase(),game().pending(),remaining(read));
 assert.equal(remaining(read),501, "Check again must not silently commit a rejected input");
});
test('probe stale practice callback accepts duplicate of same turn',async t=>{
 const {read,game,playerIds}=await app(t);
 await read().changePractice({type:'start',playerIds});
 const record=read().recordPracticeAttempt, ctx=capturePracticeInput(read().practice.current);
 const first=record(ctx,quick(false)), second=record(ctx,quick(false)); console.log('PRACTICE STALE',!!first.attempt,!!second.attempt,game().pending(),read().practice.current.attempts.length);
 await game().flush(); console.log('PRACTICE STALE FINAL',game().phase(),game().pending(),read().practice.current.attempts.length);
 assert.equal(await second,undefined);
});
