const values = require('./values.cjs');

const unpack = name => JSON.parse(values[name]).state;
const classic = unpack('classicWinningUndo');
const x01 = unpack('manualCheckout');
const practice = unpack('practiceReview');
const visitor = {
  id: 'archived-visit', legId: 'archived-leg', playerId: 'a', createdAt: '2024-02-01T12:04:00.000Z',
  scores: [40], segments: [20], multipliers: [2], totalScore: 40, remainingBefore: 40,
  remainingAfter: 0, isBust: false, isCheckout: true,
};
const game = {
  id: 'archived-match', mode: 'X01', startScore: 40, bestOfLegs: 1, status: 'COMPLETED',
  createdAt: '2024-02-01T12:00:00.000Z', finishedAt: visitor.createdAt, playerIds: ['a', 'b'],
  legs: [{ id: visitor.legId, matchId: 'archived-match', startingPlayerId: 'a', winnerPlayerId: 'a', sequence: 1, visits: [visitor] }],
  legWinsByPlayer: { a: 1, b: 0 },
};
const aggregate = { id: 'legacy-aggregate', createdAt: visitor.createdAt, finishedAt: visitor.createdAt,
  playerId: 'a', maxTarget: 25, dartsThrown: 0, bestStreak: 0 };
const partial = unpack('practicePartial').practice.history[0];
const winningState = classic.aroundTheClockStatesByPlayer;
const startFrame = classic.aroundTheClockUndoStack[0];
const mixedState = {
  ...x01, ...classic, ...practice,
  matches: [...x01.matches, game],
  aroundTheClockDartInTurn: 2,
  aroundTheClockStatesByPlayer: { ...winningState, a: { ...winningState.a, dartsThrown: 3 } },
  aroundTheClockSessions: [aggregate, ...classic.aroundTheClockSessions.map(result => ({ ...result,
    results: result.results.map(player => player.playerId === 'a' ? { ...player, dartsThrown: 3 } : player) }))],
  aroundTheClockUndoStack: [0, 1, 2].map(dart => ({ ...startFrame, sessionsLength: 1, dartInTurn: dart,
    statesByPlayer: { ...startFrame.statesByPlayer, a: { ...startFrame.statesByPlayer.a, dartsThrown: dart } } })),
  practice: { ...practice.practice, history: [partial, ...practice.practice.history] },
};
const mixed = JSON.stringify({ version: 4, state: mixedState });
const classicSuffix = JSON.stringify({ version: 4, state: { ...mixedState,
  aroundTheClockUndoStack: mixedState.aroundTheClockUndoStack.map((frame, index) => index ? frame : { ...frame, sessionsLength: 0 }),
} });
const classic25 = JSON.stringify({ version: 4, state: { ...classic, aroundTheClockSessions: [],
  aroundTheClockWinnerPlayerId: undefined, aroundTheClockUndoStack: [],
  aroundTheClockStatesByPlayer: Object.fromEntries(classic.aroundTheClockPlayerIds.map(id => [id, {
    maxTarget: 25, currentTarget: 1, isFinished: false, dartsThrown: 0, currentStreak: 0, bestStreak: 0,
    hitsByNumber: Object.fromEntries(Array.from({ length: 25 }, (_, index) => [index + 1, 0])),
  }])),
} });

const more = { mixed, classicSuffix, classic25, oversized: ' '.repeat(4_194_305), bom: '\uFEFF{"version":4,"state":{}}',
  malformedPrecision: '{"version":4,"state":{"players":[{"id":"p","name":"Synthetic","createdAt":"2024-01-01T00:00:00.000Z"}],"practice":{"version":1e-400,"history":[]}}}' };

// SQL expectations are declared independently of importer result objects.
// Columns below: players, X01 matches, Classic sessions, Standard sessions; then workspaces in X01/Classic/Standard order.
const expected = {
  missing:              ['staged', 0, 0, 0, 0, '000'],
  empty:                ['uninspectable', 0, 0, 0, 0, '000'],
  whitespace:           ['uninspectable', 0, 0, 0, 0, '000'],
  jsonNull:             ['blocked', 0, 0, 0, 0, '000'],
  emptyObject:          ['blocked', 0, 0, 0, 0, '000'],
  nullState:            ['blocked', 0, 0, 0, 0, '000'],
  malformed:            ['uninspectable', 0, 0, 0, 0, '000'],
  v1:                   ['compatibility', 2, 1, 0, 0, '000'],
  v1PaddedVisitTotals:  ['compatibility', 2, 0, 0, 0, '000'],
  v2:                   ['staged', 2, 1, 0, 0, '110'],
  v3:                   ['staged', 2, 1, 0, 0, '000'],
  v4:                   ['staged', 2, 1, 0, 0, '110'],
  versionless:          ['staged', 0, 0, 0, 0, '000'],
  earlyZero:            ['staged', 0, 0, 0, 0, '000'],
  flatState:            ['blocked', 0, 0, 0, 0, '000'],
  futureEnvelope:       ['blocked', 0, 0, 0, 0, '000'],
  numericLexemes:       ['blocked', 0, 0, 0, 0, '000'],
  duplicateMembers:     ['blocked', 0, 0, 0, 0, '000'],
  duplicateIds:         ['compatibility', 0, 0, 0, 0, '000'],
  brokenReferences:     ['compatibility', 2, 0, 0, 0, '000'],
  conflictingCopies:    ['blocked', 2, 0, 0, 0, '000'],
  manualCheckout:       ['staged', 2, 1, 0, 0, '100'],
  manualBust:           ['staged', 2, 1, 0, 0, '100'],
  committedCheckout:    ['staged', 2, 1, 0, 0, '100'],
  committedMatchFinish: ['blocked', 2, 0, 0, 0, '000'],
  partialX01:           ['compatibility', 1, 0, 0, 0, '000'],
  classicWinningUndo:  ['staged', 2, 0, 1, 0, '010'],
  classicAmbiguousUndo: ['blocked', 2, 0, 2, 0, '000'],
  classicMissingAggregates: ['compatibility', 2, 0, 0, 0, '000'],
  practiceV1:           ['staged', 2, 0, 0, 1, '001'],
  practiceV2:           ['staged', 2, 0, 0, 1, '001'],
  practiceReview:       ['staged', 2, 0, 0, 1, '001'],
  practiceReviewConflict: ['blocked', 2, 0, 0, 1, '000'],
  practiceInvalidV1:    ['blocked', 2, 0, 0, 0, '000'],
  practiceFuture:       ['blocked', 2, 0, 0, 0, '000'],
  practiceFutureRules:  ['blocked', 2, 0, 0, 0, '000'],
  practicePartial:      ['compatibility', 2, 0, 0, 0, '000'],
  unicodeAndUnknown:    ['blocked', 0, 0, 0, 0, '000'],
  mixed:                ['compatibility', 2, 2, 1, 1, '111'],
  classicSuffix:        ['blocked', 2, 2, 1, 1, '111'],
  classic25:            ['staged', 2, 0, 0, 0, '010'],
  oversized:            ['uninspectable', 0, 0, 0, 0, '000'],
  bom:                  ['uninspectable', 0, 0, 0, 0, '000'],
  malformedPrecision:   ['blocked', 1, 0, 0, 0, '000'],
};

module.exports = { inputs: { ...values, ...more }, expected };
