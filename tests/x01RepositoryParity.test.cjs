
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/sqlite.cjs');
const storage = require('./storage.cjs');
const { useGameStore: store } = require('../build/engine-tests/src/store/gameStore.js');
storage.restore();
const { createDatabaseOwner } = require('../build/engine-tests/src/database/databaseOwner.js');
const { createPlayerRepository } = require('../build/engine-tests/src/database/repositories/playerRepository.js');
const { createX01Repository } = require('../build/engine-tests/src/database/repositories/x01Repository.js');

const date = '2025-03-01T12:00:00Z';
const number = (segment, multiplier = 1) => ({ kind: 'dart', source: 'keypad', landing: { kind: 'number', segment, multiplier } });
const bull = { kind: 'dart', source: 'dartboard', landing: { kind: 'bull', multiplier: 2 } };
const miss = { kind: 'dart', source: 'dartboard', landing: { kind: 'miss' } };

function visitsProjection(visits) {
  return visits.map(({ id, legId, createdAt, ...record }) => record);
}
function matchProjection(match) {
  if (!match) return null;
  return {
    mode: match.mode, status: match.status, startScore: match.startScore, bestOfLegs: match.bestOfLegs,
    policy: match.visitCompletionPolicy, participants: match.playerIds, wins: match.legWinsByPlayer,
    finished: !!match.finishedAt, abandoned: !!match.abandonedAt,
    legs: match.legs.map(({ sequence, startingPlayerId, winnerPlayerId, visits }) =>
      ({ sequence, startingPlayerId, winnerPlayerId, visits: visitsProjection(visits) })),
  };
}
function legProjection(leg) {
  if (!leg) return null;
  return { ...leg, winnerPlayerId: leg.winnerPlayerId, visits: visitsProjection(leg.visits) };
}

test('identical Automatic and Manual sequences agree with live AsyncStorage application operations', async t => {
  await store.persist.rehydrate();
  const file = fixture(t);
  const owner = createDatabaseOwner(async () => file.open());
  const players = createPlayerRepository(owner);
  const repo = createX01Repository(owner);
  for (const [revision, id] of ['a', 'b'].entries()) {
    const result = await players.execute({ kind: 'create', commandId: 'parity-player-' + id, expectedRevision: revision,
      player: { id, name: id, createdAt: date } });
    assert.equal(result.status, 'committed');
  }
  let sequence = 0;
  const aliases = new Map();
  const app = () => store.getState();
  const appContext = () => ({
    matchId: app().currentMatch.id, legId: app().currentLegId,
    playerId: app().currentLegState.currentPlayerId, legSnapshot: app().currentLegState,
  });
  const compare = async () => {
    const { active } = await repo.restoreActive();
    assert.deepEqual(matchProjection(active?.match), matchProjection(app().currentMatch));
    assert.deepEqual(legProjection(active?.leg), legProjection(app().currentLegState));
    assert.deepEqual(active?.legWinsByPlayer ?? {}, app().currentLegWins);
    const listed = await repo.listMatches();
    assert.equal(listed.length, app().matches.length);
    for (const stored of listed) {
      const live = app().matches.find(match => match.id === aliases.get(stored.id));
      assert.ok(live);
      assert.deepEqual(matchProjection(await repo.findMatch(stored.id)), matchProjection(live));
    }
  };
  async function submit(kind, fields = {}) {
    const state = await repo.snapshot();
    const id = ++sequence;
    const inputs = { kind, commandId: 'parity-' + id, expectedRevision: state.revision, ...fields };
    if (!['start-match', 'delete-match'].includes(kind)) inputs.context = state.active.context;
    if (['record-dart', 'end-visit', 'confirm-visit'].includes(kind)) {
      inputs.metadata = { visitId: 'v-' + id, nextLegId: 'l-' + id, now: date };
    }
    const result = await repo.execute(inputs);
    assert.equal(result.status, 'committed', JSON.stringify(result));
  }
  async function start(id, config) {
    app().startMatch(config);
    aliases.set(id, app().currentMatch.id);
    await submit('start-match', { config, matchId: id, legId: 'first', now: date });
    await compare();
  }
  async function operation(kind, input) {
    switch (kind) {
      case 'record-dart': app().recordDetailedDart(input, appContext()); break;
      case 'end-visit': app().endTurn(app().currentLegId, appContext()); break;
      case 'confirm-visit': assert.ok(await app().confirmX01Visit(appContext())); break;
      case 'undo-dart':
      case 'reopen-visit': app().undoDart(appContext()); break;
      case 'clear-visit': app().undoDart(appContext(), true); break;
      case 'abandon-match': app().abandonMatch(); break;
    }
    await submit(kind, input ? { input } : kind === 'abandon-match' ? { now: date } : {});
    await compare();
  }
  await start('automatic', { playerIds: ['a', 'b'], startScore: 40, bestOfLegs: 3 });
  await operation('record-dart', number(8));
  await operation('end-visit');
  await operation('reopen-visit');
  await operation('undo-dart');
  await operation('record-dart', miss);
  await operation('clear-visit');
  await operation('record-dart', number(20, 3));
  await operation('record-dart', number(20, 2));
  await operation('record-dart', number(20, 2));
  assert.equal(app().currentMatch, undefined);
  app().undoDart();
  await compare();

  await start('manual', { playerIds: ['a', 'b'], startScore: 50, visitCompletionPolicy: 'manual' });
  await operation('record-dart', bull);
  await operation('undo-dart');
  await operation('record-dart', number(20, 3));
  await operation('confirm-visit');
  await operation('record-dart', number(5));
  await operation('confirm-visit');
  await operation('record-dart', bull);
  await start('replacement', { playerIds: ['b'], startScore: 301 });
  await operation('record-dart', miss);
  await operation('abandon-match');
  app().deleteMatch(aliases.get('automatic'));
  await submit('delete-match', { matchId: 'automatic' });
  await compare();
});
