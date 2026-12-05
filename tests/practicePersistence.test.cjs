const test = require('node:test');
const assert = require('node:assert/strict');
const { storage, values, restore } = require('./storage.cjs');
const { capturePracticeInput, readPractice } = require('../build/engine-tests/src/application/practiceOperations');
const { getPracticeSaveStatus } = require('../build/engine-tests/src/store/practiceSaveStatus');
const { useGameStore: store, isX01ConfirmationLocked } = require('../build/engine-tests/src/store/gameStore');
restore();

const key = 'darts-tracker-store-v1';
const now = '2026-12-04T09:00:00.000Z';
const state = () => store.getState();
const saved = () => JSON.parse(values.get(key));
const status = () => getPracticeSaveStatus(state().practice);
const current = () => readPractice(state().practice).data?.current;
const command = (type, sessionId = current()?.id) => state().changePractice({ type, sessionId });
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
    let resolve;
    const promise = new Promise(resolvePromise => { resolve = resolvePromise; });
    return { promise, resolve };
};
const originalWrite = storage.setItem;
const originalRead = storage.getItem;
const player = { id: 'p', name: 'Practice tester', createdAt: now };
const dart = (segment, multiplier = 1) => state().recordPracticeAttempt(capturePracticeInput(current()), {
    kind: 'dart', source: 'dartboard', landing: { kind: 'number', segment, multiplier },
});
const quick = outcome => state().recordPracticeAttempt(capturePracticeInput(current()), { kind: 'reported-outcome', outcome });
const start = () => state().changePractice({ type: 'start', playerIds: ['p'] });

async function rehydrate() {
    // Reset the in-memory state without writing over our isolated durable envelope.
    const envelope = values.get(key);
    store.setState(store.getInitialState(), true);
    await tick();
    if (envelope === undefined) values.delete(key);
    else values.set(key, envelope);
    await store.persist.rehydrate();
}

test.beforeEach(async () => {
    storage.setItem = originalWrite;
    storage.getItem = originalRead;
    values.set(key, JSON.stringify({ version: 4, state: { players: [player] } }));
    await rehydrate();
});
test.afterEach(async () => {
    storage.setItem = originalWrite;
    storage.getItem = originalRead;
    await tick();
});

test('restores play, pause, undo, completed review and Done in version 4', async () => {
    state().startAroundTheClock(['p'], 25);
    state().registerAroundTheClockDart(true);
    state().startMatch({ playerIds: ['p'], startScore: 301 });
    assert.ok(start());
    const id = current().id;
    assert.ok(dart(1));
    const oldContext = capturePracticeInput(current());
    await tick();
    assert.equal(saved().version, 4);
    await rehydrate();
    assert.equal(current().id, id);
    assert.equal(current().attempts.length, 1);
    assert.equal(state().aroundTheClockStatesByPlayer.p.maxTarget, 25);
    assert.equal(state().aroundTheClockStatesByPlayer.p.currentTarget, 2);
    assert.equal(state().currentMatch.startScore, 301);
    assert.equal(state().recordPracticeAttempt(oldContext, { kind: 'dart', source: 'keypad', landing: { kind: 'miss' } }), undefined);
    assert.ok(command('pause'));
    await tick();
    await rehydrate();
    assert.equal(current().status, 'paused');
    assert.ok(command('resume'));
    for (let segment = 2; segment <= 20; segment++) assert.ok(dart(segment));
    await tick();
    await rehydrate();
    assert.equal(state().practice.reviewSessionId, id);
    assert.equal(state().practice.history.length, 1);
    assert.ok(command('undo-winning', id));
    assert.ok(dart(20, 3));
    const finalAttempt = state().practice.history[0].attempts.at(-1);
    assert.equal(finalAttempt.ordinal, 21);
    assert.ok(command('done', id));
    await tick();
    await rehydrate();
    assert.equal(state().practice.reviewSessionId, undefined);
    assert.equal(state().practice.history.length, 1);
    assert.deepEqual(state().practice.history[0].attempts.at(-1), finalAttempt);
});

test('mixed version-2 restoration preserves session identity, timestamps and old darts through Undo', async () => {
    assert.ok(start());
    assert.ok(dart(1, 2));
    await tick();
    const old = saved().state.practice;
    assert.equal(old.version, 1);
    assert.ok(quick('target-missed'));
    await tick();
    await rehydrate();
    assert.equal(saved().version, 4);
    assert.equal(state().practice.version, 2);
    assert.equal(current().id, old.current.id);
    assert.equal(current().createdAt, old.current.createdAt);
    assert.deepEqual(current().attempts[0], old.current.attempts[0]);
    assert.deepEqual(current().attempts[1].input, {
        kind: 'reported-outcome', outcome: 'target-missed', intendedTarget: { kind: 'any-ring', segment: 2 },
    });
    assert.equal(command('undo'), true);
    await tick();
    await rehydrate();
    assert.equal(state().practice.version, 2);
    assert.equal(current().attempts.length, 1);
    assert.equal(current().nextOrdinal, 3);
});

test('retry persists the same version upgrade after a failed Quick write', async () => {
    assert.ok(start());
    await tick();
    storage.setItem = async () => { throw Error('storage unavailable'); };
    const result = quick('hit');
    assert.ok(result);
    await tick();
    assert.equal(status(), 'failed');
    assert.equal(saved().state.practice.version, 1);
    storage.setItem = originalWrite;
    state().retryPracticeSave();
    await tick();
    await rehydrate();
    assert.equal(status(), 'saved');
    assert.equal(state().practice.version, 2);
    assert.equal(current().id, result.sessionId);
    assert.deepEqual(current().attempts, [result.attempt]);
});

test('unrelated Classic and X01 saves retain unsupported and malformed practice payloads', async () => {
    for (const practice of [null, { version: 89, custom: [42, {}] }, { version: 1, history: { invalid: true } },
        { version: 1, history: [], reviewSessionId: 'missing' }]) {
        values.set(key, JSON.stringify({ version: 4, state: { players: [player], practice } }));
        await rehydrate();
        assert.equal(start(), false);
        assert.equal(command('done', 'missing'), false);
        state().startAroundTheClock(['p'], 30);
        state().startMatch({ playerIds: ['p'], startScore: 501 });
        await tick();
        assert.deepEqual(saved().state.practice, practice);
        assert.equal(saved().state.aroundTheClockStatesByPlayer.p.maxTarget, 30);
        assert.equal(saved().state.currentMatch.startScore, 501);
    }
});

test('failure before writing retains the draft, and repeated retries save only the latest snapshot', async () => {
    assert.ok(start());
    await tick();
    storage.setItem = async () => { throw Error('storage unavailable'); };
    assert.ok(dart(1));
    await tick();
    assert.equal(status(), 'failed');
    assert.equal(saved().state.practice.current.attempts.length, 0);
    assert.ok(dart(2));
    await tick();
    const practice = state().practice;
    const id = current().id;
    const gate = deferred();
    let writes = 0;
    storage.setItem = async (name, value) => { writes++; await gate.promise; await originalWrite(name, value); };
    state().retryPracticeSave();
    state().retryPracticeSave();
    assert.equal(status(), 'saving');
    assert.equal(saved().state.practice.current.attempts.length, 0);
    gate.resolve();
    await tick();
    assert.equal(writes, 1);
    assert.equal(status(), 'saved');
    assert.deepEqual(saved().state.practice, practice);
    assert.equal(current().id, id);
});

test('an earlier acknowledgement cannot acknowledge a newer practice snapshot', async () => {
    const first = deferred(), second = deferred();
    let writes = 0;
    storage.setItem = async (name, value) => { await (++writes === 1 ? first.promise : second.promise); await originalWrite(name, value); };
    assert.ok(start());
    assert.ok(dart(1));
    first.resolve();
    await tick();
    assert.equal(saved().state.practice.current.attempts.length, 0);
    assert.equal(status(), 'saving');
    second.resolve();
    await tick();
    assert.equal(status(), 'saved');
    assert.equal(saved().state.practice.current.attempts.length, 1);
});

test('write rejection after a side effect is acknowledged only after serialized read-back', async () => {
    assert.ok(start());
    await tick();
    const read = deferred();
    storage.getItem = async name => { await read.promise; return originalRead(name); };
    storage.setItem = async (name, value) => { await originalWrite(name, value); throw Error('acknowledgement lost'); };
    assert.ok(dart(1));
    await tick();
    assert.equal(saved().state.practice.current.attempts.length, 1);
    assert.equal(status(), 'saving');
    read.resolve();
    await tick();
    assert.equal(status(), 'saved');
    storage.setItem = originalWrite;
    storage.getItem = originalRead;
    await rehydrate();
    assert.equal(current().attempts.length, 1);
});

test('unreadable acknowledgement retains the exact candidate through recovery and a restart', async () => {
    assert.ok(start());
    await tick();
    storage.getItem = async () => { throw Error('cannot verify write'); };
    storage.setItem = async (name, value) => { await originalWrite(name, value); throw Error('acknowledgement lost'); };
    assert.ok(dart(1));
    await tick();
    assert.equal(status(), 'failed');
    const candidate = values.get(key);
    storage.getItem = originalRead;
    storage.setItem = originalWrite;
    state().retryPracticeSave();
    await tick();
    assert.equal(values.get(key), candidate);
    await rehydrate();
    assert.equal(status(), 'saved');
    assert.equal(current().attempts.length, 1);
});

test('X01 confirmation waits for practice writes and blocks every practice mutation during the lock', async () => {
    assert.ok(start());
    state().startMatch({ playerIds: ['p'], startScore: 40, visitCompletionPolicy: 'manual' });
    state().addDart(20, 2, state().currentLegId);
    await tick();
    const gate = deferred();
    let writes = 0;
    storage.setItem = async (name, value) => {
        if (++writes === 1) await gate.promise;
        await originalWrite(name, value);
    };
    assert.ok(dart(1));
    const before = state().practice;
    const { currentMatch, currentLegId, currentLegState } = state();
    const completing = state().confirmX01Visit({
        matchId: currentMatch.id, legId: currentLegId, playerId: 'p', legSnapshot: currentLegState,
    });
    assert.equal(isX01ConfirmationLocked(), true);
    for (const type of ['pause', 'resume', 'undo', 'abandon', 'undo-winning', 'done']) assert.equal(command(type), false);
    assert.equal(start(), false);
    assert.equal(dart(2), undefined);
    state().retryPracticeSave();
    gate.resolve();
    assert.equal((await completing).matchFinished, true);
    assert.deepEqual(saved().state.practice, before);
    assert.equal(saved().state.matches[0].status, 'COMPLETED');
    assert.equal(writes, 2);
});

test('the pre-practice allowlist demonstrably drops the field on a synthetic downgrade', async () => {
    assert.ok(start());
    assert.ok(dart(1));
    await tick();
    const envelope = saved();
    // Simulate the checkpoint's serializer: version 4, with only its prior persisted fields.
    const { practice, ...legacyFields } = envelope.state;
    assert.equal(practice.current.attempts.length, 1);
    values.set(key, JSON.stringify({ version: envelope.version, state: legacyFields }));
    await rehydrate();
    assert.equal(state().practice, undefined);
    assert.equal(current(), undefined);
    assert.deepEqual(state().players, [player]);
});
