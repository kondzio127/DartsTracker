// These are synthetic values exposed by getItem, including the null sentinel.
const savedAt = '2024-02-01T12:00:00.000Z';
const endedAt = '2024-02-01T12:05:00.000Z';
const alice = { id: 'a', name: 'Same Name', createdAt: savedAt };
const hidden = { id: 'b', name: 'Same Name', isHidden: true, nickname: '', flag: 'ZZ', createdAt: savedAt };
const players = [alice, hidden];
const envelope = (version, fields) => JSON.stringify({ state: { players, ...fields }, version });

const v1 = String.raw` {
  "state": {
    "players": [
      {"id":"a","name":"Same Name","createdAt":"2024-02-01T12:00:00.000Z"},
      {"id":"b","name":"Same Name","isHidden":true,"nickname":"","flag":"ZZ","createdAt":"2024-02-01T12:00:00.000Z"}
    ],
    "matches": [
      {"id":"z","mode":"X01","startScore":40,"bestOfLegs":1,"createdAt":"2024-02-01T12:00:00.000Z","finishedAt":"2024-02-01T12:05:00.000Z",
       "playerIds":["a","b"],"legs":[{"id":"l","matchId":"z","sequence":1,"startingPlayerId":"a","winnerPlayerId":"a",
       "visits":[{"id":"v","legId":"l","playerId":"a","scores":[40],"totalScore":40,"remainingAfter":0,"isBust":false,"isCheckout":true,"createdAt":"2024-02-01T12:05:00.000Z"}]}],"legWinsByPlayer":{"a":1,"b":0}},
      {"id":"a","mode":"X01","startScore":501,"bestOfLegs":3,"createdAt":"2024-02-01T12:00:00.000Z","playerIds":["a","b"],"legs":[],"legWinsByPlayer":{"a":0,"b":0}}
    ],
    "aroundTheClockSessions":[{"id":"aggregate","playerId":"a","createdAt":"2024-02-01T12:00:00.000Z","finishedAt":"2024-02-01T12:05:00.000Z","maxTarget":20,"dartsThrown":42,"bestStreak":12}]
  },
  "version": 1
} `;

const legacyTotals = [
  ['a', 40, 261], ['b', 0, 301], ['a', 180, 81], ['b', 0, 301],
  ['a', 80, 81, true], ['b', 0, 301], ['a', 81, 0, false, true],
].map(([playerId, totalScore, remainingAfter, isBust = false, isCheckout = false], index) => ({
  id: 'visit-' + index, legId: 'total-leg', playerId, scores: [totalScore, 0, 0],
  totalScore, remainingAfter, isBust, isCheckout, createdAt: endedAt,
}));

const currentMatch = {
  id: 'match', mode: 'X01', startScore: 40, bestOfLegs: 3, createdAt: savedAt,
  playerIds: ['a', 'b'], legs: [], legWinsByPlayer: { a: 0, b: 0 },
};
const draft = {
  startScore: 40, playerOrder: ['a', 'b'], scoresByPlayer: { a: 30, b: 40 }, currentPlayerId: 'a',
  visits: [], turnStartRemaining: 40, turnDarts: [{ score: 10, segment: 10, multiplier: 1 }],
  turnStatus: 'IN_PROGRESS',
};
const classicStart = {
  currentTarget: 1, maxTarget: 1, dartsThrown: 0, hitsByNumber: { 1: 0 },
  currentStreak: 0, bestStreak: 0, isFinished: false,
};
const classicCurrent = {
  aroundTheClockStatesByPlayer: { a: classicStart, b: classicStart },
  aroundTheClockPlayerIds: ['a', 'b'], aroundTheClockCurrentPlayerIndex: 0,
  aroundTheClockDartInTurn: 0, aroundTheClockStartedAt: savedAt,
};
const open = { ...currentMatch, status: 'IN_PROGRESS' };
const x01Workspace = (match, leg) => ({
  matches: [match], currentMatch: match, currentLegState: leg, currentLegId: 'leg',
  currentLegWins: { a: 0, b: 0 },
});

const manual = { ...open, visitCompletionPolicy: 'manual' };
const pendingCheckout = {
  ...draft, scoresByPlayer: { a: 0, b: 40 },
  turnDarts: [{ score: 40, segment: 20, multiplier: 2 }], turnStatus: 'CHECKOUT',
};
const pendingBust = {
  ...draft, scoresByPlayer: { a: 40, b: 40 },
  turnDarts: [{ score: 60, segment: 20, multiplier: 3 }], turnStatus: 'BUST',
};
const committed = {
  ...pendingCheckout, turnDarts: [], turnStatus: 'IN_PROGRESS', winnerPlayerId: 'a',
  visits: [{
    id: 'committed-visit', legId: 'leg', playerId: 'a', scores: [40], segments: [20], multipliers: [2],
    totalScore: 40, remainingBefore: 40, remainingAfter: 0, isBust: false, isCheckout: true, createdAt: endedAt,
  }],
};

const classicResult = {
  id: 'result', playerIds: ['a', 'b'], winnerPlayerId: 'a', createdAt: savedAt, finishedAt: endedAt, maxTarget: 1,
  results: [
    { playerId: 'a', completed: true, targetReached: 1, dartsThrown: 1, bestStreak: 1, hitsByNumber: { 1: 1 } },
    { playerId: 'b', completed: false, targetReached: 0, dartsThrown: 0, bestStreak: 0, hitsByNumber: { 1: 0 } },
  ],
};
const classicWon = {
  ...classicCurrent,
  aroundTheClockWinnerPlayerId: 'a',
  aroundTheClockStatesByPlayer: {
    a: { ...classicStart, dartsThrown: 1, hitsByNumber: { 1: 1 }, currentStreak: 1, bestStreak: 1, isFinished: true },
    b: classicStart,
  },
  aroundTheClockUndoStack: [{
    statesByPlayer: classicCurrent.aroundTheClockStatesByPlayer, currentPlayerIndex: 0, dartInTurn: 0, sessionsLength: 0,
  }],
};

const attempt = (ordinal, target, observation, playerId = 'a') => ({
  ordinal, playerId, input: { ...observation, intendedTarget: { kind: 'any-ring', segment: target } },
});
const detailed = landing => ({ kind: 'dart', source: 'dartboard', landing });
const reported = outcome => ({ kind: 'reported-outcome', outcome });
const practice = (id, status, attempts, nextOrdinal, terminal = {}) => ({
  id, mode: 'around-the-clock', rulesRevision: 1, playerIds: ['a'], createdAt: savedAt,
  status, attempts, nextOrdinal, ...terminal,
});
const active = practice('active', 'active', [
  attempt(1, 1, detailed({ kind: 'number', segment: 1, multiplier: 2 })),
  attempt(3, 2, detailed({ kind: 'miss' })),
], 5);
const mixed = practice('paused', 'paused', [
  attempt(1, 1, reported('hit')),
  attempt(3, 2, detailed({ kind: 'bull', multiplier: 1 })),
  attempt(5, 2, reported('target-missed')),
], 7);
const completed = practice('review', 'completed',
  Array.from({ length: 20 }, (_, index) => attempt(index + 1, index + 1, reported('hit'))),
  21, { endedAt, winnerPlayerId: 'a' });
const partial = practice('partial', 'abandoned', [
  attempt(1, 1, reported('hit')),
  attempt(3, 9, detailed({ kind: 'miss' })),
  attempt(4, 2, reported('target-missed')),
], 6, { endedAt });

module.exports = Object.freeze({
  missing: null,
  empty: '',
  whitespace: ' \t\r\n',
  jsonNull: 'null',
  emptyObject: '{}',
  nullState: '{"state":null,"version":4}',
  malformed: '{"state":{"players":[},"version":4}',
  v1,
  v1PaddedVisitTotals: envelope(1, { matches: [{
    id: 'total-match', mode: 'X01', startScore: 301, bestOfLegs: 1, createdAt: savedAt, finishedAt: endedAt,
    playerIds: ['a', 'b'], legs: [{
      id: 'total-leg', matchId: 'total-match', sequence: 1, startingPlayerId: 'a', winnerPlayerId: 'a', visits: legacyTotals,
    }], legWinsByPlayer: { a: 1, b: 0 },
  }], aroundTheClockSessions: [] }),
  v2: envelope(2, { ...x01Workspace(currentMatch, draft), ...classicCurrent, aroundTheClockSessions: [] }),
  v3: envelope(3, { matches: [{ ...open, status: 'ABANDONED', abandonedAt: endedAt }], aroundTheClockSessions: [] }),
  v4: envelope(4, { ...x01Workspace(open, draft), ...classicCurrent, aroundTheClockSessions: [], aroundTheClockUndoStack: [] }),
  versionless: '{"state":{"players":[],"matches":[],"aroundTheClockSessions":[]}}',
  earlyZero: '{"version":0,"state":{"players":[],"matches":[]}}',
  flatState: '{"players":[],"matches":[]}',
  futureEnvelope: '{"state":{"players":[],"futureState":{"mode":"unknown"}},"version":99}',
  numericLexemes: '{"state":{"players":[],"unknown":{"rounded":9007199254740993,"underflow":1e-400,"offsetDate":"2024-02-01T12:00:00+00:00"}},"version":4.0000000000000001}',
  duplicateMembers: String.raw` { "version":4, "state":{"players":[{"id":"a","name":"First","\u006eame":"Second"}],"players":[]}, "version":3 } `,
  duplicateIds: envelope(4, { players: [alice, { ...hidden, id: 'a' }], matches: [open, { ...open, startScore: 501 }] }),
  brokenReferences: envelope(4, { matches: [{
    ...open, playerIds: ['a', 'missing'], legs: [{
      id: 'leg', matchId: 'another-match', sequence: 1, startingPlayerId: 'outside', winnerPlayerId: 'a',
      visits: [{ ...committed.visits[0], legId: 'another-leg', playerId: 'missing' }],
    }],
  }] }),
  conflictingCopies: envelope(4, { ...x01Workspace(open, draft), matches: [{ ...open, bestOfLegs: 5 }] }),
  manualCheckout: envelope(4, x01Workspace(manual, pendingCheckout)),
  manualBust: envelope(4, x01Workspace(manual, pendingBust)),
  committedCheckout: envelope(4, x01Workspace(open, committed)),
  committedMatchFinish: envelope(4, x01Workspace({ ...open, bestOfLegs: 1 }, committed)),
  partialX01: String.raw`{"version":4,"state":{"players":[{"id":"a","name":"Synthetic","createdAt":"2024-02-01T12:00:00.000Z"}],"matches":[{"id":"sparse","mode":"X01","startScore":501,"status":"ABANDONED","createdAt":"2024-02-01T12:00:00.000Z","playerIds":["a"],"legs":[{"id":"l","matchId":"sparse","sequence":1,"startingPlayerId":"a","visits":[
    {"id":"score-only","legId":"l","playerId":"a","scores":[20,0],"remainingBefore":501,"remainingAfter":481,"totalScore":20,"isBust":false,"isCheckout":false,"createdAt":"2024-02-01T12:00:00.000Z"},
    {"id":"sparse","legId":"l","playerId":"a","scores":[null,40],"segments":[null,20],"multipliers":[null,2],"totalScore":40,"isBust":false,"isCheckout":false},
    {"id":"conflict","legId":"l","playerId":"a","scores":[20],"segments":[20],"multipliers":[2],"totalScore":40,"remainingBefore":481,"remainingAfter":441,"isBust":false,"isCheckout":false},
    {"id":"no-summary","legId":"l","playerId":"a","scores":[0],"segments":[0],"multipliers":[1]},
    {"id":"summary-only","legId":"l","playerId":"a","scores":[],"totalScore":0,"remainingAfter":441,"isBust":null,"isCheckout":false}
  ]}]}]}}`,
  classicWinningUndo: envelope(4, { ...classicWon, aroundTheClockSessions: [classicResult] }),
  classicAmbiguousUndo: envelope(4, {
    ...classicWon, aroundTheClockSessions: [classicResult, { ...classicResult, id: 'indistinguishable-result' }],
  }),
  classicMissingAggregates: envelope(2, {
    aroundTheClockSessions: [{ id: 'missing-totals', playerId: 'a', createdAt: savedAt, finishedAt: endedAt }],
  }),
  practiceV1: envelope(4, { practice: { version: 1, history: [], current: active } }),
  practiceV2: envelope(4, { practice: { version: 2, history: [], current: mixed } }),
  practiceReview: envelope(4, { practice: { version: 2, history: [completed], reviewSessionId: completed.id } }),
  practiceReviewConflict: envelope(4, { practice: { version: 2, history: [completed], reviewSessionId: completed.id, current: mixed } }),
  practiceInvalidV1: envelope(4, { practice: { version: 1, history: [], current: mixed } }),
  practiceFuture: envelope(4, { practice: { version: 3, history: [], current: active } }),
  practiceFutureRules: envelope(4, { practice: { version: 2, history: [], current: { ...mixed, rulesRevision: 2 } } }),
  practicePartial: envelope(4, { practice: { version: 2, history: [partial] } }),
  unicodeAndUnknown: '{\r\n  "state": {"players":[{"id":"a","name":"Ż 雪 🎯","nickname":"\\uD800","flag":"","extra":{"__proto__":true}}],"future":[null,-0,1e400,"\\uDFFF","\\u0000","\\u0061","a\\/b","\\r\\n","' +
    '\uD800' + '", "' + '\uDFFF' + '"]},"futureEnvelope":{},"version":4}\n',
});
