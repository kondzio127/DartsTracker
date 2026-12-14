# Native SQLite ownership and recovery harness · Milestone 2.6b.3

**Status** — Isolated harness implemented and verified with Node SQLite, TypeScript, Metro and Expo autolinking. Android and iOS native compilation and device execution are outstanding. Production startup and gameplay continue to use AsyncStorage. Historical migration, certification and activation remain deferred.

| Checkpoint | Identity |
| --- | --- |
| Approved desktop baseline | `7ce1dcf45a979a76f121ebcb2a57406f9898abed` on `review/milestone-2.6b.2` |
| Main harness implementation | `6d828a71c2813dc64f7f402020f541afb82310a5` |
| Local branch and worktree | `feat/milestone-2.6b.3` at `build/review-worktrees/milestone-2.6b.3` |

## Connection and installation ownership

The installed packages are Expo 58.1.1 and expo-sqlite 58.0.18, with SQLite 3.53.3 in the vendored header. Both native Expo implementations use a create-capable open. `useNewConnection` avoids connection reuse. It grants neither read-only access nor exclusive installation ownership. The disposable build host applies a version-checked source patch for SQLite read-only and existing-only writer modes. The harness requires a native capability marker before it opens any fixture. It bypasses Expo's create-capable path preparation and transaction helpers. [Expo SQLite API](https://docs.expo.dev/versions/latest/sdk/sqlite/) · [SQLite open flags](https://www.sqlite.org/c3ref/open.html)

The local Expo module uses an Android `FileChannel` lock and iOS `flock` on a stable app-private file. Each token is unique and the process retains the lock across JavaScript bridge reloads. Release follows confirmed connection closure. A failed close holds the lease until closure can be confirmed or the process exits. Backgrounding invalidates scoring input leases while dispatched commands can settle. Foregrounding reads recovery. Revocation rejects subsequent operations while the old token still holds the OS lock. The harness fence covers cooperating writers inside the app's private sandbox.

Explicit enrollment and a vacant synthetic namespace permit the first durable installation record. The record binds a logical path and random epoch. A persistent lock file also witnesses prior enrollment if the record goes missing. Provisioning creates the SQLite file exclusively. The shared owner commits migrations 001–006 and identity together and proves the untouched baseline before establishment. It checks existing database and WAL evidence, then verifies schema, identity, integrity and revision through a read-only connection before requesting a writer. A read-only WAL probe can create or update SQLite's transient SHM index. The writer rechecks authority and verifies foreign keys, WAL, `synchronous=FULL` and recursive triggers. Prepared bindings, BLOB values and affected-row results travel through one dedicated Expo connection. Migrations 001–006 are byte-identical to the baseline. [Shared runtime](../freshGameRuntime.ts) · [Native composition](../nativeFreshGameRuntime.ts) · [Read-only WAL behavior](https://www.sqlite.org/wal.html#read_only_databases)

## Revision evidence and restore policy

The external record lives beside the ownership lock, separately from SQLite and its journal. Record replacement writes and syncs a temporary file, renames it and syncs the directory under the lease. For a command starting at revision R, the owner durably records intent for the exact command ID and canonical content before issuing SQLite COMMIT. That COMMIT atomically advances revision to R+1 and writes the gameplay effect and receipt. The external floor advances after a confirmed COMMIT, before journal acknowledgement or cleanup. Each step has a separate durability boundary.

On reopen, a stable record requires exactly its recorded revision. An armed record may advance only when read-only verification proves R+1 with the matching unsealed pending command and unacknowledged canonical receipt. An armed record at R is ambiguous and keeps writes locked. This deliberately trades automatic recovery of a possible pre-COMMIT interruption for detection of a rollback after a possible commit. The Node test restored a coherent revision-0 database after revision 1 committed under the same epoch. The independent revision evidence refused it before requesting a writer. Missing or mismatched records and observable database/WAL inconsistencies also fail closed. Restoring the database, record and all other local evidence together can reproduce a consistent older state. No local check in this harness detects that case.

The supported restore operation is the launcher’s closed synthetic fixture rehearsal. Android places those fixtures in `noBackupFilesDir`. iOS marks only the synthetic Application Support directory as excluded from backup. The harness does not certify automatic cloud restore or device transfer. Production backup configuration and gameplay data are untouched. Android backup and device-transfer rules differ by transfer type and OS. iOS backup exclusion and device transfer still need validation on the supported devices. A future production policy needs an approved paired SQLite snapshot and installation-evidence restore procedure. [Android backup and transfer](https://developer.android.com/identity/data/autobackup) · [Apple iCloud backup guidance](https://developer.apple.com/documentation/foundation/optimizing-your-app-s-data-for-icloud-backup) · [Apple backup exclusion](https://developer.apple.com/documentation/foundation/urlresourcevalues/isexcludedfrombackup)

## Build and run

From the review worktree, prepare a disposable checkout with its own dependency tree. The script changes the entry only in that checkout and applies the harness patch to its local expo-sqlite. Use authorized application identifiers for the disposable host if Expo requests them. Obtain approval before assigning identifiers or changing signing. Expo Go does not contain the harness module.

```sh
git worktree add --detach ../darts-native-harness-host HEAD
cd ../darts-native-harness-host
npm ci
node native-harness/prepare.cjs --isolated-host
```

- **Android** — Set up the SDK and JDK supported by this Expo/RN version. Check `adb devices -l` for an authorized device or start an emulator. With an approved host identifier, run `npx expo run:android --device`. The preparation script selects a source build of expo-sqlite.
- **iOS** — On macOS with Xcode, CocoaPods and a simulator or authorized device, run `EXPO_USE_PRECOMPILED_MODULES=0 npx expo run:ios --device` using the approved host identifier and signing setup. The environment setting keeps the patched Expo SQLite source in the build.
- Run **Probe SQLite bridge** first. It reports the SQLite version and exercises bound Unicode and BLOB data, foreign keys, affected-row counts, transaction state, rollback and close. Use **Enroll or open** for each unused scenario name. Use **Open existing** after process restart. Open, save and foreground recovery show wall-clock timings.

| Scenario | Native controls and expected result |
| --- | --- |
| Basic lifecycle | Enroll `normal`, save a player, close and reopen at revision 1. While the first owner is open, **Attempt second owner** reports busy. Send the app to the background and back. Foreground recovery retains the same revision. |
| Untrusted established state | For separate enrolled namespaces, close and apply `missing`, `corrupt`, `mismatch`, `sidecar` or `record-missing`. Existing open refuses each fixture. The launcher has no auto-reset path. |
| Provisioning interruption | Arm **Hold for process termination** at `provision` or `initialization` and enroll a new namespace. Terminate at the durable message. A reservation without a complete database is refused. A completed schema can establish after recovery at revision 0. |
| Pending and lost responses | Arm `prepare`, `gameplay`, `floor`, `seal` or `cleanup` before saving. For a real process interruption, use **Hold**, then Android `adb shell am force-stop <approved-id>`, Xcode Stop or iOS simulator `xcrun simctl terminate booted <approved-id>`. Relaunch and reopen. At `prepare` use **Retry recorded command** once. Later phases reconcile the same committed revision. Repeat **Read recovery** and verify the revision remains stable. **Lose completion response** exercises the corresponding error without killing the process. |
| Unprovable commit and revocation | Hold at `intent` and terminate before SQLite COMMIT. Existing open stays locked. In a separate namespace use **Revoke at phase** at `prepare`, save, and confirm gameplay cannot dispatch. Close and reopen to explicitly recover the pending command. |
| Domain recovery | Enroll a fresh `scoring` namespace. Run **Run scoring checks**, then close, restart and use **Verify restored scoring**. It expects one 40-point Manual checkout visit, a restored Classic frame after winning Undo, and one Standard completed review with 20 attempts. |
| Same-epoch rollback | Enroll at revision 0, close, and apply `snapshot`. Reopen, save once, close, and apply `restore`. The fixture restores only the SQLite file. Independent revision evidence remains at 1 and the next open refuses revision 0. |

## Verification and handoff

| Gate | Result |
| --- | --- |
| Node 22.17.0 and 24.16.0 | 559/559 each, including all 546 baseline tests and 13 new cases. Test-runner durations 17.465 s and 16.233 s. Focused fresh/runtime suite 61/61 on Node 22. |
| Static native checks | TypeScript passed after fixing the launcher command types. The version-checked patch and isolated-host setup passed, including an idempotence check. Expo autolinking found the ownership module for Android and Apple. Metro bundled both native JavaScript entries. This Windows environment had no configured Android SDK, JDK, adb, Xcode or available native target. Kotlin/Swift compilation, native SQLite execution, process termination and device timings remain outstanding. |
| Web and production isolation | Export passed. JavaScript SHA-256 `0da35b8cf7e4205a3e0fae977d478b239684c693b6a5f3c58de961276a98b5b5` matches the approved production bundle. The gameplay AsyncStorage key is present. Native harness and journal markers are absent. |
| Browser audits | Gameplay, fixtures, recommendations and Practice passed with zero browser errors. Recommendations initially missed a control during `scrollIntoView` and passed in a standalone fresh-profile retry. Recommendations and Practice each covered 16 layouts. |
| Git and retained evidence | Whitespace checks passed after removing a trailing blank line from the draft report. Commit ancestry verified. All 12 retained hashes matched. Primary HEAD was `618d3835219f21afa4c64035b7ab88a29e98d322` with the sole local change `RootNavigator.tsx` at SHA-256 `EC3B065D3808059398ED443E9393E8D627107D34AFA9A3235994CB811DE323DD`. Existing worktrees and recovery branches were preserved. The milestone is locally committed. |

The smallest remaining task is to compile the isolated host with approved identifiers on both platforms and run the scenario matrix on native targets. Verify signed device upgrades, actual lock contention, termination at each durability boundary, storage and rollback failures, backup and transfer behavior, and open/save/recovery timings. Resolve the armed-at-old-revision availability trade-off and approve production restore policy before wiring gameplay.

- [Bridge adapter](../../../native-harness/bridge.ts) connects explicit SQLite open modes and faults to the dedicated owner.
- [Revision evidence](../nativeRevisionEvidence.ts) shows why the external intent precedes SQLite COMMIT and what reopening can prove.
- [Harness regression suite](../../../tests/nativeFreshGameHarness.test.cjs) exercises rollback, exact commit reconciliation and the real launcher scoring sequence on Node SQLite.
