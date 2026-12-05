const test = require('node:test');
const assert = require('node:assert/strict');
const { capturePracticeInput, changePractice, readPractice, recordPracticeAttempt } = require('../build/engine-tests/src/application/practiceOperations');
const { clockStandings, replayClock } = require('../build/engine-tests/src/engine/practiceAroundTheClock');
const { targetRegions } = require('../build/engine-tests/src/components/dartboardLayout');
const { singleDartSubmission } = require('../build/engine-tests/src/engine/dartboardSelection');
const { getPracticePlayerStats, getPracticeCompletionStats } = require('../build/engine-tests/src/utils/practiceStats');
const { aggregatePlayerStats } = require('../build/engine-tests/src/utils/stats');

const now = '2026-12-04T09:00:00.000Z';
const start = (playerIds = ['a']) => changePractice({ version: 1, history: [] }, { type: 'start', playerIds }, { id: 'p1', now });
const resolve = (data, type, sessionId = data.current?.id ?? data.reviewSessionId) => changePractice(data, { type, sessionId }, { now, id: sessionId });
const miss = { kind: 'miss' };
const shot = (segment, multiplier = 1) => ({ kind: 'number', segment, multiplier });
const bull = multiplier => ({ kind: 'bull', multiplier });
const observation = (landing, source = 'dartboard') => ({ kind: 'dart', source, landing });
const throwDart = (data, landing, source) => recordPracticeAttempt(data, capturePracticeInput(data.current), observation(landing, source), now);
const turn = data => capturePracticeInput(data.current).turn;

test('live standings remain in turn order and give the lead to every tied player independently of turn', () => {
    const players = ['a', 'b', 'c', 'd'];
    const view = (completedTargets, playerIndex) => clockStandings(players, { completedTargets, playerIndex, dartSlot: 1 });
    const tied = view({ a: 3, b: 4, c: 4, d: 1 }, 0);
    assert.deepEqual(tied.map(row => row.id), players);
    assert.deepEqual(tied.map(row => row.lead), [undefined, 'Tied lead', 'Tied lead', undefined]);
    assert.deepEqual(tied.map(row => row.active), [true, false, false, false]);
    const overtaken = view({ a: 5, b: 4, c: 4, d: 1 }, 3);
    assert.deepEqual(overtaken.map(row => row.lead), ['Leader', undefined, undefined, undefined]);
    assert.equal(overtaken[3].active, true);
});

test('Quick-only completion records all intended targets without creating landings and can reopen', () => {
    let data = start();
    for (let segment = 1; segment <= 20; segment++) {
        const context = capturePracticeInput(data.current);
        const result = recordPracticeAttempt(data, context, { kind: 'reported-outcome', outcome: 'hit' }, now);
        assert.equal(result.sessionId, 'p1');
        assert.deepEqual(result.attempt.input, { kind: 'reported-outcome', outcome: 'hit', intendedTarget: { kind: 'any-ring', segment } });
        assert.equal(result.next.version, 2);
        assert.equal(result.attempt.ordinal, segment);
        data = result.next;
    }
    assert.ok(readPractice(JSON.parse(JSON.stringify(data))).writable);
    const stats = getPracticePlayerStats(data.history[0], 'a');
    assert.deepEqual([stats.recorded, stats.hits, stats.accuracy, stats.detailed.coverage, stats.detailed.accuracy], [20, 20, 1, 0, null]);
    assert.deepEqual(stats.detailed.landings, []);
    assert.deepEqual(stats.quick, { attempts: 20, hits: 20, missedTarget: 0 });
    const reopened = resolve(data, 'undo-winning');
    assert.equal(reopened.current.id, 'p1');
    assert.equal(reopened.version, 2);
    assert.equal(turn(reopened).target.segment, 20);
});

test('mixed attempts contribute to weighted target accuracy, with detailed-only analytics separated', () => {
    let data = start();
    for (const outcome of ['hit', 'target-missed', 'hit', 'target-missed', 'hit']) {
        data = recordPracticeAttempt(data, capturePracticeInput(data.current), { kind: 'reported-outcome', outcome }, now).next;
    }
    data = throwDart(data, miss, 'keypad').next;
    for (const multiplier of [1, 2, 3, 1]) data = throwDart(data, shot(turn(data).target.segment, multiplier), 'keypad').next;
    const stats = getPracticePlayerStats(data.current, 'a');
    assert.deepEqual([stats.recorded, stats.hits, stats.accuracy, stats.detailed.accuracy, stats.detailed.coverage], [10, 7, 0.7, 0.8, 0.5]);
    assert.equal(stats.dartsPerCompletedTarget, 10 / 7);
    assert.equal(stats.byTarget[1].accuracy, 0.5);
    assert.equal(stats.quick.missedTarget, 2);
    assert.equal(stats.misses, 1);
    assert.equal(stats.offTarget, 0);
    assert.deepEqual([stats.detailed.single, stats.detailed.double, stats.detailed.treble], [2, 1, 1]);
    assert.equal(resolve(data, 'undo').current.nextOrdinal, 11);
});

test('only established exact landings contribute to neighbouring numbers and bull distribution', () => {
    let data = start();
    for (const landing of [shot(20), shot(18), shot(6), bull(1), bull(2), shot(1)]) data = throwDart(data, landing).next;
    const stats = getPracticePlayerStats(data.current, 'a');
    assert.equal(stats.offTarget, 5);
    assert.equal(stats.detailed.neighboring, 2);
    assert.equal(stats.detailed.outerBull, 1);
    assert.equal(stats.detailed.innerBull, 1);
    assert.deepEqual(stats.detailed.landings, [['S20', 1], ['S18', 1], ['S6', 1], ['25', 1], ['Bull', 1], ['S1', 1]]);
});

test('invalid reported observations cannot create source or landing data or unlock a version-1 payload', () => {
    const data = start();
    const ctx = capturePracticeInput(data.current);
    for (const attempt of [{ kind: 'reported-outcome', outcome: 'miss' },
        { kind: 'reported-outcome', outcome: 'hit', landing: shot(1) },
        { kind: 'reported-outcome', outcome: 'hit', source: 'keypad' }]) {
        assert.equal(recordPracticeAttempt(data, ctx, attempt, now), undefined);
    }
    const { next } = recordPracticeAttempt(data, ctx, { kind: 'reported-outcome', outcome: 'hit' }, now);
    assert.equal(readPractice({ ...next, version: 1 }).writable, false);
    assert.equal(readPractice({ ...next, version: 3 }).writable, false);
    assert.equal(resolve(next, 'undo').version, 2);
});

test('every ring of all 20 numbers fits the cue and advances precisely one target', () => {
    for (const multiplier of [1, 2, 3]) {
        let data = start();
        for (let segment = 1; segment <= 20; segment++) {
            const target = turn(data).target;
            assert.deepEqual(target, { kind: 'any-ring', segment });
            const regions = targetRegions(target);
            assert.deepEqual(regions.map(region => region.kind), ['inner-single', 'treble', 'outer-single', 'double']);
            assert.ok(regions.every(region => region.sector.segment === segment));
            data = throwDart(data, shot(segment, multiplier)).next;
        }
        const session = data.history[0];
        assert.equal(session.id, 'p1');
        assert.equal(data.reviewSessionId, 'p1');
        assert.equal(session.winnerPlayerId, 'a');
        assert.equal(getPracticePlayerStats(session, 'a').accuracy, 1);
        assert.ok(readPractice(data).writable);
    }
});

test('one through four players rotate independently, and Undo crosses the boundary', () => {
    for (let size = 1; size <= 4; size++) {
        const ids = ['a', 'b', 'c', 'd'].slice(0, size);
        let data = start(ids);
        for (const id of ids) {
            assert.equal(turn(data).playerId, id);
            for (let target = 1; target <= 3; target++) {
                assert.equal(turn(data).target.segment, target);
                assert.equal(turn(data).dartSlot, target - 1);
                data = throwDart(data, shot(target)).next;
            }
        }
        assert.equal(turn(data).playerId, 'a');
        assert.equal(turn(data).target.segment, 4);
        data = resolve(data, 'undo');
        assert.equal(turn(data).playerId, ids.at(-1));
        assert.equal(turn(data).dartSlot, 2);
        assert.equal(turn(data).target.segment, 3);
    }
});

test('captures the pre-dart target regardless of observed landing and validates source and landing', () => {
    let data = start();
    const first = capturePracticeInput(data.current);
    assert.equal(recordPracticeAttempt(data, first, observation(bull(3)), now), undefined);
    assert.equal(recordPracticeAttempt(data, first, observation(shot(1), 'other'), now), undefined);
    const spoofed = { ...observation(shot(2), 'keypad'), intendedTarget: { kind: 'any-ring', segment: 2 } };
    const wrong = recordPracticeAttempt(data, first, spoofed, now);
    assert.deepEqual(wrong.attempt.input, { ...observation(shot(2), 'keypad'), intendedTarget: { kind: 'any-ring', segment: 1 } });
    data = wrong.next;
    assert.equal(recordPracticeAttempt(data, first, observation(shot(1)), now), undefined);
    for (const landing of [bull(1), bull(2), miss, shot(1, 3)]) data = throwDart(data, landing).next;
    const stats = getPracticePlayerStats(data.current, 'a');
    assert.deepEqual([stats.recorded, stats.hits, stats.offTarget, stats.misses], [5, 1, 3, 1]);
    assert.equal(stats.byTarget[0].accuracy, 0.2);
    assert.equal(stats.byTarget[1].accuracy, null);
});

test('single-use callbacks and reference revisions reject duplicates, undo, pause and session replacement', () => {
    let data = start();
    const first = capturePracticeInput(data.current);
    const submit = singleDartSubmission(({ input }) => { data = recordPracticeAttempt(data, first, input, now).next; });
    submit({ input: observation(shot(1)) });
    submit({ input: observation(shot(1)) });
    assert.equal(data.current.attempts.length, 1);
    data = resolve(data, 'undo');
    assert.equal(turn(data).target.segment, 1);
    assert.equal(recordPracticeAttempt(data, first, observation(shot(1)), now), undefined);
    assert.equal(data.current.nextOrdinal, 2);
    const second = capturePracticeInput(data.current);
    data = resolve(resolve(data, 'pause'), 'resume');
    assert.equal(recordPracticeAttempt(data, second, observation(shot(1)), now), undefined);
    const third = capturePracticeInput(data.current);
    const meta = { id: 'p2', now };
    assert.equal(changePractice(data, { type: 'start', playerIds: ['a'] }, meta), undefined);
    data = changePractice(data, { type: 'start', playerIds: ['a'], replaceId: 'p1' }, meta);
    assert.equal(data.history[0].status, 'abandoned');
    assert.equal(data.history[0].attempts.length, 0);
    assert.equal(recordPracticeAttempt(data, third, observation(shot(1)), now), undefined);
    assert.equal(throwDart(data, shot(1)).attempt.ordinal, 1);
});

test('the winning dart archives once and persisted review can reopen it under the same ID', () => {
    let data = start(['a', 'b']);
    while (data.current) {
        const { playerId, target } = turn(data);
        data = throwDart(data, playerId === 'a' ? shot(target.segment) : miss).next;
    }
    const result = data.history[0];
    assert.equal(result.attempts.length, 38);
    assert.equal(getPracticePlayerStats(result, 'a').playerCompleted, true);
    assert.equal(getPracticePlayerStats(result, 'b').playerCompleted, false);
    data = readPractice(JSON.parse(JSON.stringify(data))).data;
    data = resolve(data, 'undo-winning');
    assert.equal(data.current.id, result.id);
    assert.equal(turn(data).target.segment, 20);
    assert.equal(data.current.nextOrdinal, 39);
    assert.equal(data.history.length, 0);
    data = throwDart(data, shot(20, 2)).next;
    assert.equal(data.history[0].attempts.at(-1).ordinal, 39);
    data = resolve(data, 'done');
    assert.equal(resolve(data, 'undo-winning', result.id), undefined);
    assert.equal(data.history.length, 1);
});

test('counts use recorded darts, exclude unfinished targets from darts per target and weight outcome totals', () => {
    let data = start();
    for (const landing of [miss, shot(1), miss, miss, shot(2), bull(1), bull(2)]) data = throwDart(data, landing).next;
    assert.equal(getPracticePlayerStats(data.current, 'a').accuracy, 2 / 7);
    assert.equal(getPracticePlayerStats(data.current, 'a').dartsPerCompletedTarget, 5 / 2);
    assert.equal(getPracticePlayerStats(start().current, 'a').accuracy, null);
    assert.equal(getPracticePlayerStats(throwDart(start(), miss).next.current, 'a').accuracy, 0);
    const abandoned = resolve(data, 'abandon').history[0];
    let done = start();
    for (let segment = 1; segment <= 20; segment++) done = throwDart(done, shot(segment)).next;
    assert.deepEqual(getPracticeCompletionStats([abandoned, ...done.history, resolve(data, 'pause').current, data.current]), {
        finished: 1, abandoned: 1, excluded: 0, rate: 0.5,
    });
    assert.equal(aggregatePlayerStats([], [{ id: 'a' }], 'a').matchesPlayed, 0);
});

test('contradictory detail preserves knowing attempts without classifying unreliable targets', () => {
    let data = start();
    for (const landing of [shot(1), shot(2), miss]) data = throwDart(data, landing).next;
    data = resolve(data, 'abandon');
    const raw = JSON.parse(JSON.stringify(data));
    raw.history[0].attempts[1].input.intendedTarget.segment = 5;
    const view = readPractice(raw);
    assert.equal(view.writable, false);
    const stats = getPracticePlayerStats(view.data.history[0], 'a');
    assert.deepEqual([stats.recorded, stats.attempts, stats.coverage, stats.misses], [3, 1, 'partial', 0]);
    assert.equal(getPracticeCompletionStats(view.data.history).rate, null);
    const duplicate = JSON.parse(JSON.stringify(data)).history[0];
    duplicate.attempts[2].ordinal = duplicate.attempts[0].ordinal;
    assert.equal(replayClock(duplicate).classified.length, 0);
    assert.equal(getPracticePlayerStats(duplicate, 'a').recorded, 1);
    assert.equal(getPracticePlayerStats(duplicate, 'a').accuracy, null);
});
