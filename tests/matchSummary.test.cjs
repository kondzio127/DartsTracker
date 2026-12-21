const test = require('node:test');
const assert = require('node:assert/strict');
const mock = require('./storage.cjs');
const { useGameStore: store, getX01ConfirmationStatus } = require('../build/engine-tests/src/store/gameStore.js');
const { matchSummary } = require('../build/engine-tests/src/utils/matchSummary.js');
const { dart } = require('./helpers/persistence.cjs');
mock.restore();
const game = store.getState;
const context = () => ({ matchId: game().currentMatch.id, legId: game().currentLegId,
  legSnapshot: game().currentLegState, playerId: game().currentLegState.currentPlayerId });
const score = (...args) => game().recordDetailedDart(dart(...args), context());
const key = 'darts-tracker-store-v1';
test.before(async () => store.persist.rehydrate());
test.beforeEach(async () => store.setState(store.getInitialState(), true));

for (const policy of ['automatic', 'manual']) {
  test('Ordinary ' + policy + ' correction and different checkout preserve history and stats', async () => {
    game().startMatch({ playerIds: ['a','b'], startScore: 40, visitCompletionPolicy: policy });
    const original = context();
    await score(20);
    await score(10);
    await score(5, 2);
    if (policy === 'manual') await game().confirmX01Visit(context());
    const ticket = game().checkout;
    const undo = game().undoCheckout(ticket);
    assert.equal(await game().undoCheckout(ticket), false);
    assert.ok(await undo);
    assert.equal(context().matchId, original.matchId);
    assert.equal(context().legId, original.legId);
    assert.equal(context().legSnapshot.scoresByPlayer.a, 10);
    assert.deepEqual(context().legSnapshot.turnDarts.map(d => d.score), [20, 10]);
    assert.equal(JSON.parse(mock.values.get(key)).state.matches[0].status, 'IN_PROGRESS');
    game().undoDart(context());
    await score(10, 2);
    if (policy === 'manual') await game().confirmX01Visit(context());
    assert.equal(await game().undoCheckout(ticket), false);
    const saved = JSON.parse(mock.values.get(key)).state;
    assert.equal(saved.matches.length, 1);
    assert.equal(saved.checkout, undefined);
    const result = matchSummary(saved.matches[0], []);
    assert.equal(result.winner.id, 'a');
    assert.equal(result.winner.stats.recordedDarts.count, 2);
    assert.equal(result.winner.stats.average.value, 60);
    assert.equal(result.winner.finish, 40);
    assert.equal(result.results[1].stats.average.value, null);
    assert.equal(result.results[1].high, null);
    assert.deepEqual(result.winner.counts, [0,1,0,0,0,0]);
    game().dismissCheckout(game().checkout);
    assert.equal(game().checkout, undefined);
    await store.persist.rehydrate();
    assert.equal(game().checkout, undefined);
  });
}

test('Ordinary checkout correction refuses failure and reconciles lost response without replay', async t => {
  game().startMatch({ playerIds: ['a'], startScore: 40 });
  await score(20,2);
  const ticket = game().checkout;
  const { getItem, setItem } = mock.storage;
  t.after(() => Object.assign(mock.storage, { getItem, setItem }));
  mock.storage.setItem = async () => { throw Error('failed'); };
  assert.equal(await game().undoCheckout(ticket), false);
  assert.equal(game().currentMatch, undefined);
  assert.equal(game().matches[0].status, 'COMPLETED');
  let writes = 0;
  mock.storage.setItem = async (...args) => {
    writes++;
    await setItem(...args);
    mock.storage.getItem = async () => { throw Error('offline'); };
    throw Error('lost');
  };
  assert.equal(await game().undoCheckout(ticket), false);
  assert.equal(getX01ConfirmationStatus().kind, 'recovery');
  assert.equal(game().currentMatch, undefined);
  mock.storage.getItem = getItem;
  assert.ok(await game().checkX01Confirmation());
  assert.equal(context().legSnapshot.scoresByPlayer.a, 40);
  assert.equal(writes, 1);
});

test('Credited buckets are disjoint, retain zero and distinguish unavailable visits', () => {
  const visits = [0,39,40,59,60,99,100,139,140,179,180,undefined].map(totalScore =>
    ({ playerId: 'a', totalScore, isBust: false, isCheckout: false }));
  const match = { playerIds: ['a','b','c','d'], status:'COMPLETED', legs:[{visits}] };
  const {results} = matchSummary(match, []);
  assert.deepEqual(results[0].counts, [2,2,2,2,2,1]);
  assert.equal(results[0].high,180);
  assert.equal(results[0].stats.average.value, null);
  assert.equal(results[0].stats.scoringVisits.coverage.excluded, 1);
  assert.deepEqual(results[3].counts,[0,0,0,0,0,0]);
  assert.equal(matchSummary({...match,legs:[]},[]).winner, undefined);
  assert.equal(matchSummary({...match,legs:[{visits:visits.slice(0,1)}]},[]).results[0].high, 0);
});

test('An ordinary non-final checkout can be corrected until new gameplay', async () => {
  game().startMatch({ playerIds:['a','b'], startScore:40, bestOfLegs:3 });
  await score(20,2);
  assert.equal(game().checkout.final, false);
  assert.ok(await game().undoCheckout(game().checkout));
  assert.equal(context().playerId, 'a');
  await score(20,2);
  const ticket = game().checkout;
  await score(1);
  assert.equal(await game().undoCheckout(ticket), false);
  assert.equal(context().playerId, 'b');
});
