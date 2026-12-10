
# Isolated Practice repositories

Migration 004 introduces Classic and Standard Practice alongside the existing
Player and X01 records. Each workspace is independent. All four repositories
share a global game revision and command ID namespace. Application startup,
gameplay and preferences continue to use the existing AsyncStorage path.

## Classic

`ClassicRepository.listSessions()` returns ordered `AroundTheClockSession`
summaries. `restoreWorkspace()` returns the current checkpoint, turn, Undo
depth and any linked winning result. `execute()` accepts start, Hit or Miss,
Undo and reset. Starting again replaces the live workspace. Resetting or
replacing an unfinished game discards it, as in the current application.
Completed summaries remain in history unless their own winning dart is undone.

| Table | Key and content |
| --- | --- |
| `classic_sessions` | Stable history ID, optional origin workspace ID, indexed unique completion order, timestamps, maximum target and winner. |
| `classic_results` | Session ID and player ID, with unique participant position. Stores the completed flag, reached target, darts thrown, best streak and original aggregate hit counts. |
| `classic_workspace` | Singleton with a stable internal ID, start timestamp, selected maximum, participant index, dart slot and input revision. Its completed result link references the exact history row and origin workspace together. |
| `classic_workspace_players` | Workspace and player ID, with unique ordered position. Stores one aggregate live checkpoint per participant. |
| `classic_undo` | Workspace and recording revision. Stores the changed participant's previous checkpoint and the previous turn position. A guarded trim retains the latest 500 records. |

One changed-player checkpoint is enough to restore a Classic dart because the
other players' checkpoints stay intact. Only the linked result of the
winning dart can be removed by winning Undo. The result must match the
workspace and winning Undo revision, and the top checkpoint must be the one
dart before that result. The transaction verifies the original link and
turn before restoring the checkpoint and deleting that result. A malformed
link or checkpoint leaves every history row intact.

Classic target 25 remains an abstract target. Summary hit counts and Undo
checkpoints carry no board landing, ring, coordinates or attempt provenance.
For a legacy live game with no stable ID, the future importer must assign one
internal workspace ID once under the migration marker. It must keep old
history IDs. The winning Undo link requires verified evidence that the
current checkpoint produced that exact history row.

## Standard

`StandardPracticeRepository.listHistory()` returns sessions in the existing
completion and abandonment order. `findSession(id)` returns ordered attempts
and participants for one session. `snapshot()` returns the bounded editable
projection and token. `restoreWorkspace()` adds the full current or editable
review session from the same read batch. `execute()` accepts start and explicit
replacement, detailed or Quick recording, Undo, pause, resume, abandon,
winning Undo and finalisation.

| Table | Key and content |
| --- | --- |
| `practice_format` | Singleton holding payload version 1 or 2. It reaches version 2 on the first accepted Quick attempt and retains that version after Undo, abandonment and finalisation. Its value is separate from database schema 4 and rules revision 1. |
| `practice_sessions` | Stable ID, mode, rules revision, creation time, status, indexed unique terminal position, ending time, winner, monotonic next ordinal and evidence revision. The fixed rules revision and ordered participant selection describe the original configuration. |
| `practice_participants` | Session and player ID, with unique position. A winner must belong to the same session. |
| `practice_attempts` | Session ID and ordinal. Each attempt references a participant in that session and retains its authoritative intended number. Detailed rows store source and actual landing. Quick rows store only the reported hit or target miss. Variant constraints keep the other variant's fields absent. |
| `practice_workspace` | Singleton referencing the current active, paused or completed session with its input revision. A completed referenced session is the only editable result review. |

A new Standard session requires visible players, as the production store does.
Hiding a player later preserves existing identities, attempts and results.

Completion writes the attempt, terminal outcome, history position and review
token together. Winning Undo removes the final attempt, clears the terminal
facts, advances the token and reopens the same session. The next ordinal
retains its high-water mark. Finalisation removes the review reference while
leaving the one history record in place. Replacement archives the explicitly
identified unfinished session, even with zero attempts, and opens the new one
atomically. Pause, resume, abandon and Undo also invalidate old input.

Scoring uses the existing Practice application operation and Clock engine.
A private one-entry progress memo is derived from deterministic replay or from
the same engine transition after a verified commit. It is keyed by workspace
ID, input revision, payload format and the session's evidence revision.
SQLite triggers advance that counter when an attempt or participant row
changes. The counter stores no scores or progress. A changed counter forces
replay in the same read snapshot, and the mutation guards protect the evidence
observed during planning. The warm scoring path skips attempt rows when the
keys and ordinal match. An unacknowledged candidate becomes usable only after
its exact receipt is observed.

Cold restoration and Undo replay the stored attempts, which remain the
authoritative evidence. There is no persisted progress or statistics cache.
Cold scoring, full restoration and Undo scale with the replayed history.

## Commands and recovery

The command envelope namespaces are `classic` and `standard-practice`.
Existing Player and X01 receipts retain their format. IDs and timestamps come
from the caller before submission. The compare-and-set game revision, durable
receipt, affected-row guards and gameplay writes share one owner transaction.
Receipt lookup takes precedence over replaying a command, including after
later writes. A committed response carries the original commit revision and a
coherent latest workspace projection. An unreadable outcome remains uncertain
until durable evidence is available. A clear receipt slot at the expected
revision permits a safe retry once the operational state can also be read.
The receipt namespace and its envelope must be valid before they can settle
the outcome.

Classic input compares workspace, participant, dart slot and input revision.
Standard compares session, participant, dart slot, intended target and input
revision. The caller supplies the token for lifecycle commands as well. The
future coordinator owns navigation, tutorial and scoring-mode invalidation.
Discard delayed gestures captured before one of these UI changes. They can
make input obsolete even when the durable workspace
is unchanged. The coordinator must pause mutations during uncertain recovery,
acknowledge receipts independently of publishing projections, and apply only
current revisions. Practice preferences keep their own existing persistence.

## Historical compatibility and verification

The existing calculators consume reconstructed Standard sessions from recorded
attempts. Quick target misses contribute to target outcomes and leave physical
miss and landing distributions untouched. Missing or unverified targets retain
unknown coverage. Classic stays summary-based.

Before import, retain original payload bytes and versions, including unsupported
formats and malformed or partially replayable observations. Keep those records
read-only. A separately reviewed import mapping must distinguish a verified
prefix from unavailable evidence, reconcile archive and normalized projections,
and define how raw fields that fall outside these constraints are retained.
Receipt and archive retention, user data deletion and the durable cutover fence
all require review before production adoption.

The file-backed audit compares SQL observations, reconstructed practice
sessions and statistics against independent ledgers. It covers one to four
players, Quick-only, detailed-only and mixed Standard sessions, the 70% / 80% /
50% example, and Classic maxima 20 and 25. Deterministic operations also run
against the AsyncStorage application as a parity check. Fault tests verify
Practice completion and winning Undo at every write boundary and at COMMIT. The failure matrix includes start, replacement, snapshot eviction, payload upgrade, abandonment and finalisation.

After compiling via `npm test`, run `node --test tests/practiceRepositoryPerformance.test.cjs`
to report statement and row counts, median warm scoring time, indexed lookups,
cold replay costs, Undo payload size, receipt payload growth, SQLite and WAL bytes.
The 2.5e sequential audit on Windows x64, Core Ultra 7 165H, Node 22.17.0
and SQLite 3.50.0 produced these results.

| Standard fixture, archived sessions / starting active attempts | Warm median | Cold scoring | Cold restore rows / time | Checkpointed DB | WAL before checkpoint | Receipt payload total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 / 0 | 1.78 ms | 2.60 ms | 4 / 0.60 ms | 262,144 B | 1,108,312 B | 7,761 B |
| 20 / 200 | 1.51 ms | 4.27 ms | 204 / 2.32 ms | 442,368 B | 1,207,192 B | 92,469 B |
| 200 / 200 | 1.49 ms | 4.05 ms | 204 / 1.99 ms | 1,601,536 B | 1,194,832 B | 614,537 B |
| 200 / 4,000 | 1.53 ms | 31.88 ms | 4,004 / 25.30 ms | 2,629,632 B | 1,174,232 B | 1,145,738 B |

Each warm detailed miss returned nine rows through 12 read statements.
Five write statements affected five rows directly. The attempt-insert trigger
updated the session's evidence revision on one additional row, for six total
row changes. The owner guards the five direct changes. Attempt and participant
insert, update and delete triggers advance the evidence revision on the
affected session. A warm memo is reusable only when its evidence revision
and the other workspace keys still match. Cold scoring includes one attempt
replay and the matching-receipt readback. The benchmark runs 32 warm samples
and one cold score. SQLite uses the session-ordinal index for replay. The
largest fixture retained 8,035 receipts. Payload bytes exclude indexes and
page overhead.

For Classic at maximum 20, a sampled miss returned seven rows via eight
reads. The command affected five rows directly before the Undo cap and six
once trimming began, with the same total counts including side effects.
Median elapsed time was 1.49 ms before the cap and 1.26 ms after it. The 500
previous-state JSON values used 125,931 bytes. The checkpointed file was
524,288 bytes and the WAL reached 4,148,872 bytes. Its 533 receipt payloads
used 71,613 bytes. Latest Undo used the workspace/revision index, and
restoration returned three rows in 0.33 ms. The coordinator audit and
test-only journal overhead are described in [application persistence](persistence.md).

Native Android and iOS still need compilation and on-device SQLite checks.
Verify migration from schema 3, foreign-key enforcement, process restart while
paused or reviewing a result, completed result and Undo linkage, affected-row
guards and acknowledgement recovery after actual native COMMIT. Also verify that the evidence triggers run atomically and SQLite reports direct affected-row counts for guarded statements.
