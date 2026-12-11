const assert = require('node:assert/strict');
const { fixture } = require('./sqlite.cjs');
const { journalFixture } = require('./persistence.cjs');
const base = '../../build/engine-tests/src/database/';
const { migrations } = require(base + 'migrations.js');
const { createDatabaseOwner } = require(base + 'databaseOwner.js');
const { createRepositoryPorts } = require(base + 'repositoryPersistence.js');
const { createApplicationReads } = require(base + 'applicationReads.js');

const manifest = {
  archiveId: 'a'.repeat(32), authorityEpoch: 'b'.repeat(32),
  reconciliationId: 'c'.repeat(32), manifestDigest: '00'.repeat(32),
};
const now = '2025-01-02T03:04:05.000Z';
const player = "INSERT INTO players(id,name,created_at) VALUES ('p','Synthetic',?)";
const state = (dartsThrown, isFinished = false) => JSON.stringify({
  maxTarget: 1, currentTarget: 1, dartsThrown, currentStreak: isFinished ? 1 : 0,
  bestStreak: isFinished ? 1 : 0, hitsByNumber: { 1: isFinished ? 1 : 0 }, isFinished,
});

async function openHistorical(t, version = 5) {
  const file = fixture(t);
  const owner = createDatabaseOwner(async () => file.open(), migrations.slice(0, version));
  await owner.initialize();
  const db = file.open().native;
  db.exec('PRAGMA foreign_keys=ON');
  return { file, owner, db };
}

async function importFixture(t, { frames = 0, baseline = Math.max(1, frames), seed, activate = true } = {}) {
  const f = await openHistorical(t);
  const { db, owner } = f;
  const { archiveId, authorityEpoch, reconciliationId } = manifest;
  const digest = Buffer.alloc(32);
  db.exec('BEGIN');
  db.prepare("INSERT INTO historical_archive VALUES (?,'darts-tracker-store-v1',?,1,?,?,?)")
    .run(archiveId, 'd'.repeat(32), seed ? 1 : 0, seed ? 512 : 0, digest);
  if (seed) db.prepare('INSERT INTO historical_archive_chunk VALUES (?,0,?)').run(archiveId, Buffer.alloc(1024, 0x20));
  db.prepare(player).run(now);
  db.prepare('UPDATE game_revision SET revision=? WHERE revision=0').run(baseline);
  seed?.(db, baseline, archiveId);
  db.prepare('INSERT INTO historical_import_manifest VALUES (?,?,1,1,1,5,?,?,?,?)')
    .run(archiveId, authorityEpoch, baseline, reconciliationId, digest, digest);
  db.prepare("INSERT INTO historical_authority VALUES (1,'prepared',?)").run(archiveId);
  // Test-only lease seam. A guard write with the wrong token changes zero rows.
  db.exec("CREATE TABLE synthetic_lease(token TEXT NOT NULL); INSERT INTO synthetic_lease VALUES ('test-owner'); COMMIT;");
  if (activate) db.exec("UPDATE historical_authority SET phase='active'");
  let leaseLive = true;
  const context = { kind: 'imported', manifest, lease: {
    isCurrent: () => leaseLive,
    writeGuard: () => ({ kind: 'run', expectedChanges: 1, sql: 'UPDATE synthetic_lease SET token=token WHERE token=?', params: ['test-owner'] }),
  } };
  const ports = createRepositoryPorts(owner, context);
  const reads = createApplicationReads(owner);
  return { ...f, context, ports, reads, manifest, loseLease() { leaseLive = false; },
    async reopen() {
      await f.file.connections[0].closeAsync();
      const owner = createDatabaseOwner(async () => f.file.open());
      return { owner, ports: createRepositoryPorts(owner, context), reads: createApplicationReads(owner) };
    },
  };
}

function activeClassic(db, baseline, frames, { finish = false, position = 80000 } = {}) {
  const cursor = (frames - Number(finish)) % 3;
  if (finish) db.prepare('INSERT INTO classic_sessions VALUES (?,?,?,?,?,?,?)').run('c-win', 'classic', 1, now, now, 'p', position);
  db.prepare('INSERT INTO classic_workspace VALUES (1,?,?,?,?,?,?,?)')
    .run('classic', 1, now, 0, cursor, baseline, finish ? 'c-win' : null);
  db.prepare("INSERT INTO classic_workspace_players VALUES ('classic','p',0,?)").run(state(frames, finish));
  const frame = db.prepare("INSERT INTO classic_undo VALUES ('classic',?,'p',?,0,?)");
  for (let index = 0; index < frames; index++) frame.run(baseline - frames + 1 + index, state(index), index % 3);
  if (finish) {
    db.prepare("INSERT INTO classic_results VALUES ('c-win','p',0,1,1,?,1,'{\"1\":1}')").run(frames);
    db.prepare("INSERT INTO classic_winning_undo VALUES ('classic',?,'c-win')").run(baseline);
    db.prepare("UPDATE game_history_order SET last_position=? WHERE domain='classic'").run(position);
  }
}

function activeX01(db, baseline) {
  db.prepare("INSERT INTO x01_matches(id,start_score,status,created_at,visit_completion_policy) VALUES ('x-open',40,'IN_PROGRESS',?,'manual')").run(now);
  db.exec("INSERT INTO x01_match_players VALUES ('x-open','p',0); INSERT INTO x01_legs VALUES ('x-open','leg',1,'p',NULL)");
  db.prepare("INSERT INTO x01_workspace VALUES (1,'x-open','leg','p',40,'IN_PROGRESS',?)").run(baseline);
  db.exec("INSERT INTO x01_workspace_scores VALUES (1,'x-open','p',40)");
}

function standardReview(db, baseline) {
  db.exec("UPDATE practice_format SET payload_version=2");
  db.prepare("INSERT INTO practice_sessions (id,mode,rules_revision,created_at,status,next_ordinal) VALUES ('review','around-the-clock',1,?,'active',21)").run(now);
  db.exec("INSERT INTO practice_participants VALUES ('review','p',0)");
  const hit = db.prepare("INSERT INTO practice_attempts VALUES ('review',?,'p',?,'reported-outcome','hit',NULL,NULL,NULL,NULL)");
  for (let index = 1; index <= 20; index++) hit.run(index, index);
  db.prepare("UPDATE practice_sessions SET status='completed',ended_at=?,winner_player_id='p',history_position=120000 WHERE id='review'").run(now);
  db.prepare("INSERT INTO practice_workspace VALUES (1,'review',?)").run(baseline);
  db.exec("UPDATE game_history_order SET last_position=120001 WHERE domain='standard'");
}

function command(domain, kind, expectedRevision, fields = {}, commandId = domain + '-' + kind + '-' + expectedRevision, epoch = manifest.authorityEpoch) {
  return { domain, command: { kind, commandId, expectedRevision, authorityEpoch: epoch, ...fields } };
}

async function applied(ports, input) {
  const result = await ports.execute(input);
  assert.equal(result.status, 'committed', JSON.stringify(result));
  return result;
}

module.exports = { manifest, now, player, state, openHistorical, importFixture, activeClassic, activeX01, standardReview,
  command, applied, journalFixture, createDatabaseOwner, createRepositoryPorts, migrations };
