const test = require('node:test');
const assert = require('node:assert/strict');
const { moveTutorialSlide, tutorialSwipe } = require('../build/engine-tests/src/components/tutorialNavigation');
const { describePracticeTarget, formatAccuracy, practiceLandingGroups } = require('../build/engine-tests/src/components/practicePerformancePresentation');
const { changePractice, capturePracticeInput, recordPracticeAttempt } = require('../build/engine-tests/src/application/practiceOperations');
const { getPracticePlayerStats } = require('../build/engine-tests/src/utils/practiceStats');

const date = '2026-12-04T20:00:00.000Z';
const start = () => changePractice({ version: 1, history: [] }, { type: 'start', playerIds: ['p'] }, { id: 'demo-player', now: date });
const quick = outcome => ({ kind: 'reported-outcome', outcome });
const dart = landing => ({ kind: 'dart', source: 'keypad', landing });
const record = (data, input) => recordPracticeAttempt(data, capturePracticeInput(data.current), input, date).next;

test('tutorial navigation is bounded and only deliberate horizontal swipes move a slide', () => {
    assert.equal(moveTutorialSlide(0, -1, 4), 0);
    assert.equal(moveTutorialSlide(3, 1, 4), 3);
    assert.equal(moveTutorialSlide(1, -1, 4), 0);
    assert.equal(moveTutorialSlide(2, 1, 4), 3);
    assert.equal(tutorialSwipe(-54, 8, 42), 1);
    assert.equal(tutorialSwipe(50, -9, 42), -1);
    assert.equal(tutorialSwipe(-41, 0, 42), undefined);
    assert.equal(tutorialSwipe(-90, 70, 42), undefined);
    assert.equal(tutorialSwipe(0, 90, 42), undefined);
});

test('target presentation distinguishes 0%, unattempted targets and unavailable historical outcomes', () => {
    const data = record(start(), quick('target-missed'));
    const complete = getPracticePlayerStats(data.current, 'p');
    assert.deepEqual(describePracticeTarget(complete.byTarget[0], complete.coverage), {
        accuracy: '0.0%', compactAccuracy: '0%', description: '0 hits from 1 attempt',
        accessibleLabel: 'Target 1, 0 hits from 1 attempt, 0.0%',
    });
    const untouched = describePracticeTarget(complete.byTarget[19], complete.coverage);
    assert.equal(untouched.accuracy, '—');
    assert.match(untouched.accessibleLabel, /Unattempted, accuracy unavailable$/);
    const damaged = structuredClone(data.current);
    damaged.attempts[0].input.intendedTarget.segment = 20;
    const partial = getPracticePlayerStats(damaged, 'p');
    assert.equal(formatAccuracy(partial.accuracy), '—');
    assert.match(describePracticeTarget(partial.byTarget[0], partial.coverage).accessibleLabel, /No verified attempts, accuracy unavailable$/);
});

test('mixed target labels use the verified aggregate and landing bars leave Quick outcomes out', () => {
    let data = start();
    for (const input of [
        quick('target-missed'),
        dart({ kind: 'miss' }),
        dart({ kind: 'bull', multiplier: 1 }),
        dart({ kind: 'number', segment: 1, multiplier: 2 }),
        quick('hit'),
        dart({ kind: 'number', segment: 3, multiplier: 1 }),
        dart({ kind: 'number', segment: 4, multiplier: 3 }),
        dart({ kind: 'bull', multiplier: 2 }),
    ]) data = record(data, input);
    const stats = getPracticePlayerStats(data.current, 'p');
    assert.equal(formatAccuracy(stats.accuracy), '50.0%');
    assert.equal(formatAccuracy(stats.detailed.coverage), '75.0%');
    const target = describePracticeTarget(stats.byTarget[0], stats.coverage);
    assert.equal(target.description, '1 hit from 4 attempts');
    assert.equal(target.accuracy, '25.0%');
    assert.deepEqual(practiceLandingGroups(stats).map(group => group.count), [1, 1, 1, 1, 1, 1]);
    const quickOnly = getPracticePlayerStats(record(start(), quick('hit')).current, 'p');
    assert.equal(formatAccuracy(quickOnly.accuracy), '100.0%');
    assert.equal(formatAccuracy(quickOnly.detailed.accuracy), '—');
    assert.deepEqual(practiceLandingGroups(quickOnly).map(group => group.count), [0, 0, 0, 0, 0, 0]);
});
