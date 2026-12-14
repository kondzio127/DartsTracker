# Android SQLite gameplay integration · 2.6c.1

Development-only build on `feat/milestone-2.6c.1` in `build/review-worktrees/milestone-2.6c.1`. The clean handoff was `review/milestone-2.6b.4` at `b64fc3960044dea05dd4d129e23eced4722c1c50`, directly after `0ca28fc` (execution report) and `c07f19e` (native fixes).

## Run the retained debug build

The short-path build copy is `C:\dt261`. The x86_64 debug APK under `android/app/build/outputs/apk/debug/app-debug.apk` has SHA-256 `b78083e84d9486578f56eff0f39bdeda826b5eb694e1c7d0fc9d5e74ab68c239`. Use the matching Metro copy. The APK needs Metro at runtime.

To reproduce from this worktree, use Node 22.17.0, JDK 17 and the [reviewed Android SDK and CMake setup](native-sqlite-harness-independent-review.md). Use a new short directory starting with `dt261`. Skip the copy and compile block for the retained build.

```powershell
$hostDir = 'C:\dt261-rebuild'
New-Item -ItemType Directory -ErrorAction Stop $hostDir
Copy-Item package*.json,app.json,tsconfig.json,assets,src,native-harness,android-gameplay -Destination $hostDir -Recurse
Set-Location $hostDir
npm.cmd ci
node android-gameplay/prepare.cjs --android-debug
npx.cmd expo prebuild --platform android --no-install
Add-Content android/gradle.properties "`nexpo.android.cmakeObjectPathMax=240"
Set-Location android
.\gradlew.bat :app:assembleDebug -PreactNativeArchitectures=x86_64 --max-workers=4
Set-Location ..
```

Start `Medium_Phone_API_37.0`. In the build copy run `npx.cmd expo start --localhost --port 8081`. From a second shell in that copy with platform-tools on PATH run the following.

```powershell
adb -s emulator-5554 reverse tcp:8081 tcp:8081
adb -s emulator-5554 install -r android/app/build/outputs/apk/debug/app-debug.apk
adb -s emulator-5554 shell am start -W -n com.dartstracker.sqliteplay.dev/.MainActivity
```

Tap **Initialize SQLite** on first launch. Use a process restart for JS changes. The native writer lock survives bridge reload. Do not use Expo Go or the ordinary project's Metro server.

## Three files to study

1. [prepare.cjs](../../../android-gameplay/prepare.cjs) opts a separate copy into the Android entry, local ownership module and reviewed existing-only SQLite patch. Only that copy redirects Android screen imports of gameStore. The Android bundle contains the legacy key in migration 005's SQL constraint, with no gameStore hydration implementation. Ordinary Android, iOS and web still use the original AsyncStorage gameplay store. Theme and practice preferences remain separate.
2. [index.tsx](../../../android-gameplay/index.tsx) gates the existing navigator. The native probe checks the debuggable package and first-install directory. The lease owns `no_backup/darts-sqlite-harness-v1/gameplay/game.db` and the sibling owners/gameplay installation record inside the distinct app sandbox. The harness installation is separate. Missing evidence inside an existing namespace locks the app.
3. [controller.ts](../../../android-gameplay/controller.ts) owns one runtime and coordinator. Actions capture a displayed projection, current revision and repository context. Navigation invalidates gestures. A session-bound pause can finish on blur. Saving blocks duplicate dispatch and the controller outlives screens. Acknowledgement, cleanup and coherent restoration must all succeed before new input. A proven noncommit offers exact retry. **Check again** rechecks evidence without replaying an uncertain command. No reset, migration or storage fallback is offered.

The projection reads all three archives on restoration and refreshes affected histories on changes. Existing screens and calculators consume committed visits, sessions and attempts. Quick observations carry no inferred landing. Players retain the existing Hide/Show behavior and historical references. There is no permanent player deletion command in the approved repository or screen. Match deletion remains available.

## Synthetic Android 17 emulator evidence

- Created and selected Ada through the screens. Started Manual X01 at 50, scored 20 and undid it. Used the debug menu's one-shot **Hold after prepare** on Bull and **Hold after gameplay** on Confirm Checkout. Each hold pauses JS after a real SQLite COMMIT. After confirming each durable log line, sent `adb shell run-as com.dartstracker.sqliteplay.dev kill -9 <pid>` and verified PID replacement.
- PID 26322 → 27035 showed [explicit retry](android-gameplay-evidence/retry.png). One retry reached revision 5 and Resume showed [one pending Bull](android-gameplay-evidence/checkout.png). PID 27035 → 27219 reconciled checkout at revision 6 without redispatch. History had one completed leg. [Player Stats](android-gameplay-evidence/stats.png) showed one dart, 150.0 average and 1/1 checkout visits.
- [Classic](android-gameplay-evidence/classic.png) used maximum 2, Miss, Undo, two hits, winning Undo, another winning hit and Done. [Standard](android-gameplay-evidence/standard.png) used Quick, Undo, Grid S1 and Quick hits through 20, review and Done. [Practice History](android-gameplay-evidence/practice-history.png) showed both results. A copy of the stopped app's database and sidecars at revision 38 had 38 acknowledged receipts, zero pending, one X01 visit, one Classic session and one Standard session with 20 attempts.
- Back initially invalidated Standard's pause. After the fix, Back committed pause at 41. SIGKILL and restart restored 41, Resume committed 42 and displayed target 2, dart 2/3 with one recorded hit.
- Simulated storage faults with the app stopped by parking the synthetic database directory, supplying invalid bytes, then pairing the original database with a changed epoch. All three showed [locked recovery](android-gameplay-evidence/mismatch.png). The missing directory stayed empty, corrupt bytes remained and the epoch mismatch was refused. Restoring the original marker and tapping Check again opened revision 38. A separate empty namespace confirmed explicit enrollment on the final build.
- Individual debug observations in ms included fresh initialization 567, X01 dart 409, Undo 389, Classic hit 295, Standard hit 274, explicit retry 600 and committed checkout recovery 855. Cold Activity launches after the two X01 kills took 6418 and 6423 ms. These timings include debug overhead.

## Regression results and limits

| Gate | Result |
| --- | --- |
| Baseline and focused | Node 22.17.0 baseline 559/559. Native and scoreboard selection 29/29. New [adapter tests](../../../tests/androidGameplay.test.cjs) 4/4, including edits and hiding, bust, Automatic leg progression, match deletion, multiplayer, stale input, review Undo and recovery gates. Initial test fixture failures required canonical Windows paths and closing the owner before directory cleanup. |
| Full suites | Node 22.17.0 passed 563/563 in 30.085 s. Node 24.16.0 passed 563/563 in 22.258 s. No skips. Test compilation, tsc --noEmit and Git whitespace checks passed. |
| Native | Gradle initially failed to resolve the entry before the file was copied. The complete Android x86_64 debug build passed in 3m06s. Incremental rebuild with native first-install check passed in 15s. Early ADB form taps required retry after keyboard and layout changes. The emulator later exited before an additional repeat. On headless AVD restart, am start -W timed out during boot, then the Home screen and Metro confirmed successful restoration at revision 42. |
| Web | Production export passed. JS SHA-256 `94e7a01f2592937b9bd0262690dd8a18f64ca5c49bbbbcbeb1720ebf1675d31d`. Ordinary gameplay key present. Fresh identity, pending command, native ownership, Node SQLite and historical stage markers absent. Gameplay (12 matches), Fixtures, Recommendations and Practice all exited 0 with zero browser errors. Both viewport audits passed 16 combinations. Practice passed four sessions and 70/80/50. |
| Preservation | All 12 retained database, report, WAL and SHM hashes matched the v1/v2 and v3 review records. Migrations 001–006 unchanged. Primary HEAD `618d3835219f21afa4c64035b7ab88a29e98d322` retained only the original navigator modification, SHA-256 `EC3B065D3808059398ED443E9393E8D627107D34AFA9A3235994CB811DE323DD`. Other worktrees and recovery refs were left in place. |

The Android run sampled real interactions. Multiplayer, Automatic progression and additional scoring combinations have desktop coverage. Archive reads and coherent restoration costs at scale remain unmeasured on Android. The local installation witness cannot detect loss of the entire private namespace or paired rollback. Physical Android, power-loss behavior, signed physical-device upgrades, backup and transfer policy/testing, and native iOS remain open. Historical import and commercial activation are deferred. No production signing or ordinary identifier changes, push or merge.
