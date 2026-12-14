# Fresh SQLite runtime · Milestone 2.6b.1

The isolated Windows desktop runtime provisions and reopens a fresh gameplay database and recovers an interrupted command through a separate process. Production startup, hydration and gameplay continue to use AsyncStorage.

| Checkpoint | Identity |
| --- | --- |
| Approved baseline | `7ceefa4bea95d7bcd973eab432211f639bd86664` |
| Tested implementation | `f22f33ad367ea7d74146c719af6eaa8e25f480a0` |
| Local branch | `feat/milestone-2.6b.1` |
| Persistent worktree | `build/review-worktrees/milestone-2.6b.1` |

## Identity and initialization

Migration 006 adds an immutable database epoch, the pending-command singleton, and the acknowledgement bit on the canonical receipt. Migrations 001–005 are byte-identical to the baseline. Historical staging and verification use the pinned 005 list. The fresh database begins at revision 0, with empty workspaces and historical tables, default Practice format, and both history allocators at zero. The receipt floor is 0 and live receipts start at revision 1.

The desktop host supplies a trusted record outside SQLite, bound to the canonical path. Only an explicit `new` record can reserve first creation. The runtime records a random 128-bit epoch in `provisioning`, creates the file exclusively, and commits all six migrations and the SQLite identity together. It closes and reopens with SQLite URI `mode=rw`, then verifies the schema and guards, epoch, integrity, foreign keys and untouched seed rows before marking the record `established`. An interrupted binding update can resume if the same epoch and baseline are proven on reopen. A provisioning record with a missing or incomplete file requires recovery, as does an established installation with missing, corrupt, mismatched or unsupported data. The desktop harness controls the file, sidecars and binding under one process-local reservation and uses WAL with `synchronous=FULL`. [Node 22 SQLite open flags](https://github.com/nodejs/node/blob/v22.17.0/src/node_sqlite.cc#L655-L668) · [Node 24 SQLite open flags](https://github.com/nodejs/node/blob/v24.16.0/src/node_sqlite.cc#L868-L881)

## Journal and recovery

Players, X01, Classic and Standard Practice share the existing queued owner and coordinator. Preparation stores the versioned UTF-8 command bytes and epoch under a vacant-slot compare-and-set. The gameplay transaction verifies writer continuity, current owner, schema, epoch and the exact unsealed slot. Revision compare-and-set, receipt insertion and domain writes commit together. A separate guarded transaction sets the matching receipt's acknowledgement bit and seals the slot. Cleanup removes only the exact settled slot. Preparation, acknowledgement and cleanup leave gameplay revision unchanged. The slot pins both its own receipt and any competing receipt at the expected next revision.

An acknowledged duplicate reconciles the exact canonical receipt without dispatch. Recovery verifies the receipt interval and requires positive evidence of a vacant next revision and current workspace before an explicit retry. It reuses the original command identity, bytes, revision and timestamp. A matching receipt can settle acknowledgement while coherent restoration keeps gameplay locked. Fresh operational and history reads check authority and receipt continuity before publication. [Persistence contract](persistence.md)

## Verification

| Gate | Result |
| --- | --- |
| Full suite, Node 22.17.0 | 535/535 passed, 15.069 s test-runner duration |
| Full suite, Node 24.16.0 | 535/535 passed, 13.319 s test-runner duration |
| Coverage | All 498 baseline tests plus 37 milestone cases. Real file-backed tests cover interruption before and after initialization, preparation, gameplay COMMIT, acknowledgement and cleanup. Separate processes exit after durable preparation and gameplay COMMIT. Other cases cover failed rollback, unreadable recovery, journal corruption, pinned receipts, competing commands, expired input, and restoration of a Manual checkout, Classic winning Undo, and Standard pause and review. |
| TypeScript and Git | Both test compilations, `tsc --noEmit`, and Git whitespace checks passed. The first staging command used one incorrect path and was retried before the implementation commit. |
| Expo Web and bundle isolation | Export passed. Bundle SHA-256 `0da35b8cf7e4205a3e0fae977d478b239684c693b6a5f3c58de961276a98b5b5` matches the approved baseline. The bundle contains the AsyncStorage gameplay key and no fresh identity, pending journal, historical stage or Node SQLite markers. |
| Browser audits | Gameplay, fixtures, recommendations and Practice passed with zero page exceptions. An earlier DevTools run lost its connection. After a short-profile retry, gameplay and fixtures passed while the other two missed UI hit targets. Both remaining audits passed with a 1280 × 1100 Chrome window and device scale 1. Each completed all 16 layouts. |
| Retained evidence | All 12 original database, report and sidecar hashes matched before and after the desktop runs. Generated databases and test evidence are outside Git. |
| Primary checkout | HEAD remained `618d3835219f21afa4c64035b7ab88a29e98d322`. Its sole local change, `RootNavigator.tsx`, retained SHA-256 `EC3B065D3808059398ED443E9393E8D627107D34AFA9A3235994CB811DE323DD`. The milestone branch is local and the prior worktrees and recovery branches are preserved. |

### Desktop timings

Windows x64, Node SQLite, synthetic data. Startup and recovery are single wall-clock samples from the full suites. The four transaction columns average 12 player commands from BEGIN through COMMIT. Recovery includes existing-only open, verification, sealed-slot restoration and cleanup. The receipt scan is conservative and can repeat after journal writes invalidate continuity. These small-fixture timings leave larger receipt histories and native bridge cost to device measurement.

| Node | Provision | Clean reopen | Sealed recovery | Prepare | Gameplay commit | Acknowledge and seal | Cleanup |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 22.17.0 | 51.58 ms | 15.10 ms | 21.15 ms | 0.79 ms | 0.91 ms | 0.69 ms | 0.68 ms |
| 24.16.0 | 39.34 ms | 9.77 ms | 12.09 ms | 0.82 ms | 1.00 ms | 0.80 ms | 0.67 ms |

## Next review and implementation

Independent review is the next gate. After approval, the smallest next implementation is an isolated Android/iOS binding and owner harness. Prove durable path-and-epoch CAS, first-create and existing-only open semantics, single-writer control, paired SQLite/WAL backup and restore, and process loss at each journal boundary. Measure native durability and latency, then verify signed fresh installs and SQLite-to-SQLite upgrades. Gameplay integration through the startup and store paths requires separate approval.

Three places to study

- [Fresh database owner](../freshGameDatabase.ts) shows how the external binding authorizes creation and how a read-back establishes the same identity.
- [Same-file journal](../gameCommandJournal.ts) shows how exact bytes guard dispatch and how the seal and acknowledgement share a transaction.
- [Fresh persistence fault suite](../../../tests/freshGamePersistence.test.cjs) checks what survives process exit and verifies that acknowledgement and readiness can diverge.
