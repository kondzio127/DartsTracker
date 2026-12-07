
const test = require('node:test');
const assert = require('node:assert/strict');
const { statSync } = require('node:fs');
const { fixture } = require('./helpers/sqlite.cjs');
const { createDatabaseOwner } = require('../build/engine-tests/src/database/databaseOwner.js');
const { createPlayerRepository } = require('../build/engine-tests/src/database/repositories/playerRepository.js');
const { createX01Repository } = require('../build/engine-tests/src/database/repositories/x01Repository.js');
const { aggregatePlayerStats, getMatchWinnerId, getPlayerMatchStats } = require('../build/engine-tests/src/utils/stats.js');

// Match sizes, start scores and completion policy mirror the browser audit.
// The repository receives validated dart observations, so UI selector modes are covered separately.
const scenarios = [
  [301, 1, 1, false, 40], [301, 1, 1, true, 40], [301, 2, 3, false, 50], [501, 2, 3, true, 50],
  [501, 4, 5, false, 40], [301, 4, 5, true, 50], [501, 1, 1, false, 50], [501, 1, 1, true, 40],
  [301, 2, 1, false, 50], [501, 2, 1, true, 40], [301, 4, 3, false, 50], [501, 4, 3, true, 40],
];
const participants = ['a', 'b', 'c', 'd'];
const triples = [[20, 3], [20, 3], [20, 3]];
const leads = {
  '301-40': [[20, 3], [20, 1], [1, 1]], '301-50': [[20, 3], [10, 1], [1, 1]],
  '501-40': [[20, 3], [13, 3], [2, 1]], '501-50': [[20, 3], [10, 3], [1, 1]],
};
const sum = numbers => numbers.reduce((total, value) => total + value, 0);
const avg = (points, darts) => darts ? points * 3 / darts : null;
const score = ([segment, multiplier]) => segment * multiplier;
function observation([segment, multiplier], source) {
  const landing = segment === 0 ? { kind: 'miss' } : segment === 25 ? { kind: 'bull', multiplier }
    : { kind: 'number', segment, multiplier };
  return { kind: 'dart', source, landing };
}
function evaluate(before, darts) {
  const attempted = sum(darts.map(score));
  const remaining = before - attempted;
  const isBust = remaining < 0 || remaining === 1 || (remaining === 0 && darts.at(-1)[1] !== 2);
  return { total: isBust ? 0 : attempted, after: isBust ? before : remaining, bust: isBust, checkout: !isBust && remaining === 0 };
}

const dartScores = [0, 25, 50, ...Array.from({ length: 20 }, (_, index) => index + 1).flatMap(n => [n, n * 2, n * 3])];
const finishingTotals = new Set();
for (const a of dartScores) for (const b of dartScores) {
  for (const finish of [...Array.from({ length: 20 }, (_, index) => 2 * (index + 1)), 50]) finishingTotals.add(a + b + finish);
}
function conversion(visits, low, high) {
  const candidates = visits.filter(visit => visit.before >= low && visit.before <= high && finishingTotals.has(visit.before));
  const successes = candidates.filter(visit => visit.checkout).length;
  return { successes, opportunities: candidates.length, pct: candidates.length ? successes * 100 / candidates.length : null };
}

function verifyStats(match, expectedLegs, playerIds) {
  for (const id of playerIds) {
    const expected = expectedLegs.flatMap(leg => leg.visits.filter(visit => visit.player === id));
    const stats = getPlayerMatchStats(match, id);
    const darts = sum(expected.map(visit => visit.darts.length));
    assert.equal(stats.average.value, avg(sum(expected.map(visit => visit.total)), darts));
    assert.equal(stats.recordedDarts.count, darts || null);
    assert.equal(stats.outcomes.busts, expected.filter(visit => visit.bust).length);
    assert.equal(stats.outcomes.checkouts, expected.filter(visit => visit.checkout).length);
    assert.deepEqual(stats.checkouts.overall, conversion(expected, 2, 170));
    assert.deepEqual(stats.checkouts.from40to80, conversion(expected, 40, 80));
    assert.deepEqual(stats.checkouts.from81to120, conversion(expected, 81, 120));
    assert.deepEqual(stats.checkouts.from121to170, conversion(expected, 121, 170));
    assert.equal(stats.scoringVisits.count180s, expected.filter(visit => visit.total === 180).length);
  }
}

function verifyAggregate(matches, ledger, players) {
  for (const player of players) {
    const legs = ledger.flatMap(entry => entry.legs.map(leg => ({ ...leg, match: entry.match }))).map(leg => ({
      ...leg, visits: leg.visits.filter(visit => visit.player === player.id),
    })).filter(leg => leg.visits.length > 0);
    const visits = legs.flatMap(leg => leg.visits);
    const firstNine = legs.flatMap(leg => leg.visits.flatMap(visit =>
      visit.darts.map(dart => visit.bust ? 0 : score(dart))).slice(0, 9));
    const found = aggregatePlayerStats(matches, players, player.id);
    assert.equal(found.matchesPlayed, ledger.filter(entry => entry.playerIds.includes(player.id)).length);
    assert.equal(found.legsWon, legs.filter(leg => leg.winner === player.id).length);
    assert.equal(found.legWinByStarting.legsStarted, legs.filter(leg => leg.starter === player.id).length);
    assert.equal(found.first9.value, avg(sum(firstNine), firstNine.length));
    assert.equal(found.average.value, avg(sum(visits.map(visit => visit.total)), sum(visits.map(visit => visit.darts.length))));
    const doubles = visits.flatMap(visit => visit.darts).filter(([, ring]) => ring === 2);
    assert.equal(found.doubles.innerBull, doubles.filter(([segment]) => segment === 25).length);
    const bySegment = Array.from({ length: 20 }, (_, index) => index + 1).map(segment =>
      ({ segment, count: doubles.filter(([landed]) => landed === segment).length }))
      .filter(item => item.count).sort((a, b) => b.count - a.count || a.segment - b.segment);
    assert.deepEqual(found.doubles.bySegment, bySegment);
    const best = legs.filter(leg => leg.winner === player.id).map(leg => {
      const dartsThrown = sum(leg.visits.map(visit => visit.darts.length));
      return { legId: leg.id, matchId: leg.match.id, startScore: leg.match.startScore, dartsThrown,
        avg3Dart: avg(sum(leg.visits.map(visit => visit.total)), dartsThrown) };
    });
    const byId = (a, b) => a === b ? 0 : a < b ? -1 : 1;
    best.sort((a, b) => a.dartsThrown - b.dartsThrown || b.avg3Dart - a.avg3Dart
      || byId(a.matchId, b.matchId) || byId(a.legId, b.legId));
    assert.deepEqual(found.bestLeg, best[0]);
  }
}

test('isolated 12-match X01 repository audit reconciles durable SQL, projections and statistics', async t => {
  const file = fixture(t);
  const owner = createDatabaseOwner(async () => file.open());
  const playerRepo = createPlayerRepository(owner);
  const players = participants.map(id => ({ id, name: 'Player ' + id, createdAt: '2025-01-01' }));
  for (const [revision, player] of players.entries()) {
    assert.equal((await playerRepo.execute({ kind: 'create', commandId: 'audit-player-' + player.id, expectedRevision: revision, player })).status, 'committed');
  }
  const counts = { reads: 0, writes: 0, batches: 0 };
  const repository = createX01Repository({
    ...owner,
    transaction(requests) {
      counts.batches++;
      for (const request of requests) counts[request.kind === 'run' ? 'writes' : 'reads']++;
      return owner.transaction(requests);
    },
  });
  const independent = file.open();
  const samples = {};
  const ledger = [];
  let sequence = 0;
  let view = await repository.snapshot();
  let now;

  async function apply(kind, props, expected) {
    const commandId = 'audit-command-' + ++sequence;
    const command = { kind, commandId, expectedRevision: view.revision,
      ...(view.active && kind !== 'start-match' ? { context: view.active.context } : {}), ...props };
    if (kind === 'record-dart' || kind === 'end-visit' || kind === 'confirm-visit') {
      command.metadata = { visitId: 'visit-' + sequence, nextLegId: 'leg-' + sequence, now };
    }
    const before = { ...counts };
    const result = await repository.execute(command);
    assert.equal(result.status, 'committed', JSON.stringify(result));
    view = result.snapshot;
    const sample = Object.fromEntries(Object.keys(counts).map(key => [key, counts[key] - before[key]]));
    if (expected) samples[expected] = sample;
    return command.metadata;
  }

  for (const [index, [startScore, size, bestOfLegs, manual, target]] of scenarios.entries()) {
    const playerIds = participants.slice(0, size);
    const matchId = 'audit-match-' + (index + 1);
    now = new Date(Date.UTC(2025, 0, 1, 0, index)).toISOString();
    const config = { playerIds, startScore, bestOfLegs, visitCompletionPolicy: manual ? 'manual' : 'automatic' };
    await apply('start-match', { matchId, legId: 'first', now, config });
    if (index === 0 || index === 5) {
      const original = view.active.leg;
      await apply('record-dart', { input: observation([0, 1], 'keypad') });
      await apply('undo-dart', {});
      assert.deepEqual(view.active.leg, original);
      assert.equal((await independent.getFirstAsync('SELECT count(*) AS count FROM x01_visits WHERE match_id=?', [matchId])).count, 0);
    }
    const legs = [];
    const wins = Object.fromEntries(playerIds.map(id => [id, 0]));
    while (view.active) {
      const legId = view.active.context.legId;
      const start = legs.length % size;
      const order = [...playerIds.slice(start), ...playerIds.slice(0, start)];
      const chosenWinner = playerIds[size > 1 && legs.length % 2 ? 1 : 0];
      const remaining = Object.fromEntries(playerIds.map(id => [id, startScore]));
      const route = startScore === 501 ? [triples, triples, leads[startScore + '-' + target]] : [triples, leads[startScore + '-' + target]];
      let rotation = 0;
      let simulatedBust = false;
      const visits = [];
      let winner;
      while (!winner) {
        const player = order[rotation % order.length];
        let darts;
        if (player !== chosenWinner) darts = rotation % 2 ? [[5, 1]] : [[0, 1], [2, 1]];
        else if (route.length) darts = route.shift();
        else {
          assert.equal(remaining[player], target);
          const segment = target === 50 ? 25 : 20;
          darts = index % 2 === 0 && !simulatedBust ? [[segment, 1], [segment, 1]] : [[segment, 2]];
          simulatedBust = true;
        }
        const before = remaining[player];
        const outcome = evaluate(before, darts);
        const endAutomatically = darts.length === 3 || outcome.bust || outcome.checkout;
        const endsMatch = outcome.checkout && wins[player] + 1 > Math.floor(bestOfLegs / 2);
        const committedKind = outcome.checkout ? endsMatch ? 'winning match' : 'winning leg' : 'ordinary visit';
        const sources = [];
        let metadata;
        for (const [position, dart] of darts.entries()) {
          assert.equal(view.active.leg.currentPlayerId, player);
          const source = index % 2 === 0 || position % 2 === 1 ? 'keypad' : 'dartboard';
          sources.push(source);
          const kind = position === darts.length - 1 && !manual && endAutomatically ? committedKind : 'one draft dart';
          metadata = await apply('record-dart', { input: observation(dart, source) }, kind);
        }
        if (manual || !endAutomatically) {
          const count = (await independent.getFirstAsync('SELECT count(*) AS n FROM x01_visits WHERE match_id=? AND leg_id=?', [matchId, legId])).n;
          assert.equal(count, visits.length);
          metadata = await apply(manual ? 'confirm-visit' : 'end-visit', {}, committedKind);
        }
        visits.push({ id: metadata.visitId, player, before, ...outcome, darts, sources, timestamp: metadata.now });
        remaining[player] = outcome.after;
        rotation++;
        if (outcome.checkout) winner = player;
      }
      wins[winner]++;
      legs.push({ id: legId, winner, starter: order[0], visits });
    }
    const match = await repository.findMatch(matchId);
    assert.equal(match.status, 'COMPLETED');
    assert.equal(match.finishedAt, now);
    assert.deepEqual(match.playerIds, playerIds);
    assert.deepEqual(match.legWinsByPlayer, wins);
    assert.equal(getMatchWinnerId(match), legs.at(-1).winner);
    assert.deepEqual((await independent.getAllAsync('SELECT player_id FROM x01_match_players WHERE match_id=? ORDER BY position', [matchId]))
      .map(row => row.player_id), playerIds);
    const rawLegs = await independent.getAllAsync('SELECT * FROM x01_legs WHERE match_id=? ORDER BY sequence', [matchId]);
    assert.equal(rawLegs.length, legs.length);
    for (const [index, leg] of legs.entries()) {
      const stored = rawLegs[index];
      const projected = match.legs[index];
      assert.deepEqual([stored.id, stored.sequence, stored.starting_player_id, stored.winner_player_id],
        [leg.id, index + 1, leg.starter, leg.winner]);
      assert.deepEqual([projected.id, projected.sequence, projected.startingPlayerId, projected.winnerPlayerId],
        [leg.id, index + 1, leg.starter, leg.winner]);
      const visits = await independent.getAllAsync('SELECT * FROM x01_visits WHERE match_id=? AND leg_id=? ORDER BY sequence', [matchId, leg.id]);
      assert.equal(visits.length, leg.visits.length);
      for (const [number, expected] of leg.visits.entries()) {
        const raw = visits[number];
        const visit = projected.visits[number];
        assert.deepEqual([raw.id, raw.sequence, raw.player_id, raw.credited_total, raw.remaining_before, raw.remaining_after,
          raw.is_bust, raw.is_checkout, raw.darts_used, raw.created_at],
        [expected.id, number + 1, expected.player, expected.total, expected.before, expected.after, +expected.bust,
          +expected.checkout, expected.darts.length, expected.timestamp]);
        assert.deepEqual({ ...visit }, { id: expected.id, legId: leg.id, playerId: expected.player, totalScore: expected.total,
          remainingBefore: expected.before, remainingAfter: expected.after, isBust: expected.bust, isCheckout: expected.checkout,
          scores: expected.darts.map(score), segments: expected.darts.map(dart => dart[0]),
          multipliers: expected.darts.map(dart => dart[1]), createdAt: expected.timestamp });
        const slots = await independent.getAllAsync(
          'SELECT * FROM x01_visit_darts WHERE match_id=? AND leg_id=? AND visit_id=? ORDER BY position', [matchId, leg.id, expected.id]);
        assert.deepEqual(slots.map(row => [row.position, row.score, row.segment, row.multiplier, row.source]),
          expected.darts.map((dart, position) => [position + 1, score(dart), ...dart, expected.sources[position]]));
      }
    }
    verifyStats(match, legs, playerIds);
    ledger.push({ match, legs, playerIds });
  }
  verifyAggregate(ledger.map(entry => entry.match), ledger, players);
  const noWorkspace = await independent.getFirstAsync('SELECT count(*) AS count FROM x01_workspace');
  assert.equal(noWorkspace.count, 0);

  // Long active leg alongside the twelve completed matches. Read and write counts
  // come from the injected statement seam. The DB itself supplies sizes and plans.
  now = '2025-02-01T03:00:00.000Z';
  await apply('start-match', { matchId: 'long', legId: 'open', now, config: { playerIds: participants, startScore: 501 } });
  let firstLongDraft;
  for (let visit = 0; visit < 150; visit++) {
    await apply('record-dart', { input: observation([0, 1], 'keypad') }, 'one draft dart');
    firstLongDraft ??= samples['one draft dart'];
    await apply('end-visit', {}, 'early visit');
  }
  assert.deepEqual(samples['one draft dart'], firstLongDraft);
  assert.equal((await repository.restoreActive()).active.leg.visits.length, 150);
  const recentVisits = await independent.getAllAsync(
    "EXPLAIN QUERY PLAN SELECT sequence FROM x01_visits WHERE match_id='long' AND leg_id='open' ORDER BY sequence DESC LIMIT 1");
  const recentMatches = await independent.getAllAsync("EXPLAIN QUERY PLAN SELECT * FROM x01_matches ORDER BY created_at DESC, id");
  assert.ok(recentVisits.some(row => /SEARCH .*INDEX.*match_id=\? AND leg_id=\?/.test(row.detail)));
  assert.ok(recentMatches.some(row => /USING INDEX x01_matches_created_id/.test(row.detail)));
  assert.ok(recentVisits.concat(recentMatches).every(row => !row.detail.includes('TEMP B-TREE')));
  const totalVisits = (await independent.getFirstAsync('SELECT count(*) AS count FROM x01_visits')).count;
  const totalDarts = (await independent.getFirstAsync('SELECT count(*) AS count FROM x01_visit_darts')).count;
  const receiptCount = (await independent.getFirstAsync('SELECT count(*) AS count FROM command_receipts')).count;
  const installed = await independent.getFirstAsync('PRAGMA wal_checkpoint(TRUNCATE)');
  assert.equal(installed.busy, 0);
  t.diagnostic(JSON.stringify({ completedMatches: ledger.length, completedLegs: ledger.flatMap(entry => entry.legs).length,
    totalVisits, totalDarts, receiptCount, checkpointedBytes: statSync(file.path).size, samples,
    recentVisits: recentVisits.map(row => row.detail), recentMatches: recentMatches.map(row => row.detail) }));
});
