# Isolated application persistence

The application read facade and coordinator take the existing statement-only database owner. They have no production startup call sites. The isolated composition requires an explicit authority context. See the [schema 005 implementation](historical-import.md#schema-005-implementation) for epoch binding and interval verification. The four repositories remain responsible for their validation, scoring rules, write plans, Undo and domain projections. Player writes use a roster and visibility snapshot. X01 returns an editable turn, including a Manual checkout and bounded correction evidence. Classic returns participant tallies and its linked result. Standard returns a session header, scoring context and verified progress.

## Reads and publication

| Interface | Contents |
| --- | --- |
| Application reads `readOperational()` | One revision, the complete roster including hidden players, bounded X01 turn and leg totals, Classic turn and tallies, Standard workspace header and payload format. |
| Application reads `restore()` | The same snapshot plus committed visits for the active X01 match, its archived legs and active draft, and complete replay of the current, paused or review Standard session. Unrelated archives stay unloaded. |
| Application reads `readHistory({ domain, id? })` | A revision-tagged archive query. X01 can select one match with its finished legs. Standard can select one archived session including observations. Classic reads completed summaries. A live X01 match can appear with only its archived legs. Active Standard sessions use restoration. |
| Application reads `readAll()` | A single-snapshot restoration plus all three archives. Intended for explicit reconciliation, diagnostics and whole-history calculations. |
| Coordinator `submit(command, lease?)` | Serialize and dispatch an exact domain command, then return its outcome and any acknowledgement. |
| Coordinator `recover()` / `retryPending()` | Inspect the pending slot. Retry explicitly re-probes before at most one execution of the original command. |
| Coordinator `refresh(full?)` / `loadHistory(request)` | Independently read and conditionally publish a combined or lazy projection. Archive loading stays available during the mutation lock. |

Every combined read uses one statement batch and reads the game revision first. SQLite pins the rest of that read transaction to the same snapshot even if an independent connection commits meanwhile. Active replay is proportional to the open X01 match or Standard session. Bounded gameplay renders use workspace heads and domain results. Individual archive reads can still be large when called without an ID. Detailed X01 dart evidence, including recorded source and any stored intention, is available through the existing repository dart query. History DTOs use the current statistics input types.

Publication has a highest observed revision, a separately tagged coherent snapshot, and tagged domain and history slices. One matching domain response at revision N never advances the tags on other domains. A consumer can inspect older operational slices with their revisions exposed. Archive slots are cleared when the global watermark advances, including before a slow journal acknowledgement completes. Re-read history at the new watermark. Request a coherent snapshot for cross-domain consistency. Async results below the watermark are discarded; request tickets resolve same-revision overlap for combined or history requests. A bounded refresh at the same revision keeps a full restoration already published at that revision. Acknowledgement uses the original receipt revision, even if a newer slice has already been read. Treat published projection objects as read-only.

The owner suffices here because every projection has a fixed, finite statement plan. Each repository plans from a coherent read, then executes a guarded write batch that advances the revision and inserts the receipt with the mutation. The guard detects intervening writes. The API cannot run JavaScript between statements, derive new bound parameters from a read result inside a batch, or provide nested public transactions. A future importer can stage validated bound data outside activation and use explicit guarded phases. It must never wait on another public owner operation from inside a transaction.

## Command and restart contract

One game owner and coordinator must control all mutation entry points for a database. The coordinator starts locked. A caller supplies a collision-resistant ID generator and a clock. Preparing a command generates its identity and metadata before dispatch. The journal's versioned plain-data encoding preserves exact fields, including omitted versus explicitly undefined optional edits. Durable context uses expected game revision and the domain's IDs, player, target and slot as applicable. An in-memory lease tracks the UI generation separately. Invalidating that generation prevents a waiting scoring request from dispatching, including while recording is in flight. Changing screens should invalidate the former generation at the caller boundary. A verified restart retry uses the durable context instead of an expired UI lease and requires explicit user intent from the future caller.

| Interruption or evidence | Behavior |
| --- | --- |
| Before an acknowledged journal write | Never dispatch. An empty durable slot can reopen the coordinator. An ambiguous write is resolved by reading the slot. |
| Recorded but undispatched, or execution confirmed rolled back | Retain the exact command. An unchanged expected revision, verified receipt slot and readable domain evidence can give retryable. A single explicit retry revalidates and reuses the same bytes. |
| Real COMMIT with a lost return, including newer updates or related history deletion | Read the canonical receipt using the same revision and identity verifier as the repositories. Seal the journal and acknowledge the original commit once. Publish a readable snapshot only if it passes the revision guard. A separate receipt-only probe can certify a commit when projection building fails. |
| Before acknowledgement, publication or cleanup | The adapter must atomically seal the slot and register acknowledgement by command ID. A sealed restart first verifies its exact gameplay receipt, then attempts restoration and resumes cleanup. A lost or mismatched receipt keeps the journal locked. A durable acknowledgement can precede delivery to the caller, so any external consumer must be idempotent by command ID and able to reconcile. |
| Positively settled stale, rejected or conflicting | Clear the settled slot. Refresh operational state on stale and require explicit caller revalidation. Never mint a replacement scoring command automatically. |
| Unreadable state, quarantined authority or horizon, corrupt receipt or missing receipt at an advanced revision with no valid occupant of the expected slot | Keep the global mutation lock and preserve the journal. A missing receipt alone cannot authorize retry. Reads remain available as the owner permits. |
| Failed or ambiguous cleanup | Acknowledge a verified commit independently, keep mutations locked and inspect the exact slot on the next recovery. Never overwrite unresolved work. |

The journal lock and gameplay-readiness gate are separate. A matching receipt can be acknowledged and cleaned up while state is unreadable. Only full coherent restoration clears that readiness gate. Startup validates restoration even when the journal is empty. Either gate invalidates queued mutations from every repository, even if recovery completes before those requests reach dispatch. Dispose a coordinator and wait for its in-flight reconciliation before replacing it. Disposal skips queued dispatch and late read publication without interrupting confirmation of a dispatched command. Observed domain input revision changes expire the old gesture generation, along with explicit invalidation on navigation, scoring-mode and tutorial changes. If a preparation or cleanup fails, the current coordinator retains evidence that cancelled input never dispatched and does not retry it. Independent preferences lie outside this contract. A valid commit can survive deletion of its gameplay rows because receipts are held independently of history. Reads and statistics use gameplay evidence only.

The test sidecar uses real file-backed SQLite and atomic compare-and-set and seal/ack transactions. The tests close/reopen both files and recreate the coordinator. A production decision still has to bind the slot and acknowledgement evidence to a specific database/install epoch, define exclusive ownership across processes, choose journal placement and synchronization/durability settings, and verify process kill, storage-full, corruption, restore and power-loss policy. Missing or replaced journal data after an app-data restore needs an explicit fail-closed signal rather than an empty-slot default. Retention and user deletion need the separate [2.6a design](historical-import.md).

## Verification

After compiling via npm test, run node --test tests/integratedRepositoryAudit.test.cjs tests/persistenceCoordinator.test.cjs tests/persistenceFaultMatrix.test.cjs. The integrated ledger uses synthetic commands across all four domains and a separate SQL inspector. Timings report transaction/replay costs on the local Windows host. The test-only sidecar's flushes are included in coordinator overhead. Cold restoration means a reopened owner/file with the OS cache potentially warm, and cold scoring means a fresh repository composition without a Practice progress memo. These measurements cover Node SQLite rather than the Expo native bridge or mobile storage.

Before adoption, use an isolated native harness on Android and iOS to verify bridge parameter and Unicode round-trips, guarded direct row counts, triggers, schema upgrades, transaction isolation, lost COMMIT, failed rollback/close, restart with each pending-journal phase and recovery of Manual and Standard result review. Exercise matching signed app upgrades with data in the same sandbox, including persisted visits and partial legacy records. The Windows run provides actual file-backed SQLite evidence via Node but does not compile the native app or exercise a physical device. The browser audits exercise the production AsyncStorage gameplay path.

## Production journal recommendation

| Placement | Review |
| --- | --- |
| AsyncStorage | Uses the existing native module, but there is no cross-process compare-and-set, seal plus receipt acknowledgement spans two stores, and backups can restore either half independently. |
| Separate durable journal file | The test sidecar demonstrates close/reopen and guarded slot writes. Production would have to pair identities, backups, locking and corruption recovery across two files and pay separate durable writes. |
| Gameplay SQLite database | Shares the existing database owner, authority identity, transaction boundaries and coherent backups. SQLite corruption can make both the game and its journal unreadable. The app must then fail closed and recover the paired data. An independent journal could not prove missing gameplay receipts in that case. |

Start with one pending row in the gameplay SQLite database and one acknowledgement bit on the existing receipt. This is a schema proposal for review. The authority epoch must be created and validated by the eventual authority protocol before allowing journal writes. Use canonical UTF-8 codec bytes in the BLOB, with the format column governing decoding. A present epoch belongs to one database incarnation and must be paired with the installer and backup record. Restore and corruption recovery must never treat missing or mismatched metadata as a newly empty slot.

~~~sql
CREATE TABLE game_store_identity (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    authority_epoch TEXT NOT NULL UNIQUE CHECK (length(authority_epoch) > 0)
);

ALTER TABLE command_receipts ADD COLUMN acknowledged INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(acknowledged) = 'integer' AND acknowledged IN (0, 1));

CREATE TABLE pending_game_command (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    authority_epoch TEXT NOT NULL REFERENCES game_store_identity(authority_epoch)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
    command_id TEXT NOT NULL CHECK (length(command_id) > 0),
    repository TEXT NOT NULL CHECK (repository IN ('player', 'x01', 'classic', 'standard-practice')),
    expected_revision INTEGER NOT NULL CHECK (
        typeof(expected_revision) = 'integer' AND expected_revision BETWEEN 0 AND 9007199254740990
    ),
    format INTEGER NOT NULL CHECK (format = 1),
    command_bytes BLOB NOT NULL CHECK (typeof(command_bytes) = 'blob' AND length(command_bytes) > 0),
    sealed_receipt_id TEXT REFERENCES command_receipts(command_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CHECK (sealed_receipt_id IS NULL OR sealed_receipt_id = command_id)
);

CREATE TRIGGER pending_game_command_pins_receipt
BEFORE DELETE ON command_receipts
WHEN EXISTS (
    SELECT 1 FROM pending_game_command p
    WHERE p.command_id = OLD.command_id OR p.expected_revision + 1 = OLD.committed_revision
)
BEGIN
    SELECT RAISE(ABORT, 'Receipt is needed by a pending command');
END;

CREATE TRIGGER command_receipt_identity_is_immutable
BEFORE UPDATE OF command_id, command_content, committed_revision ON command_receipts
BEGIN
    SELECT RAISE(ABORT, 'Receipt identity is immutable');
END;
~~~

1. Prepare in a guarded transaction using the active epoch and a vacant slot. Advance no gameplay revision. Preserve the submitted bytes and verify that the SQL identity columns match their decoded values. The existing game write remains the only operation that advances the revision and creates the receipt. The production composition must additionally guard that write by its expected epoch, pending slot, and writer lease in the same transaction.
2. After COMMIT or restart, verify the canonical receipt and its assigned revision. Use a coherent read to choose the acknowledgement path, then atomically guard the exact sealed/unsealed slot, compare receipt ID/content/revision and set the acknowledgement bit when it is zero. Seal with the receipt ID in that same batch. A repeat observes the already-set bit and returns a deduplicated acknowledgement. If claiming the bit and sealing cannot both succeed, rollback and re-probe. No callback transaction is needed.
3. Delete the exact settled slot after sealing, or after a positively settled noncommit. Neither operation advances game revision. The pending row pins both the command's own receipt and the receipt at its expected next revision, which can prove a competing commit. The delete guard and sealed FK protect the proof even if a future retention job ignores the coordinator. Any future redaction policy must explicitly replace these safeguards with equivalent proof. Before submitting or retrying, verify that an imported historical baseline and current receipt floor agree with the epoch.
4. SQLite transactions serialize statements, while the prepare, domain commit, acknowledgement, and cleanup span transactions. Therefore use a single application-owned coordinator, drain it before handing the database to its replacement, and gate native multi-process/background writers with an exclusive lease or an authority fencing token that every mutation verifies in the write batch. Two JavaScript coordinators sharing the file are outside the isolated contract. Never open the live file with a second writer for preferences. A prior UI generation is never evidence for restart dispatch. If pre-dispatch cancellation could not be recorded or cleared before process loss, present explicit recovery of the known durable command and allow dismissal only after proving it did not commit. A fresh touch or an explicit recovery action is required.
5. Backup and restore the database, including a consistent WAL snapshot through approved SQLite backup facilities, as one unit. Gate activation against the import marker, require explicit handling of backup epoch changes, and deny automatic fallback after activation. Test corrupt or missing identity and mismatched backups. Acknowledgement receipts remain in scope for any eventual consent-based export and deletion policy.

Measure native release builds on representative Android and iOS devices. Report p50, p95 and p99 for tap-to-render and durable acknowledgement, startup restoration, journal preparation, repository work, receipt seal, cleanup and recovery. Measure cold/warm startup with small and large active workspaces, WAL checkpoints and low-storage/busy behavior, rapid input queueing, background/foreground transitions, frame drops, and real process kill in each pending phase. Evaluate same-file durability settings and Expo bridge cost before considering consolidation. If reducing the round trips, preserve atomic gameplay+receipt commit, exact slot retention and once-only acknowledgement. Node timings characterize the test sidecar and Windows filesystem.
