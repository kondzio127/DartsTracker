
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { fixture } = require('./sqlite.cjs');
const { createDatabaseOwner } = require('../../build/engine-tests/src/database/databaseOwner.js');
const { createApplicationReads } = require('../../build/engine-tests/src/database/applicationReads.js');
const { createRepositoryPorts } = require('./isolatedRepositories.cjs');
const { createPersistenceCoordinator } = require('../../build/engine-tests/src/application/persistenceCoordinator.js');

const now = '2025-08-19T09:30:00.137+01:00';
const miss = { kind: 'dart', source: 'dartboard', landing: { kind: 'miss' } };
const dart = (segment, multiplier = 1) => segment === 0 ? miss
  : { kind: 'dart', source: 'keypad', landing: segment === 25 ? { kind: 'bull', multiplier } : { kind: 'number', segment, multiplier } };
const quick = hit => ({ kind: 'reported-outcome', outcome: hit ? 'hit' : 'target-missed' });
const deferred = () => {
  let resolve;
  const promise = new Promise(fn => { resolve = fn; });
  return { promise, resolve };
};

// Test-only sidecar. SQLite gives process-close/reopen semantics. This does not
// select a production journal location, ownership, retention or power-loss policy.
function journalFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'darts-command-test-'));
  const path = join(dir, 'pending.db');
  const opened = new Set();
  t.after(() => {
    for (const db of opened) db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function open() {
    const db = new DatabaseSync(path);
    opened.add(db);
    db.exec('CREATE TABLE IF NOT EXISTS slot (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT); INSERT OR IGNORE INTO slot VALUES (1,NULL);'
      + 'CREATE TABLE IF NOT EXISTS acknowledgements (id TEXT PRIMARY KEY, domain TEXT NOT NULL, revision INTEGER NOT NULL, epoch TEXT);');
    const put = db.prepare('UPDATE slot SET body=? WHERE id=1 AND body IS ?');
    const acknowledgement = id => db.prepare('SELECT domain,revision,epoch FROM acknowledgements WHERE id=?').get(id);
    return {
      async hasAcknowledgement(receipt) {
        const saved = acknowledgement(receipt.commandId);
        return Boolean(saved && saved.domain === receipt.domain && saved.revision === receipt.committedRevision
          && saved.epoch === (receipt.authorityEpoch ?? null));
      },
      async read() { return db.prepare('SELECT body FROM slot WHERE id=1').get().body; },
      async compareAndSet(expected, value) { return put.run(value, expected).changes === 1; },
      async acknowledge(expected, sealed, receipt) {
        db.exec('BEGIN IMMEDIATE');
        try {
          if (put.run(sealed, expected).changes !== 1) { db.exec('ROLLBACK'); return { updated: false, first: false }; }
          const old = acknowledgement(receipt.commandId);
          const epoch = receipt.authorityEpoch ?? null;
          if (old) assert.deepEqual([old.domain, old.revision, old.epoch], [receipt.domain, receipt.committedRevision, epoch]);
          else db.prepare('INSERT INTO acknowledgements VALUES (?,?,?,?)').run(receipt.commandId, receipt.domain, receipt.committedRevision, epoch);
          db.exec('COMMIT');
          return { updated: true, first: !old };
        } catch (error) { if (db.isTransaction) db.exec('ROLLBACK'); throw error; }
      },
      count() { return db.prepare('SELECT count(*) n FROM acknowledgements').get().n; },
      close() { db.close(); opened.delete(db); },
    };
  }
  return { open };
}

function persistenceFixture(t) {
  const file = fixture(t);
  const journals = journalFixture(t);
  let id = 0;
  const metadata = { id: () => 'fixture-' + ++id, now: () => now };
  let owned;
  const open = async () => owned = file.open();
  let owner = createDatabaseOwner(open);
  let journal = journals.open();
  const compose = (ports = createRepositoryPorts(owner), slot = journal) => createPersistenceCoordinator(ports, slot, metadata);
  return {
    file, journals, metadata, compose,
    get owner() { return owner; },
    get journal() { return journal; },
    reads() { return createApplicationReads(owner); },
    ports() { return createRepositoryPorts(owner); },
    async restart() {
      const used = owned;
      if (used && !used.closed) await used.closeAsync();
      journal.close();
      journal = journals.open();
      owner = createDatabaseOwner(open);
      return compose();
    },
  };
}

function submit(c, domain, revision, fields) {
  const input = c.prepare(domain, revision, typeof fields === 'function' ? fields : () => fields);
  return c.submit(input, c.captureInput(domain));
}

async function createPlayers(c, players, revision = 0) {
  for (const player of players) {
    const result = await submit(c, 'player', revision++, { kind: 'create', player: { id: player, name: player, createdAt: now } });
    assert.equal(result.status, 'committed', JSON.stringify(result));
  }
  return revision;
}
module.exports = { now, dart, miss, quick, deferred, journalFixture, persistenceFixture, submit, createPlayers };
