const test = require('node:test');
const assert = require('node:assert/strict');
const mock = require('./storage.cjs');
const { usePracticePreferences: store, practiceDefaults, getPracticePreferenceHydration } = require('../build/engine-tests/src/store/practicePreferencesStore');
mock.restore();

const key = 'darts-tracker-practice-preferences-v1';
const gameKey = 'darts-tracker-store-v1';
const tick = () => new Promise(resolve => setImmediate(resolve));

test('practice defaults hydrate without writing and never overwrite the game or theme keys', async () => {
    await store.persist.rehydrate();
    assert.equal(getPracticePreferenceHydration(), 'ready');
    assert.equal(mock.values.has(key), false);
    assert.deepEqual(prefs(), practiceDefaults);
    mock.values.set(gameKey, 'existing game');
    mock.values.set('darts-tracker-theme-v1', 'existing theme');
    store.getState().setPreferences({ input: 'dartboard', dartboardMode: 'precision', highlight: false });
    await tick();
    assert.deepEqual(JSON.parse(mock.values.get(key)), { version: 1, state: {
        input: 'dartboard', dartboardMode: 'precision', highlight: false,
    } });
    await store.persist.rehydrate();
    assert.deepEqual(prefs(), { input: 'dartboard', dartboardMode: 'precision', highlight: false });
    store.getState().restoreDefaults();
    await tick();
    assert.deepEqual(JSON.parse(mock.values.get(key)).state, practiceDefaults);
    assert.equal(mock.values.get(gameKey), 'existing game');
    assert.equal(mock.values.get('darts-tracker-theme-v1'), 'existing theme');
});

test('preference hydration guards writes and restores safe defaults for malformed values', async () => {
    mock.values.set(key, JSON.stringify({ version: 1, state: { input: 'unknown', dartboardMode: 9, highlight: null } }));
    const initial = mock.values.get(key);
    const hydration = store.persist.rehydrate();
    assert.equal(getPracticePreferenceHydration(), 'loading');
    store.getState().setPreferences({ highlight: false });
    await hydration;
    assert.deepEqual(prefs(), practiceDefaults);
    assert.equal(mock.values.get(key), initial);
});

function prefs() {
    const { input, dartboardMode, highlight } = store.getState();
    return { input, dartboardMode, highlight };
}
