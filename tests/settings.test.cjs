const test = require('node:test');
const assert = require('node:assert/strict');
const mock = require('./storage.cjs');
const { useGameStore: games, committedGameplay } = require('../build/engine-tests/src/store/gameStore');
const { useThemeStore: themes } = require('../build/engine-tests/src/theme/themeStore');
const { usePracticePreferences: practice } = require('../build/engine-tests/src/store/practicePreferencesStore');
const { useX01Preferences: prefs, normalizeDefaults } = require('../build/engine-tests/src/store/x01Preferences');
const { usePreferenceErrors } = require('../build/engine-tests/src/store/preferenceStorage');
const { historyJSON, overview, exportHistory } = require('../build/engine-tests/src/application/gameplayExport');
mock.restore();
const key = 'darts-tracker-x01-defaults-v1';
const gameKey = 'darts-tracker-store-v1';
const custom = { startScore: 301, bestOfLegs: 5, visitCompletionPolicy: 'manual',
    method: 'dartboard', mode: 'assisted', highlightTarget: true };

test('missing defaults and malformed fields retain the original X01 behaviour', () => {
    assert.deepEqual(normalizeDefaults(null), { startScore: 501, bestOfLegs: 1, visitCompletionPolicy: 'automatic',
        method: 'keypad', mode: 'direct', highlightTarget: false });
    assert.deepEqual(normalizeDefaults({ startScore: '301', bestOfLegs: 2, visitCompletionPolicy: 'other',
        method: 'grid', mode: 'assisted', highlightTarget: 1 }), { ...normalizeDefaults(), mode: 'assisted' });
});

test('independent v1 stores survive restart, setup overrides and reset leave the active match intact', async () => {
    await games.persist.rehydrate();
    mock.values.set('darts-tracker-theme-v1', JSON.stringify({ version: 1, state: { themeId: 'precisionLab' } }));
    mock.values.set('darts-tracker-practice-preferences-v1', JSON.stringify({ version: 1,
        state: { input: 'quick', dartboardMode: 'precision', highlight: false } }));
    await themes.persist.rehydrate();
    await practice.persist.rehydrate();
    prefs.getState().update(custom);
    const saved = mock.values.get(key);
    prefs.getState().update(normalizeDefaults());
    mock.values.set(key, saved);
    await prefs.persist.rehydrate();
    assert.deepEqual(prefs.getState().defaults, custom);
    assert.equal(themes.getState().themeId, 'precisionLab');
    assert.equal(practice.getState().input, 'quick');
    assert.equal(mock.values.has(gameKey), false);
    games.getState().addPlayer('Ada');
    const playerIds = [games.getState().players[0].id];
    games.getState().startMatch({ ...prefs.getState().defaults, playerIds, startScore: 40 });
    const state = await committedGameplay();
    assert.equal(state.currentMatch.startScore, 40);
    assert.equal(state.currentMatch.bestOfLegs, 5);
    assert.equal(state.currentMatch.visitCompletionPolicy, 'manual');
    assert.equal(prefs.getState().defaults.startScore, 301);
    const raw = mock.values.get(gameKey);
    prefs.getState().update(normalizeDefaults());
    themes.getState().setTheme('neonArena');
    practice.getState().restoreDefaults();
    assert.equal(practice.getState().input, 'grid');
    assert.equal(await committedGameplay(), state);
    assert.equal(mock.values.get(gameKey), raw);
    assert.equal(overview(state)['Unfinished play'], 'Yes');
    assert.equal(JSON.parse(historyJSON(state)).matches.length, 0);
});

test('overview and versioned history retain attribution and bust evidence while excluding internals', () => {
    const visit = { id: 'v', playerId: 'a', isBust: true, scores: [60], remainingBefore: 40,
        remainingAfter: 40, journal: 'secret' };
    const s = { ...games.getInitialState(), players: [{ id: 'a' }, { id: 'b', isHidden: true, path: 'secret' }],
        matches: [{ status: 'COMPLETED', id: 'm', legs: [{ id: 'l', visits: [visit] }] }], receipts: ['secret'] };
    assert.deepEqual(Object.values(overview(s)), [1, 1, 1, 1, 0, 0, 'No']);
    const text = historyJSON(s);
    assert.ok(!text.includes('secret'));
    const data = JSON.parse(text);
    assert.equal(data.version, 1);
    const { journal, ...expected } = visit;
    assert.deepEqual(data.matches[0].legs[0].visits[0], expected);
    const broken = { ...s, practice: { version: 999 } };
    assert.equal(overview(broken)['Standard sessions in history'], undefined);
    assert.throws(() => historyJSON(broken));
});

test('refuses mismatched saves and reports delivery errors', async () => {
    const raw = mock.values.get(gameKey);
    mock.values.delete(gameKey);
    assert.match(await exportHistory(committedGameplay, () => 'sent'), /pending/);
    mock.values.set(gameKey, raw);
    assert.match(await exportHistory(committedGameplay, async () => { throw Error('share'); }), /Could not/);
});

test('preference write errors are observable until retry succeeds', async () => {
    const save = mock.storage.setItem;
    mock.storage.setItem = async () => { throw Error('full'); };
    try {
        prefs.getState().update(custom);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(usePreferenceErrors.getState()[key], true);
    } finally { mock.storage.setItem = save; }
    prefs.getState().update(custom);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(usePreferenceErrors.getState()[key], false);
});

const tick = () => new Promise(resolve => setImmediate(resolve));
const practiceKey = 'darts-tracker-practice-preferences-v1';
const themeKey = 'darts-tracker-theme-v1';
const envelope = state => JSON.stringify({ version: 1, state });
const recoveries = [
    [prefs, key, () => prefs.getState().reset(), envelope({defaults:custom}), s => s.defaults.startScore===501],
    [practice, practiceKey, () => practice.getState().recoverDefaults(), envelope({input:'quick',dartboardMode:'assisted',highlight:false}), s => s.input==='grid'],
    [themes, themeKey, () => themes.getState().reset(), envelope({themeId:'precisionLab'}), s => s.themeId==='neonArena'],
];

test('corrupt and future preferences remain untouched until confirmed recovery, then survive hydration', async () => {
    const rawGame = mock.values.get(gameKey);
    for (const [store, storageKey, reset, , expected] of recoveries) {
        for (const raw of ['{broken', envelope([]), envelope({}), JSON.stringify({ version: 99, state: {} })]) {
            mock.values.set(storageKey, raw);
            await store.persist.rehydrate();
            assert.equal(mock.values.get(storageKey), raw);
            assert.equal(store.persist.hasHydrated(), false);
            if (storageKey === themeKey) themes.getState().setTheme('precisionLab');
            assert.equal(mock.values.get(storageKey), raw);
            reset();
            await tick();
            await store.persist.rehydrate();
            assert.equal(store.persist.hasHydrated(), true);
            assert.equal(expected(store.getState()), true);
            assert.equal(JSON.parse(mock.values.get(storageKey)).version, 1);
        }
    }
    assert.equal(mock.values.get(gameKey), rawGame);
});

test('late theme read yields to explicit choice; reset defeats late reads for every store', async () => {
    const get = mock.storage.getItem;
    try {
        let release;
        mock.storage.getItem = async () => new Promise(resolve => { release = resolve; });
        const hydration = themes.persist.rehydrate();
        themes.getState().setTheme('precisionLab');
        themes.getState().setTheme('neonArena');
        release(envelope({ themeId: 'precisionLab' }));
        await hydration;
        assert.equal(themes.getState().themeId, 'neonArena');
        assert.equal(JSON.parse(mock.values.get(themeKey)).state.themeId, 'neonArena');
        for (const [store, storageKey, reset, late, check] of recoveries) {
            const read = store.persist.rehydrate();
            reset();
            release(late);
            await read;
            assert.equal(check(store.getState()), true);
            assert.ok(mock.values.get(storageKey));
        }
    } finally { mock.storage.getItem = get; }
});

test('transient read failure is retryable and failed partial recovery reports per-store failures', async () => {
    const get = mock.storage.getItem, set = mock.storage.setItem;
    mock.values.set(themeKey, envelope({ themeId: 'precisionLab' }));
    mock.storage.getItem = async () => { throw Error('unavailable'); };
    try {
        await themes.persist.rehydrate();
        themes.getState().setTheme('neonArena');
        assert.equal(JSON.parse(mock.values.get(themeKey)).state.themeId, 'precisionLab');
    } finally { mock.storage.getItem = get; }
    await themes.persist.rehydrate();
    assert.equal(themes.getState().themeId, 'neonArena');
    mock.storage.setItem = async (k,v) => { if (k === practiceKey) throw Error('full'); return set(k,v); };
    try {
        for (const [, , reset] of recoveries) reset();
        await tick();
        assert.equal(usePreferenceErrors.getState()[practiceKey], true);
        assert.equal(usePreferenceErrors.getState()[key], false);
        assert.equal(usePreferenceErrors.getState()[themeKey], false);
    } finally { mock.storage.setItem = set; }
    practice.getState().recoverDefaults();
    await tick();
    assert.equal(usePreferenceErrors.getState()[practiceKey], false);
});

test('committed export rejects malformed, missing-version and unsupported envelopes; empty install is valid', async () => {
    const raw = mock.values.get(gameKey);
    const original = JSON.parse(raw);
    for (const invalid of ['', '{', 'null', '[]', JSON.stringify({state:original.state}),
        JSON.stringify({...original,version:999}), JSON.stringify({...original,state:[]}),
        JSON.stringify({...original,state:{...original.state,players:undefined}})]) {
        mock.values.set(gameKey, invalid);
        assert.equal(await committedGameplay(), undefined);
        assert.equal(mock.values.get(gameKey), invalid);
    }
    mock.values.set(gameKey, raw);
    assert.ok(await committedGameplay());
    await games.setState(games.getInitialState(), true);
    await committedGameplay();
    mock.values.delete(gameKey);
    assert.ok(await committedGameplay());
    mock.values.set(gameKey, JSON.stringify({version:4,state:{}}));
    assert.equal(await committedGameplay(), undefined);
    mock.values.delete(gameKey);
});
