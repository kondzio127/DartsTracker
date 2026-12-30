const test = require('node:test');
const assert = require('node:assert/strict');
const mock = require('./storage.cjs');
const key = 'darts-tracker-store-v1';
const original = ' { "version": 999, "state": { "players": [{"id":"future","name":"Future player"}], "futureOnly":"marker" } } ';
const mutations = [];
mock.values.set(key, original);
mock.storage.setItem = async (...args) => { mutations.push(args); };
mock.storage.removeItem = async (...args) => { mutations.push(args); };
const { useGameStore, getGameHydrationStatus, retryGameHydration, committedGameplay } =
  require('../build/engine-tests/src/store/gameStore.js');
mock.restore();

test('cold startup refuses a future gameplay envelope before exposing its data', async () => {
  assert.equal(getGameHydrationStatus().status, 'loading');
  await new Promise(resolve => setImmediate(resolve));
  for (let i = 0; i < 3; i++) {
    assert.equal(getGameHydrationStatus().status, 'error');
    assert.equal(useGameStore.persist.hasHydrated(), false);
    const previous = useGameStore.getState();
    assert.equal(previous.addPlayer('Blocked'), undefined);
    previous.togglePlayerHidden('future');
    useGameStore.setState({ players: [{ id: 'blocked', name: 'Blocked' }] });
    useGameStore.persist.clearStorage();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(useGameStore.getState(), previous);
    assert.deepEqual(useGameStore.getState().players, []);
    assert.equal(await committedGameplay(), undefined);
    assert.equal(mock.values.get(key), original);
    assert.deepEqual(mutations, []);
    if (i < 2) await retryGameHydration();
  }
});
