# SQLite foundation

AsyncStorage remains the sole production game-data authority. The isolated
[player repository](repositories/README.md) uses the existing database owner. Expo
SDK 58 supplies `expo-sqlite ~58.0.18`. The adapter explicitly rejects opening the
native database on web.

## Ownership and API

`database.ts` owns one lazy `darts-tracker.db` connection. Importing the module does
not open a file. `initializeDatabase()` shares initialization, configures and checks
foreign keys, WAL and a 3000 ms busy timeout, then migrates before allowing queries.
The connection uses `useNewConnection: true` so other Expo callers cannot
accidentally share its transaction. Do not open this filename elsewhere.

Use `queryDatabase(request)` for one statement and
`withDatabaseTransaction(requests)` for an ordered atomic batch. Both APIs share
one queue; the raw connection and transaction controls stay private. They accept
only data, never application callbacks or sessions, so application code cannot
reenter the queue from inside a running operation. Internal migration and owner
callbacks are private implementation details and never call public queue methods.
The connection lives until process exit, not until a component unmounts.

```ts
const player = await queryDatabase<{ id: string; name: string }>({
  kind: 'first',
  sql: 'SELECT id,name FROM players WHERE id=?',
  params: [playerId],
});
const players = await queryDatabase<{ id: string; name: string }>({
  kind: 'all', sql: 'SELECT id,name FROM players ORDER BY name',
});
const [insertResult, updateResult, firstRow, rows] = await withDatabaseTransaction([
  { kind: 'run', expectedChanges: 1, sql: 'INSERT INTO players(id,name,created_at) VALUES (?,?,?)',
    params: [playerId, name, new Date().toISOString()] },
  { kind: 'run', expectedChanges: 1, sql: 'UPDATE players SET nickname=? WHERE id=?', params: [nickname, playerId] },
  { kind: 'first', sql: 'SELECT id,name FROM players WHERE id=?', params: [playerId] },
  { kind: 'all', sql: 'SELECT id FROM players ORDER BY id' },
]);
```

`run` returns `{ changes, lastInsertRowId }`; `first` returns a row or null; `all`
returns a row array. Batches return one result per request, at the same index,
only after COMMIT succeeds. Tuple inputs retain their per-kind result types.
Single-query row types can be provided explicitly; batch rows default to
`Record<string, unknown>`. Type arguments describe rows; they do not validate SQL
or row shapes at runtime. SQL errors reject the operation; one failed batch
statement rolls back ALL earlier statements, with no partial success result.
An empty batch returns an empty array. Independent concurrent callers enter the same
queue and run in isolation from other requests' transactions.

Batch `run` requests for a direct INSERT, UPDATE, DELETE or REPLACE can declare
`expectedChanges` as a nonnegative safe integer, including zero. The owner checks
SQLite's direct affected-row count before executing the next statement. The count
excludes trigger and foreign-key side effects. Guarded statements exclude
`RETURNING` because the Expo adapter can report a count before stepping to the
end of its rows. A mismatch throws `AffectedRowCountError` with the
zero-based `statementIndex`, `expected` and `actual` counts. It rolls back earlier
writes and skips the remaining statements when rollback is confirmed. Single queries and
batch reads reject guard declarations before queueing, as do invalid guard values.

Legacy callbacks (including callback elements in batches) and malformed requests
throw TypeError synchronously, BEFORE queue entry, opening or BEGIN. Callback
bodies are never invoked. SQL text, parameter arrays and blobs are snapshotted
at submission so mutation while waiting does not change the queued operation.
The owner also snapshots guard counts. Bind values as positional parameters using
strings, finite numbers, null or Uint8Array.
Session objects no longer exist. Helpers should return plain statement objects.

Batches contain fixed statements.
JavaScript branching on intermediate results, parameters derived from an earlier
result, nested transactions and application exceptions inside a batch are outside
this API. Do not split a future
atomic read/modify/write operation into separate public calls without designing
its concurrency guarantees. Query requests may also contain a single `run` statement.

The owner rejects submitted transaction-control statements, including savepoint
commands. Submit one trusted application statement per request and bind user
values. Keep migration SQL and PRAGMAs that change connection settings in the
owner or migration runner.

The private boundary runs BEGIN, COMMIT and any ROLLBACK on the dedicated
connection. On error it checks SQLite's transaction state. If rollback succeeds,
or SQLite already ended the transaction before COMMIT was attempted, the original
error stands. If COMMIT reports an error and the transaction is already inactive,
the write may be durable. If inspection or rollback fails, cleanup is unconfirmed.
Both cases produce `TransactionOutcomeUnknownError` with the phase, original cause
and any cleanup error. The owner quarantines the connection. Future work can reopen
the file only after that connection closes successfully. A close that continues
to fail can require a process restart. Recover revisioned commands through their
durable receipts after reopening.

## Schema and migrations

`migrations/001_initial.ts` is immutable SQL, shared by native and Node adapters.
`migrations.ts` validates consecutive versions and uses PRAGMA user_version.
All pending migrations, version changes and a foreign_key_check share a transaction.
Before a confirmed commit, failure rolls back schema, data and version together.
After an ambiguous COMMIT, retrying initialization reopens the same file and
reads its durable version. A newer version is rejected before connection
configuration or migration writes. Initialization failure clears the cached result
and quarantines the connection until it closes. Recovery preserves the database file.

Version 1 creates only:
- players: text IDs, non-unique names, optional nickname/flag, hidden boolean, timestamp.
- x01_matches: text IDs, positive integer starting score and optional best-of values,
  status, timestamps. Even best-of values and arbitrary positive starting scores
  remain supported; no new X01 scoring rules or timestamp coupling are introduced.
- x01_match_players: unique match/player and match/position pairs with nonnegative
  integer position. Match deletion cascades membership; referenced players restrict
  hard deletion. Indexes support status/date history and player membership lookup.

Version 2 adds `game_revision`, seeded with the singleton row (`id = 1`,
`revision = 0`), and `command_receipts`. Receipt `command_id` is the primary key.
`command_content` stores the versioned command representation and
`committed_revision` is unique, with an implicit SQLite index. The revision and
receipt revision have integer checks within JavaScript's safe range. Migration
002 leaves the version 1 tables and rows intact.

Repositories share this owner and guarded command protocol. Version 3 adds
X01 match completion policy, ordered legs and visits, recorded slots, and
the separate editable workspace. See the [isolated X01 repository](repositories/x01.md)
for relationships, recovery boundaries and verification. Version 4 adds isolated Classic and Standard Practice history and workspaces.
See [Practice schema and verification](repositories/practice.md) and the
[isolated application reads and coordinator](repositories/persistence.md).
The proposed [2.6a import and retention design](repositories/historical-import.md)
covers the durable source fence, independent reconciliation and atomic SQL
activation. Production cutover is a separate milestone.

## Automated tests

`npm test` compiles production SQL/migrations/owner and runs Node's real `node:sqlite`
on temporary file-backed databases (WAL needs a file). The local Node 22 and 24
runtimes both supply `node:sqlite`. Node may emit its experimental SQLite warning.
The narrow adapter maps Node lastInsertRowid to Expo lastInsertRowId and exposes
SQLite's transaction-active state. The production boundary issues the SQL for
foreign keys, rollback, versioning and transaction control. The adapter starts with
foreign keys disabled, requiring initialization to enable them.

These tests cover SQL, migrations, the owner and repository recovery. The Expo
adapter test uses a module stub to verify lazy opening, filename/options and
delegation. Android and iOS bridge behaviour, file permissions and process
durability still require native smoke verification before gameplay cutover.

The suite retains the 184 baseline tests. It also exercises version 1 upgrades,
guard validation and rollback, a deferred foreign-key failure at COMMIT, failed
rollback and close, and actual commits with lost acknowledgements. Recovery tests
check the next revision's receipt, independent SQL read-back and file reopening.
The existing X01, historical fixture, recommendation and Practice browser audits
exercise the production AsyncStorage path separately.

## Native smoke procedure (temporary local harness only)

Use an SDK-58-compatible development build and an isolated synthetic install on
Android and iOS. Run the harness from a temporary debug action in a scratch
checkout. Keep native compilation, physical-device SQLite verification and
process-restart recovery as cutover gates. Proposed identifiers for later review
are `com.kondzio127.dartstracker` on Android and iOS. An in-place test needs matching
application IDs and compatible signing across the source and upgrade builds.

1. Call `initializeDatabase()` twice concurrently. Both must succeed with the same
   owned connection. Read through `queryDatabase` and record:
   - PRAGMA database_list: the main file ends in darts-tracker.db.
   - PRAGMA user_version: 4.
   - PRAGMA journal_mode: wal.
   - PRAGMA foreign_keys: 1.
   - PRAGMA busy_timeout: 3000.
   - SELECT name FROM sqlite_master WHERE type='table': the schema 4 tables.
2. Generate a unique smoke ID. Inside `withDatabaseTransaction`, insert one players
   row with bound ID/name/timestamp as the first run request, followed by a run
   request that violates a foreign key. Catch the constraint error. Query by ID
   with a first request and confirm no row exists.
3. In another transaction batch insert into x01_match_players using fresh nonexistent
   match/player IDs. Confirm a foreign-key error, then verify the connection still
   works and no membership row exists. Do not toggle foreign keys off.
4. Insert one clearly labelled smoke player and COMMIT. Fully stop and relaunch the
   process; explicitly initialize from the harness again. Verify version/settings
   and that the exact smoke row remains. This checks reopening without recreation.
5. Submit a synthetic player command through the isolated repository. Retry the
   same command after restart and verify that its receipt acknowledges one commit.
   Check that a stale revision rolls back the entire batch. Verify a guarded
   write before COMMIT, a deferred foreign-key failure at COMMIT, and a lost
   acknowledgement after a real commit with native transaction-state inspection.
   Verify supplementary Unicode text round-trips and that closing and reopening
   preserves revision and receipt state. Keep the platform and build details.

The test harness uses isolated synthetic data. Normal gameplay continues to use
AsyncStorage.
