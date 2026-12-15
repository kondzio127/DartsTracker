# Android SQLite gameplay acceptance · 2.6c.2

Reviewed implementation `c387718ab2cdc53456566919f3dc8f816933dad3` against the approved integration handoff `b64fc3960044dea05dd4d129e23eced4722c1c50`. The tested code checkpoint is `2cd497aafc4a0ce6d76ef884166ed08b06fe0db6` on `review/milestone-2.6c.2`.

**Approve the development-only Android SQLite baseline.** Close the dedicated persistence development phase and proceed to Milestone 2.7, Settings and Data Management. The commercial release requirements remain open.

## Findings and corrections

- The development entry creates one controller, one native writer lease and one SQLite coordinator. The navigator consumes one verified projection. Commands capture the displayed revision and repository context, and navigation invalidates scoring leases. The controller outlives the screens and waits for acknowledgement, pending cleanup and coherent restoration before admitting another input. Explicit retry applies only to a proven noncommit. **Check again** observes durable evidence. The failure path locks writes.
- Standard Practice could miss its blur pause while a dart was saving. The correction waits for the dispatched operation to settle and captures a new pause command only for the same unfinished session. A real desktop SQLite regression holds a dispatched record at this boundary, verifies the stale projection and duplicate rejection, then verifies one attempt and a paused session after restart.
- The debug entry now displays **Saving. Input paused.** over the scoring surface and prevents touch and accessibility activation underneath. The next dart must be entered after the committed score appears. The controller deliberately does not queue scoring gestures across potentially different turns, targets or workspaces.
- The first overlay implementation exposed a Fabric native parent insertion error after a successful Manual checkout. Keeping both parent views materialized across saving-state changes resolved it on a fresh Metro graph. Navigation and native-header experiments did not resolve the error and were discarded. On the corrected build the same checkout reached Match Summary with Ada's win and one completed leg at revision 79.
- Standard Practice skips full archive reads for ordinary attempts, first start and Done. Completion, winning Undo, abandonment and replacement of unfinished practice can change archive membership. A regression test counts those reads through first start, 20 attempts, completion and Done. Recovery reloads all three archives. X01 still refreshes its archive on match or leg changes and deletion. Player edits and Hide/Show leave archived IDs intact and publish refreshed player data.
- The generated Metro resolver checks the resolved file path, covering aliases and explicit extensions that resolve to the legacy store. The Android debug source map contained `android-gameplay/store.ts` and omitted `src/store/gameStore.ts`. The normal app entry and manifests continue to use the original AsyncStorage store. Theme and Practice preferences remain independent. The alternate entry checks Android and development mode and the native probe checks the distinct debuggable package.

## Emulator and responsiveness

- On the x86_64 API 37 emulator, restored the synthetic revision-42 namespace from a review copy. Added a second synthetic player and started two-player Automatic X01 at 50 in best-of-three. Ada's Bull advanced to leg 2 and gave the opening turn to BenReview.
- For BenReview's leg-2 checkout, SIGKILL after the prepare commit changed PID 6290 to 7335. One explicit retry committed revision 48 and advanced to leg 3. SIGKILL after the gameplay commit for Ada's final Bull changed PID 7335 to 7492. Startup reconciled revision 49 without offering retry. The History card showed Ada winning a three-leg match. The copied SQLite database contained three visits for that match and zero pending commands.
- Manual X01 at 50 showed a pending bust after T20 and cleared it with Undo. Direct and Precision each produced one pending Bull and were undone. Assisted opened its explicit bull chooser. Selecting 50 left a pending checkout with zero visits for the active match. A process restart restored the pending checkout, and Confirm Checkout committed once at revision 58.
- Classic at maximum 2 reached its Summary, used **Undo winning dart** to restore Target 2 with one dart recorded, won again and returned Home with **Done**.
- Standard multiplayer opened with Ada. Quick hit, Grid S2 and a third Quick hit rotated the turn to BenReviewX. Back paused the same session after the third attempt committed. Resume showed BenReviewX at Target 1, dart 1/3, with all three attempts. The dart operations reconciled in 292–470 ms and released input in 366–610 ms. Pause and Resume were separate durable commands. The next 35 taps, spaced about one second apart, committed one attempt each and opened the results review at revision 129. Winning Undo restored Ada at Target 20, dart 2/3. One replacement hit restored the result, and Done showed two completed Standard sessions out of three ended.
- Renamed BenReview to BenReviewX, hid and showed the player, and verified the archive still displayed both original participants under their current names. Exited a new 501 match and deleted it from the Abandoned filter. The X01 card disappeared at revision 135 and the abandoned Standard card remained. Ada's Player Stats showed 10 completed matches, 11 leg wins, a 150.0 average and 11/11 checkout visits after deletion.
- The SQLite copy at revision 57 had 57 acknowledged receipts and zero pending commands. Quick observations had null source and landing fields. Keypad observations carried their supported score or segment and no board point. The X01 keypad darts had null intention. Board markers are based on an actual board selection, with no synthetic marker on keypad entry.
- The final stopped database had 135 acknowledged receipts, zero pending commands, 10 completed X01 matches, two Classic results and three Standard results. The first sidecar copy exceeded the host buffer. The copy passed with a larger buffer. Home, History and Player Stats rendered against that synthetic archive. Restart restored revision 135 in 1,262 ms from the controller's open request, including 1,030 ms through reconciliation. This sample measures a small debug archive on the emulator.
- In Standard Practice, three rapid Grid S2 taps added one attempt at revision 43 and advanced the target once. The accepted operation reconciled in 359 ms and the controller was ready at 436 ms. Back during a subsequent score invalidated the gesture before dispatch, at 214 ms with the revision unchanged. The deferred pause then committed at revision 44, taking 361 ms to reconcile and 472 ms to release input. The dispatched-dart case has regression coverage.
- The central saving message was visible while the debug preparation hold was active. Visual presentation begins on the saving render, reconciliation follows durable journal acknowledgement and cleanup, and input resumes after coherent history and projection publication. The timings are controller observations. Touch-to-first-frame and release-build latency were outside the measurement, and native debug and emulator overhead are included.

## Regression checkpoint

| Gate | Actual result |
| --- | --- |
| Focused and TypeScript | 6/6 Android adapter tests passed in 1.208 s. Test compilation, `tsc --noEmit` and Git whitespace checks passed. |
| Full suites | Node 22.17.0 passed 565/565 in 25.385 s. Node 24.16.0 passed 565/565 in 20.081 s. Zero failures and skips. Both include all 563 baseline tests. |
| Android | Fresh x86_64 debug build passed in 4m 58s. APK SHA-256 `FADC4E34914422BDC6364FA5A44CFFECA4145BC424480B865648CAC0EC2D6488`. The first prebuild command stopped when PowerShell treated Expo's system UI warning as an error. A rerun with standard native command handling completed. The emulator initially reached the previous Metro server via its default host. Selecting the review server explicitly resolved it. The final JS change was verified on a fresh Metro graph with the same native APK. |
| Production web | Export passed. JS SHA-256 `94e7a01f2592937b9bd0262690dd8a18f64ca5c49bbbbcbeb1720ebf1675d31d` matches 2.6c.1. The legacy gameplay key was present. Native ownership, debug hold, pending command, historical staging and Node SQLite markers were absent. |
| Browser audits | Initial sandboxed Chrome profiles disconnected before the audits. Fresh isolated profiles passed Gameplay (12 matches), Fixtures, Recommendations and Practice with zero browser errors. Recommendations and Practice each passed 16 viewport/theme combinations, and Practice passed four sessions and the 70/80/50 example. |
| Preservation | All 12 original database, report, WAL and SHM hashes matched the v1/v2 and v3 review records. Migrations 001–006 and production entry files are byte-identical to the handoff. The retained `C:\dt261` APK hash matched 2.6c.1. Reinstalled that APK and restored the emulator's prior namespace at revision 42. The primary checkout remains `618d3835219f21afa4c64035b7ab88a29e98d322`, with only its original navigator change at SHA-256 `EC3B065D3808059398ED443E9393E8D627107D34AFA9A3235994CB811DE323DD`. |

## Reproduce the development build

Use Node 22.17.0, JDK 17 and the Android SDK/CMake setup in the [2.6c.1 build instructions](android-sqlite-gameplay-integration.md#run-the-retained-debug-build). Run from the review checkout with `JAVA_HOME` and `ANDROID_HOME` set.

The reviewed APK and matching source copy are in `C:\dt261-review`. To reuse them, start Metro in that directory and use the launch block below.

```powershell
$reviewHost = 'C:\dt261-review-rebuild'
New-Item -ItemType Directory -ErrorAction Stop $reviewHost
Copy-Item package*.json,app.json,tsconfig.json,assets,src,native-harness,android-gameplay -Destination $reviewHost -Recurse
Set-Location $reviewHost
npm.cmd ci
node android-gameplay/prepare.cjs --android-debug
npx.cmd expo prebuild --platform android --no-install
Add-Content android/gradle.properties "`nexpo.android.cmakeObjectPathMax=240"
Set-Location android
.\gradlew.bat :app:assembleDebug -PreactNativeArchitectures=x86_64 --max-workers=4
Set-Location ..
npx.cmd expo start --localhost --port 8082
```

Start `Medium_Phone_API_37.0`. In a second shell in the build copy, with adb on PATH, install and launch.

```powershell
adb -s emulator-5554 reverse tcp:8081 tcp:8082
adb -s emulator-5554 install -r android/app/build/outputs/apk/debug/app-debug.apk
adb -s emulator-5554 shell am start -n com.dartstracker.sqliteplay.dev/.MainActivity
```

If the emulator uses its default `10.0.2.2:8081` bundle address, open the React Native Dev Menu and set **Change Bundle Location** to `127.0.0.1:8081` for the reverse mapping above. Restart the app process after changing the bundle location or JavaScript. Choose **Initialize SQLite** on a fresh installation. The APK requires its matching Metro copy.

Physical Android, power-loss behavior, signed physical-device upgrades, backup and transfer policy and testing, release performance and native iOS remain commercial gates. The local installation witness cannot detect whole-namespace loss or paired rollback. Historical import and commercial activation remain deferred.
