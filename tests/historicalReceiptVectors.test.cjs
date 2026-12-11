const assert = require('node:assert/strict');
const test = require('node:test');
const base = '../build/engine-tests/src/database/repositories/';
const { canonicalReceipt } = require(base + 'canonicalReceipt.js');
const { preparePlayerCommand } = require(base + 'playerRepository.js');
const { prepareX01Command } = require(base + 'x01Repository.js');
const { prepareClassicCommand } = require(base + 'classicRepository.js');
const { preparePractice } = require(base + 'standardPracticeCommands.js');

const now = '2025-01-02T03:04:05Z';
const epoch = '0123456789abcdef'.repeat(2);
const player = 'p';
const x = { matchId: 'm', legId: 'l', playerId: player, inputRevision: 3 };
const c = { workspaceId: 'w', inputRevision: 3, playerId: player, dartSlot: 1 };
const s = { sessionId: 's', inputRevision: 3 };
const meta = { visitId: 'v', nextLegId: 'n', now };
const turn = { ...s, playerId: player, dartSlot: 1, target: { kind: 'any-ring', segment: 3 } };
const dart = { kind: 'dart', source: 'keypad', landing: { kind: 'number', segment: 4, multiplier: 2 } };
const sQuick = { kind: 'reported-outcome', outcome: 'hit' };

const X = '{"matchId":"m","legId":"l","playerId":"p","inputRevision":3}';
const C = '{"workspaceId":"w","inputRevision":3,"playerId":"p","dartSlot":1}';
const S = '{"sessionId":"s","inputRevision":3}';
const M = '{"visitId":"v","nextLegId":"n","now":"2025-01-02T03:04:05Z"}';
const T = '{"sessionId":"s","inputRevision":3,"playerId":"p","dartSlot":1,"target":{"kind":"any-ring","segment":3}}';
const Q = '{"kind":"reported-outcome","outcome":"hit"}';
const D = '{"kind":"dart","source":"keypad","landing":{"kind":"number","segment":4,"multiplier":2},"intendedTarget":{"kind":"unknown"}}';

const vectors = [
  ['player', preparePlayerCommand, 'create', { player: { id: player, name: 'A', isHidden: true, createdAt: now } },
    '["p","A",null,null,1,"2025-01-02T03:04:05Z"]'],
  ['player', preparePlayerCommand, 'edit', { playerId: player, changes: { flag: 'GB', name: 'B', nickname: undefined } },
    '["p",[["name","B"],["nickname",null],["flag","GB"]]]'],
  ['player', preparePlayerCommand, 'set-hidden', { playerId: player, hidden: false }, '["p",false]'],
  ['x01', prepareX01Command, 'start-match', { matchId: 'm', legId: 'l', now, config: { startScore: 501, playerIds: [player] } },
    '["m","l","2025-01-02T03:04:05Z",["p"],501,1,"automatic"]'],
  ['x01', prepareX01Command, 'delete-match', { matchId: 'm' }, '["m"]'],
  ['x01', prepareX01Command, 'abandon-match', { context: x, now }, '[' + X + ',"2025-01-02T03:04:05Z"]'],
  ['x01', prepareX01Command, 'record-dart', { context: x, metadata: meta, input: dart }, '[' + X + ',' + M + ',' + D + ']'],
  ...['end-visit', 'confirm-visit'].map(kind => ['x01', prepareX01Command, kind, { context: x, metadata: meta }, '[' + X + ',' + M + ']']),
  ...['undo-dart', 'clear-visit', 'reopen-visit'].map(kind => ['x01', prepareX01Command, kind, { context: x }, '[' + X + ']']),
  ['classic', prepareClassicCommand, 'start', { workspaceId: 'w', playerIds: [player], now }, '["w",["p"],20,"2025-01-02T03:04:05Z"]'],
  ['classic', prepareClassicCommand, 'dart', { context: c, hit: true, historyId: 'h', now }, '[' + C + ',true,"h","2025-01-02T03:04:05Z"]'],
  ...['undo', 'reset'].map(kind => ['classic', prepareClassicCommand, kind, { context: c }, '[' + C + ']']),
  ['standard-practice', preparePractice, 'start', { sessionId: 's', playerIds: [player], now }, '["s",["p"],"2025-01-02T03:04:05Z",null]'],
  ['standard-practice', preparePractice, 'start', { sessionId: 'n', playerIds: [player], now, replace: s },
    '["n",["p"],"2025-01-02T03:04:05Z",' + S + ']'],
  ['standard-practice', preparePractice, 'record', { context: turn, input: sQuick, now }, '[' + T + ',' + Q + ',"2025-01-02T03:04:05Z"]'],
  ['standard-practice', preparePractice, 'record', { context: turn, input: dart, now },
    '[' + T + ',{"kind":"dart","source":"keypad","landing":{"kind":"number","segment":4,"multiplier":2}},"2025-01-02T03:04:05Z"]'],
  ['standard-practice', preparePractice, 'abandon', { context: s, now }, '[' + S + ',"2025-01-02T03:04:05Z"]'],
  ...['pause', 'resume', 'undo', 'undo-winning', 'done'].map(kind => ['standard-practice', preparePractice, kind, { context: s }, '[' + S + ']']),
];

test('receipt grammar has golden v1 and epoch-bound v2 bytes for every operation', () => {
  assert.equal(new Set(vectors.map(([repository, , kind]) => repository + '/' + kind)).size, 24);
  for (const [repository, prepare, kind, fields, mutation] of vectors) {
    for (const authorityEpoch of [undefined, epoch]) {
      const envelope = authorityEpoch ? '[2,"' + authorityEpoch + '",' : '[1,';
      const golden = envelope + '"' + repository + '","' + kind + '",3,' + mutation + ']';
      const prepared = prepare({ kind, commandId: 'golden', expectedRevision: 3, ...fields,
        ...(authorityEpoch === undefined ? {} : { authorityEpoch }) });
      assert.equal((prepared.identity ?? prepared).content, golden, repository + '/' + kind);
      assert.deepEqual(canonicalReceipt(golden, authorityEpoch), { expectedRevision: 3 });
    }
  }
});

test('canonical evidence rejects loose JSON and domain tuples the writer could not emit', () => {
  const v2 = (repository, kind, mutation) => JSON.stringify([2, epoch, repository, kind, 3, mutation]);
  for (const content of [
    v2('player', 'unknown', []), v2('__proto__', 'constructor', []), v2('player', 'edit', ['p', [['flag', null], ['name', 'late']]]),
    v2('classic', 'dart', [c, true, 'h', 'time']), v2('x01', 'record-dart', [x, meta, dart]),
    v2('standard-practice', 'record', [{ ...turn, target: { kind: 'any-ring', segment: 21 } }, sQuick, now]),
    ' ' + v2('player', 'set-hidden', ['p', false]), v2('player', 'set-hidden', ['p', false]).replace(',3,', ',3.0,'),
  ]) assert.throws(() => canonicalReceipt(content, epoch), /Invalid canonical/);
});
