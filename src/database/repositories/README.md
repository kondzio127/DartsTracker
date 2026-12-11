# Player repository

`createPlayerRepository(createCommandAuthority(database, context))` constructs an
isolated player repository over the existing statement-only owner. Supply an explicit
legacy or imported authority context. Startup, Zustand and the player screens use
AsyncStorage. See the [schema 005 implementation](historical-import.md#schema-005-implementation)
for imported authority, epoch-bound receipts and historical membership.

## Interface

| Method | Result |
| --- | --- |
| `listPlayers(visibility?)` | `Player[]` for `all` (default), `visible` or `hidden`. Orders by the same name comparison as the player screen, with binary ID order as a stable tie-breaker. |
| `findPlayer(id)` | A player or `null`. Includes hidden players for historical references. |
| `snapshot()` | `{ revision, players }` read in one database batch. |
| `execute(command)` | Attempt a guarded player command and read its durable outcome. |
| `recover(command)` | Reconcile an existing command against a read-only batch. |

Commands carry a caller-generated `commandId` and the `expectedRevision` of the
snapshot used to prepare the command. Imported commands also carry the verified
`authorityEpoch`. `create` takes the player with its stable ID
and timestamp already assigned. `edit` takes the ID and a patch of `name`, `nickname`
and `flag`. Omitted edit attributes are kept, and explicit `undefined` clears an
optional attribute. For create, omitted or `undefined` optional attributes mean
absent, and omitted or `undefined` visibility means visible. `null` is invalid
command input. An explicit empty nickname or flag is distinct from clearing it.
`set-hidden` takes the ID and a boolean, so restoring a player uses
`hidden: false`. The repository validates its inputs and preserves supplied values.
The live form continues to own trimming and country-code normalization. Display
names may repeat. Player IDs compare case-sensitively. Equal names use binary ID
order regardless of timestamp or insertion order. A future import should preserve
any user-visible ordering that needs the original AsyncStorage order. The
repository exposes no deletion operation.

An import must preserve existing values using a separate validated path. Schema
001 accepts blank text fields and unknown flag codes, and the repository reads
them without applying new-write validation. In particular, a stored blank ID
stays addressable by its exact value. New commands reject unsupported fields and
text with NUL or unpaired surrogates because native bridges can truncate or
replace it. If such historical data exists, preserve its original representation
and verify a lossless mapping on native before activating the import.

## Commit and recovery

The write batch first advances the singleton revision with a compare-and-set, then
inserts a receipt, then changes one player. Each write requires exactly one affected
row. A stale revision, existing receipt, duplicate player ID, missing update target
or constraint failure rolls back the batch. All revisioned writes must go through
this protocol for the revision to describe the current game state.

The receipt binds a globally unique command ID across all repositories to a
canonical representation of its version, repository, operation, expected revision
and input. Future callers must generate IDs from the same collision-resistant
source or use distinct repository prefixes. Edit fields are encoded in a
fixed order with their names. The representation stores the actual command values
locally and requires no additional dependency. Reconciliation reads the revision,
receipt and players in one snapshot. `committedRevision` identifies the original
commit, and `snapshot.revision` may be newer. Consumers should keep projections
monotonic if responses arrive out of order.

| Status | Meaning |
| --- | --- |
| `committed` | Matching receipt. Acknowledge the original command once and use the current authoritative snapshot returned with it. |
| `retryable` | A consistent read sees no receipt, the original revision and an admissible player operation. Retry the same command with the same ID and metadata. |
| `stale` | A consistent read shows the original revision cannot be used. If the expected revision was passed, another command's receipt accounts for the next revision. Refresh state before preparing a new command. |
| `conflict` | The receipt binds the ID to different command contents. This includes changing the expected revision under a committed ID. |
| `rejected` | At the expected revision, the player ID already exists for a create, or the target is missing for an edit or visibility change. |
| `uncertain` | Reconciliation could not read or verify the required evidence. |
| `quarantined` | Authority, epoch, imported horizon or receipt evidence requires review. Recovery preserves the pending slot. |

Invalid inputs reject before entering the database queue. Keep receipts durable.
Retention and deletion need a separate policy that accounts for ambiguous-write
recovery, local player information and any future import archive.

### Future persistence coordinator

The repository checks atomicity, same-ID replay and coherent snapshots. A future
coordinator owns when commands may run and when their results reach Zustand. It
must retain the exact pending command and metadata through recovery, including
the difference between an omitted edit and a clear when encoding it for restart.
On an uncertain write, stop further revisioned mutations for that file and
recover the same command before reopening the write gate. A safely retryable
result permits resubmitting that command. A stale result requires a fresh snapshot
and current domain validation before creating a new command identity. Apply a
snapshot only if its revision is at least the revision already published, and
acknowledge a receipt independently of whether its snapshot is still current.

## Future repositories

The [isolated X01 repository](x01.md) uses this shared protocol. The [Practice repositories](practice.md) use the same guarded pattern. Read a coherent snapshot, run
the existing deterministic domain operation with IDs and timestamps prepared in
advance, then submit the fixed guarded batch for all effects and its receipt. The
domain layer stays independent of SQLite. The revision and the input context guard
different boundaries. A valid receipt settles an ambiguous save, and the input
context identifies the original editable turn or attempt.

For legacy score-only X01 Undo, retain recorded scores, original positions and any
reliable pre-visit state. Leave ring, segment and intention unknown where evidence
is missing. Review a score-only or whole-visit correction path before cutover. A
legacy draft that cannot be restored safely should block cutover for that data.
This proposal leaves the current Undo implementation in place.

Game data import and production cutover are separate work. Cutover requires a
durable fence for the old writer, independent reconciliation of records and
coverage, and an activation marker committed atomically in SQLite. Define archive
retention and user deletion together before enabling import. See the
[database foundation](../README.md) for the native verification gate.
