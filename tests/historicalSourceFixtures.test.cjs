const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const test = require('node:test');
const fixtures = require('./fixtures/historical-source/values.cjs');
const mock = require('./storage.cjs');

const { useGameStore: store } = require('../build/engine-tests/src/store/gameStore.js');
const { getPlayerMatchStats } = require('../build/engine-tests/src/utils/stats.js');
const { readPractice } = require('../build/engine-tests/src/application/practiceOperations.js');
const { replayClock } = require('../build/engine-tests/src/engine/practiceAroundTheClock.js');
mock.restore();

const key = 'darts-tracker-store-v1';
const { setItem } = mock.storage;
const stateOf = name => JSON.parse(fixtures[name]).state;

function sourceDigest(value) {
  const keyBytes = Buffer.from(key, 'utf16le');
  const payload = Buffer.from(value ?? '', 'utf16le');
  const keyHeader = Buffer.alloc(8);
  keyHeader.writeBigUInt64LE(BigInt(keyBytes.length / 2));
  const valueHeader = Buffer.alloc(9);
  valueHeader[0] = Number(value !== null);
  valueHeader.writeBigUInt64LE(BigInt(payload.length / 2), 1);
  return createHash('sha256').update('DartsTracker/source/1\0', 'ascii')
    .update(keyHeader).update(keyBytes).update(valueHeader).update(payload).digest('hex');
}

async function hydrateCopy(name) {
  await store.setState(store.getInitialState(), true);
  mock.values.clear();
  const original = fixtures[name];
  const digest = sourceDigest(original);
  const writes = [];
  if (original !== null) mock.values.set(key, original);
  mock.storage.setItem = async (writeKey, candidate) => {
    assert.equal(writeKey, key);
    writes.push(candidate);
    await setItem(writeKey, candidate);
  };
  try {
    await store.persist.rehydrate();
    assert.equal(fixtures[name], original);
    assert.equal(sourceDigest(fixtures[name]), digest);
    return { state: store.getState(), writes, hydrated: store.persist.hasHydrated() };
  } finally {
    mock.storage.setItem = setItem;
  }
}

test.before(async () => { await store.persist.rehydrate(); });

test('source framing distinguishes missing, empty and malformed values and preserves all code units', () => {
  const names = Object.keys(fixtures);
  const digests = new Set(names.map(name => sourceDigest(fixtures[name])));
  assert.equal(digests.size, names.length);
  assert.equal(sourceDigest(fixtures.missing), '9680ca87a10f8ccdd3a91c7f7742d448326614c7cc1bdc85672a32f71df711af');
  assert.equal(sourceDigest(fixtures.empty), '8891ad1695d95b1a8178452e8f0a8b57b23f3f4fa5be9c4c2c6bb681fb14f5c8');
  for (const name of names) {
    const value = fixtures[name];
    if (value === null) continue;
    const expected = Buffer.alloc(value.length * 2);
    for (let i = 0; i < value.length; i++) expected.writeUInt16LE(value.charCodeAt(i), i * 2);
    assert.deepEqual(Buffer.from(value, 'utf16le'), expected, name);
    assert.equal(expected.toString('utf16le'), value, name);
  }
  assert.equal(Buffer.from('\0🎯\uD800\uDFFF\uD800', 'utf16le').toString('hex'), '00003cd8afdf00d8ffdf00d8');
  assert.equal(JSON.parse(fixtures.unicodeAndUnknown).state.future[8].charCodeAt(0), 0xD800);
  assert.equal(JSON.parse(fixtures.unicodeAndUnknown).state.future[9].charCodeAt(0), 0xDFFF);
  assert.match(fixtures.unicodeAndUnknown, /\\uDFFF/);
  assert.match(fixtures.duplicateMembers, /"name":"First","\\u006eame":"Second"/);
  assert.equal(JSON.parse(fixtures.duplicateMembers).version, 3);
  assert.deepEqual(stateOf('duplicateMembers').players, []);
  assert.notEqual(JSON.stringify(JSON.parse(fixtures.duplicateMembers)), fixtures.duplicateMembers);
  assert.throws(() => JSON.parse(fixtures.malformed), SyntaxError);
});

test('historical writer shapes distinguish versions, missing values, ordering and compatibility defaults', async () => {
  const v1 = stateOf('v1');
  assert.deepEqual(Object.keys(v1), ['players', 'matches', 'aroundTheClockSessions']);
  assert.deepEqual(v1.matches.map(match => match.id), ['z', 'a']);
  assert.equal(v1.matches[0].createdAt, v1.matches[1].createdAt);
  assert.equal(v1.players[0].name, v1.players[1].name);
  assert.equal(v1.players[1].isHidden, true);
  assert.equal(v1.players[1].nickname, '');
  assert.equal('remainingBefore' in v1.matches[0].legs[0].visits[0], false);
  assert.equal('results' in v1.aroundTheClockSessions[0], false);

  const legacy = await hydrateCopy('v1');
  assert.equal(legacy.hydrated, true);
  assert.equal(legacy.writes.length, 1);
  assert.deepEqual(legacy.state.matches.map(match => match.status), ['COMPLETED', 'ABANDONED']);
  assert.equal(legacy.state.aroundTheClockSessions[0].results[0].dartsThrown, 42);
  assert.deepEqual(legacy.state.aroundTheClockSessions[0].results[0].hitsByNumber, {});
  assert.equal('hitsByNumber' in stateOf('v1').aroundTheClockSessions[0], false);
  const noTotals = await hydrateCopy('classicMissingAggregates');
  assert.equal(noTotals.state.aroundTheClockSessions[0].maxTarget, 20);
  assert.equal(noTotals.state.aroundTheClockSessions[0].results[0].dartsThrown, 0);
  assert.equal('dartsThrown' in stateOf('classicMissingAggregates').aroundTheClockSessions[0], false);

  assert.equal((await hydrateCopy('v2')).state.currentMatch.status, 'IN_PROGRESS');
  assert.equal((await hydrateCopy('v3')).state.matches[0].status, 'ABANDONED');
  assert.equal((await hydrateCopy('v4')).writes.length, 0);
  assert.equal((await hydrateCopy('versionless')).writes.length, 0);
  assert.equal((await hydrateCopy('earlyZero')).writes.length, 1);
  const future = await hydrateCopy('futureEnvelope');
  assert.equal(future.hydrated, false);
  assert.equal(future.writes.length, 0);
  assert.equal(mock.values.get(key), fixtures.futureEnvelope);
  assert.equal((await hydrateCopy('missing')).writes.length, 0);
  assert.equal((await hydrateCopy('malformed')).hydrated, false);
});

test('partial or contradictory X01 evidence stays distinct from observed scores and landings', () => {
  const [{ legs, ...header }] = stateOf('partialX01').matches;
  const [scoreOnly, sparse, conflict, noSummary, summaryOnly] = legs[0].visits;
  assert.deepEqual(scoreOnly.scores, [20, 0]);
  assert.deepEqual(sparse.scores, [null, 40]);
  assert.equal(conflict.scores[0], 20);
  assert.equal(conflict.multipliers[0], 2);
  assert.equal(noSummary.totalScore, undefined);
  assert.equal(summaryOnly.totalScore, 0);
  assert.deepEqual(summaryOnly.scores, []);
  assert.equal(summaryOnly.isBust, null);
  const stats = getPlayerMatchStats({ ...header, legs }, 'a');
  assert.equal(stats.visits, 5);
  assert.equal(stats.recordedDarts.count, 4);
  assert.equal(stats.recordedDarts.coverage.quality, 'partial');
  assert.equal(stats.average.darts, 2);
  assert.equal(stats.average.value, 30);

  const duplicate = stateOf('duplicateIds');
  assert.equal(duplicate.players[0].id, duplicate.players[1].id);
  assert.equal(duplicate.matches[0].id, duplicate.matches[1].id);
  const broken = stateOf('brokenReferences');
  assert.equal(broken.players.some(player => player.id === broken.matches[0].playerIds[1]), false);
  assert.notEqual(broken.matches[0].id, broken.matches[0].legs[0].matchId);
  const conflictCopies = stateOf('conflictingCopies');
  assert.equal(conflictCopies.currentMatch.id, conflictCopies.matches[0].id);
  assert.notEqual(conflictCopies.currentMatch.bestOfLegs, conflictCopies.matches[0].bestOfLegs);
});

test('the earliest v1 visit-total format can masquerade as darts or a modern checkout', async () => {
  const [match] = stateOf('v1PaddedVisitTotals').matches;
  const [first, , , , bust, , checkout] = match.legs[0].visits;
  assert.deepEqual(first.scores, [40, 0, 0]);
  assert.deepEqual(bust.scores, [80, 0, 0]);
  assert.equal(bust.isBust, true);
  assert.equal(bust.totalScore, 80);
  assert.equal(bust.remainingAfter, 81);
  assert.deepEqual(checkout.scores, [81, 0, 0]);
  assert.equal(checkout.isCheckout, true);
  assert.equal(checkout.remainingAfter, 0);
  assert.equal(checkout.multipliers, undefined);

  const legacy = await hydrateCopy('v1PaddedVisitTotals');
  assert.equal(legacy.state.matches[0].status, 'COMPLETED');
  assert.deepEqual(legacy.state.matches[0].legs[0].visits, match.legs[0].visits);
  // These native calculator results are why the compatibility projection needs evidence guards.
  const stats = getPlayerMatchStats(match, 'a');
  assert.equal(stats.recordedDarts.count, 3);
  assert.equal(stats.outcomes.busts, 0);
  assert.equal(stats.outcomes.checkouts, 1);
});

test('source lexemes survive rounding, underflow and offset-date parsing', () => {
  const source = fixtures.numericLexemes;
  const parsed = JSON.parse(source);
  assert.equal(parsed.version, 4);
  assert.equal(parsed.state.unknown.rounded, 9007199254740992);
  assert.equal(parsed.state.unknown.underflow, 0);
  assert.match(source, /"version":4\.0000000000000001/);
  assert.match(source, /"rounded":9007199254740993/);
  assert.match(source, /"underflow":1e-400/);
  assert.equal(Date.parse(parsed.state.unknown.offsetDate), Date.parse('2024-02-01T12:00:00.000Z'));
  assert.notEqual(JSON.stringify(parsed), source);
});

test('Manual pending visits stay editable and recovery of committed checkout only rewrites the disposable copy', async () => {
  for (const [name, outcome] of [['manualCheckout', 'CHECKOUT'], ['manualBust', 'BUST']]) {
    const { state, writes } = await hydrateCopy(name);
    assert.equal(writes.length, 0);
    assert.equal(state.currentLegState.turnStatus, outcome);
    assert.equal(state.currentLegState.turnDarts.length, 1);
    assert.equal(state.currentLegState.visits.length, 0);
    assert.equal(state.currentLegState.winnerPlayerId, undefined);
  }

  const nextLeg = await hydrateCopy('committedCheckout');
  assert.equal(nextLeg.writes.length, 1);
  assert.notEqual(nextLeg.state.currentLegId, 'leg');
  assert.equal(nextLeg.state.currentLegState.currentPlayerId, 'b');
  assert.deepEqual(nextLeg.state.currentMatch.legs[0].visits, stateOf('committedCheckout').currentLegState.visits);
  await store.persist.rehydrate();
  assert.equal(store.getState().currentLegId, nextLeg.state.currentLegId);
  assert.equal(stateOf('committedCheckout').currentMatch.legs.length, 0);

  const matchFinish = await hydrateCopy('committedMatchFinish');
  assert.equal(matchFinish.writes.length, 1);
  assert.equal(matchFinish.state.currentMatch, undefined);
  assert.equal(matchFinish.state.matches[0].status, 'COMPLETED');
  assert.equal(stateOf('committedMatchFinish').currentMatch.finishedAt, undefined);
});

test('Classic winning Undo fixture proves the prior frame and contrasts an ambiguous insertion suffix', async () => {
  const winning = stateOf('classicWinningUndo');
  const [frame] = winning.aroundTheClockUndoStack;
  assert.equal(frame.winnerPlayerId, undefined);
  assert.equal(winning.aroundTheClockStatesByPlayer.a.maxTarget, 1);
  assert.equal(frame.statesByPlayer.a.dartsThrown, 0);
  assert.equal(winning.aroundTheClockStatesByPlayer.a.dartsThrown, 1);
  assert.equal(winning.aroundTheClockSessions.length - frame.sessionsLength, 1);
  assert.equal(winning.aroundTheClockSessions[frame.sessionsLength].winnerPlayerId, winning.aroundTheClockWinnerPlayerId);
  const ambiguous = stateOf('classicAmbiguousUndo');
  assert.equal(ambiguous.aroundTheClockSessions.length - frame.sessionsLength, 2);
  assert.deepEqual(ambiguous.aroundTheClockSessions[0].results, ambiguous.aroundTheClockSessions[1].results);
  await hydrateCopy('classicWinningUndo');
  store.getState().undoAroundTheClockDart();
  assert.equal(store.getState().aroundTheClockSessions.length, 0);
  assert.equal(stateOf('classicWinningUndo').aroundTheClockSessions.length, 1);
});

test('Practice fixture parity preserves payload, versions, partial replay and Undo gaps', () => {
  const v1 = stateOf('practiceV1').practice;
  const v2 = stateOf('practiceV2').practice;
  assert.equal(readPractice(v1).writable, true);
  assert.equal(readPractice(v2).writable, true);
  assert.deepEqual(v1.current.attempts.map(row => row.ordinal), [1, 3]);
  assert.equal(v1.current.nextOrdinal, 5);
  assert.equal(v1.current.attempts[1].input.landing.kind, 'miss');
  assert.deepEqual(v2.current.attempts.map(row => row.input.kind), ['reported-outcome', 'dart', 'reported-outcome']);
  assert.equal(v2.current.status, 'paused');
  assert.equal(v2.current.nextOrdinal, 7);
  const review = stateOf('practiceReview').practice;
  assert.equal(readPractice(review).writable, true);
  assert.equal(review.current, undefined);
  assert.equal(review.history[0].id, review.reviewSessionId);
  assert.equal(replayClock(review.history[0]).progress.winnerPlayerId, 'a');

  for (const name of ['practiceInvalidV1', 'practiceFuture', 'practiceFutureRules', 'practiceReviewConflict', 'practicePartial']) {
    assert.equal(readPractice(stateOf(name).practice).writable, false, name);
  }
  const partial = stateOf('practicePartial').practice.history[0];
  const replay = replayClock(partial);
  assert.equal(replay.complete, false);
  assert.deepEqual(replay.classified.map(row => row.ordinal), [1]);
  assert.equal(partial.attempts.length, 3);
});
