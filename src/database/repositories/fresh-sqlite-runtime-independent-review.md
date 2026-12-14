# Independent fresh SQLite runtime review · Milestone 2.6b.2

**Recommendation** — Approve the corrected isolated desktop runtime. Keep native gameplay integration gated on a separately approved Android/iOS ownership and interruption harness. The desktop tests assume exclusive control of the database, its sidecars and the external installation record. The record in this harness carries an epoch and cannot detect rollback to an older coherent snapshot of that epoch.

| Checkpoint | Identity |
| --- | --- |
| Approved scope | `7ceefa4bea95d7bcd973eab432211f639bd86664` |
| Runtime implementation | `f22f33ad367ea7d74146c719af6eaa8e25f480a0` |
| Implementation report and review base | `89a44f5866b289251382b4c5c97b937c626144a3` |
| Tested review corrections | `ad39e00d389eb9df383f6ec73bbfcb17abf5f467` |
| Local review branch | `review/milestone-2.6b.2` |
| Persistent worktree | `build/review-worktrees/milestone-2.6b.2` |

The three input commits form a direct ancestry chain. The implementation branch was clean at its report commit. The review branch contains the correction commit and this report in the following commit.

## Findings and corrections

| Severity | Reproduction on the implementation base | Correction and evidence |
| --- | --- | --- |
| High | Copy a synthetic database and its committed WAL, then bind the path to a different epoch. The runtime refused the epoch after opening read/write. Closing that connection changed the database bytes by checkpointing the WAL. | Validate schema, identity and integrity through a read-only SQLite connection before requesting a writer. Recheck the binding and file identity between opens and validate again on the writer before configuring it. The regression proves the refused database and WAL remain byte-identical and the writer adapter is never requested. [Fresh owner](../freshGameDatabase.ts#L179) · [Reproduction](../../../tests/freshGamePersistence.test.cjs#L607) |
| High | Present an established database with an orphan SHM, a malformed nonempty WAL, or a rollback journal. The base accepted all three fixtures. SQLite can ignore an invalid WAL and expose the older main file. | Reject inconsistent sidecar layouts and non-regular or multiply linked sidecars. Check nonempty WAL headers for format, page size and checksum. Let SQLite recover valid WAL frames. An immutable read-only probe is used only while the exclusive reservation proves the WAL absent. A read-only WAL probe can create or update the transient SHM index. [Sidecar checks](../freshGameDatabase.ts#L68) · [Regression cases](../../../tests/freshGamePersistence.test.cjs#L628) · [SQLite WAL format](https://www.sqlite.org/fileformat2.html#walformat) · [SQLite read-only WAL behavior](https://www.sqlite.org/wal.html#read_only_databases) |
| High | Revoke the external binding after the prepare transaction commits while the existing writer remains open. The base committed the gameplay mutation under the superseded binding. | Recheck the trusted binding on owner operations and inside write transactions before commit. The regression preserves the exact prepared bytes with revision 0 and zero receipts. All domains stay locked until the original binding is restored and the same pending command is explicitly retried. A native fence must close the external-record/SQLite commit race. [Owner queue and commit checks](../databaseOwner.ts#L195) · [Revocation test](../../../tests/freshGamePersistence.test.cjs#L669) |
| Medium | Pass the exported fresh migration list to the ordinary owner and issue a raw revision update, or mark an existing 006 file as version 005. Both paths permitted a revision change without a pending command. | Require fresh ownership for the 006 migration list and reject fresh identity or journal objects in an ordinary owner even if the version marker was lowered. The fresh composition exposes the coordinator and lifecycle, with raw SQLite, journal and repository mutation ports held inside the owner. [Open guard](../databaseOwner.ts#L100) · [Owner bypass regressions](../../../tests/freshGamePersistence.test.cjs#L645) |

## Identity and initialization

An explicit trusted `new` record, a vacant path and sidecar set, and a successful external CAS allow first creation. The first owner reserves an epoch before exclusively creating the file. Revised startup rejects the second simultaneous local open even while the first CAS is pending. Migrations 001–006, identity, and `user_version` commit together. A provisioning record can establish after interruption only when the existing-only path proves the same epoch and untouched revision-0 baseline. Missing, incomplete and mismatched files require recovery and leave the reservation evidence. An established record never authorizes file creation. The original interruption cases and the new existing-schema regressions passed with migrations 001–006 byte-identical. [Installation CAS and reopen](../freshGameDatabase.ts#L215) · [Migration transaction](../migrations.ts#L48) · [Interrupted initialization](../../../tests/freshGamePersistence.test.cjs#L132) · [Concurrent open](../../../tests/freshGamePersistence.test.cjs#L700)

The reservation is local to the process. The before/after file check and existing-only writer open depend on the harness controlling the directory and other writers. A synthetic probe committed revision 1, closed SQLite, restored a previously checkpointed revision-0 file with the same epoch, and reopened at revision 0. A similarly plausible snapshot can result from a lost or mismatched WAL. Header checks detect observable inconsistencies. Detecting rollback and authenticating a restored pair require independently trusted revision or backup-generation evidence.

## Journal and recovery

Preparation persists the exact command BLOB, ID, expected revision and original timestamp under a vacant-slot CAS. Under the write reservation, gameplay requires the exact unsealed slot, current epoch and schema, verified writer continuity and the revision CAS. Domain mutations, the next revision and receipt insert commit together. A second transaction acknowledges the matching receipt and seals the slot. Cleanup targets only the exact settled slot. Preparation, seal and cleanup preserve the gameplay revision. The pending slot pins its receipt and any competing receipt at its expected revision.

Recovery can reconcile a matching receipt before gameplay restoration becomes readable. Missing receipts require a verified receipt interval, a vacant next revision and current workspace evidence before explicit same-command retry. The coordinator keeps writes locked on contradictory or unreadable evidence. Failed rollback closes the suspect connection. Ambiguous COMMIT and cleanup are reconciled from the durable slot and receipt. Process-exit tests exercise durable preparation and gameplay COMMIT, while the focused tests inject a lost result after SQLite really commits. [Gameplay transaction](commandProtocol.ts#L151) · [Journal](../gameCommandJournal.ts#L84) · [Receipt continuity](receiptEvidence.ts#L47) · [Coordinator recovery](../../application/persistenceCoordinator.ts#L226)

| Additional lost response | Verified outcome |
| --- | --- |
| Manual checkout gameplay COMMIT during disposal | One 40-point visit and one acknowledged receipt. The dispatched command drains, the queued Classic Undo is blocked, and the disposed owner cannot dispatch or publish a late refresh. A second owner is refused during drain. |
| Classic winning Undo seal COMMIT | Reopen reads the sealed slot, recognizes the previous acknowledgement, and cleans up. The winning history is removed once and the frame is restored with zero darts thrown. |
| Standard completion cleanup COMMIT | Caller receives acknowledgement with cleanup pending. Reopen finds an empty journal, restores a single completed review with 20 attempts, and retains one receipt for completion. |

Players, X01, Classic and Standard Practice share the same owner, receipt interval, coordinator lock and input lease lifecycle. The original stale-lease, competing-command, failed rollback, unreadable projection and contradictory evidence cases also passed. Non-gameplay preferences retain their separate AsyncStorage path. [Additional recovery tests](../../../tests/freshGamePersistence.test.cjs#L723) · [Practice preferences](../../store/practicePreferencesStore.ts)

## Checkpoint gates

| Gate | Result |
| --- | --- |
| Node 22.17.0 `npm.cmd test` | 546/546 passed, 19.525 s test-runner duration. |
| Node 24.16.0 `npm-cli.js test` with Node 24 first on PATH | 546/546 passed, 38.716 s test-runner duration. |
| Baseline and focused regressions | All 535 original tests and 11 added cases passed. The unmodified full suite passed 535/535 on Node 22 before changes. The original runtime failed seven targeted cases for checkpointing, sidecars, owner bypass and binding revocation. |
| TypeScript and Git | Both test compilations, `tsc --noEmit`, and working-tree and staged whitespace checks passed. |
| Expo Web and bundle isolation | Export succeeded. JavaScript SHA-256 `0da35b8cf7e4205a3e0fae977d478b239684c693b6a5f3c58de961276a98b5b5` matches the approved baseline. The AsyncStorage gameplay key is present and the fresh identity, journal, staging and Node SQLite markers are absent. |
| Browser audits | Gameplay, fixtures, recommendations and Practice each exited 0 with zero browser errors. Recommendations and Practice each covered 16 viewport/theme combinations. Practice also completed all four sessions and the 70/80/50 example. |
| Retained evidence | All 12 original v1/v2/v3 database, report, WAL and SHM hashes matched before and after review. The retained files were only read for hashing. |
| Primary checkout | HEAD `618d3835219f21afa4c64035b7ab88a29e98d322`. Its sole local change, `src/navigation/RootNavigator.tsx`, retained SHA-256 `EC3B065D3808059398ED443E9393E8D627107D34AFA9A3235994CB811DE323DD`. Previous worktrees and recovery branches were preserved. |

The standalone browser helper hit PowerShell's script execution policy. An inline run under the restricted runner lost all four DevTools connections. A local Chrome run with fresh profiles at 1280 × 1100 and scale 1 passed gameplay, fixtures and recommendations. Practice missed a Precision hit target in that run and passed on a standalone retry. The bundle marker check passed after rerunning it with a direct file read to avoid native shell argument quoting. Git metadata writes required the escalated local runner. All gameplay data used in review was synthetic.

## Next native task

Build a standalone signed Android/iOS harness for the existing fresh owner and same-file journal. Prove a durable app-private path and epoch reservation, atomic first creation, existing-only reopen, an OS-backed single-writer fence through commit, and a backup/restore pairing that can detect or explicitly authorize rollback. Inject process loss at provisioning, prepare, gameplay COMMIT, seal and cleanup. Exercise low storage, busy/rollback failures, physical-device durability, SQLite-to-SQLite upgrades and receipt-scan latency on growing histories before considering the gameplay entry points.

Historical migration, certification and activation remain deferred. Production startup, hydration and gameplay remain AsyncStorage-only. This milestone is local to the review branch. No push or merge was performed.
