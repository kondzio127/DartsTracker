# Native SQLite harness independent review · Milestone 2.6b.4

The focused review was committed at `a27ff7608fa17a8dfc7112bd00d2670854337395`. Android tooling became available afterward. The Android follow-up compiled and installed the isolated debug app and passed the native bridge probe and recovery matrix on the Android 17 emulator. Physical Android device and iOS verification remain pending.

| Checkpoint | Identity |
| --- | --- |
| Reviewed implementation | `22a97a3de28a2be944ab4fd18b160d90d438f261` on `feat/milestone-2.6b.3` |
| Approved desktop ancestor | `7ce1dcf45a979a76f121ebcb2a57406f9898abed` on `review/milestone-2.6b.2` |
| Persistent local review | `review/milestone-2.6b.4` at `build/review-worktrees/milestone-2.6b.4` |

## Source review

| Area | Finding |
| --- | --- |
| Ownership and termination | Android retains a `FileChannel.tryLock()` lock and iOS retains a nonblocking exclusive `flock` on a stable app-private file. Process-wide registries reject a second local owner and keep ownership across bridge reloads. Revocation rejects subsequent lease operations while retaining the OS lock. The adapter releases only after SQLite close is confirmed. An unresolved close keeps the lease held. Process exit should release the kernel lock while preserving the enrollment witness. A crash after creating the witness and before installing the record leaves the scenario locked for inspection. |
| Competing writers and revocation | The queue serializes commands, and gameplay commits use `BEGIN IMMEDIATE`, verify continuity and recheck ownership after arming the external record. The fence assumes cooperating processes. The launcher rejects the second owner through the process-local registry, so this button alone cannot exercise kernel lock contention. The current revocation control is serialized with the launcher operation. Cross-process contention and revocation close to commit remain native verification gates. |
| Existing database and sidecars | The adapter checks regular single-link main, WAL and SHM entries, rejects observable incompatible sidecar layouts, and checks the nonempty WAL header. It probes in SQLite read-only mode, or immutable read-only mode when the WAL is absent under the lease. It proves schema, epoch, integrity and revision before requesting an existing-only writer, compares the main/WAL identity stamps across the probe and repeats database validation on the writer. A WAL probe can touch the transient SHM index. The stamps are continuity checks under the lease. They do not authenticate arbitrary file edits or defeat a writer that bypasses the fence. |
| Independent revision evidence | A separately synced installation record binds the logical path, epoch and revision. Record updates sync a temporary file, rename it and sync the parent directory. Gameplay records exact intent before SQLite COMMIT, and advances the external floor before seal or cleanup. Reopen accepts an armed next revision only with the matching pending BLOB and unacknowledged canonical receipt. An armed old revision is ambiguous and stays locked. A coherent same-epoch database rollback is refused while the evidence is intact. Rolling back the database and all its local evidence together remains outside this guarantee. |
| Connection and isolation | The prepared host patches Expo SQLite to use explicit open flags with no create flag on the existing paths. The bridge uses dedicated connections and explicit SQL transaction boundaries. On Android, fixtures live in `noBackupFilesDir/darts-sqlite-harness-v1`. On iOS, they live in the backup-excluded synthetic Application Support directory. The launcher requires a development build and the patched capability marker. A separate approved package or bundle identifier adds app-sandbox isolation. Production startup and gameplay still use AsyncStorage. |

The existing controls cover foreground recovery when the launcher is idle. They skip the automatic recovery call if the foreground event arrives during an action, so record that case separately and use **Read recovery** to inspect the settled result. A paired restore and device-transfer policy and availability after unprovable intent remain open before gameplay integration.

## Windows environment at the source-review checkpoint

| Check | Observed |
| --- | --- |
| Host and space | AMD64, Windows build 26300, with 702.35 GiB free on `C:`. |
| Android Studio and SDK | Studio was absent from standard locations and installed-app entries checked. The default SDK, common alternate roots and AVD directory were absent. `ANDROID_HOME` and `ANDROID_SDK_ROOT` were unset. API platform, Build-Tools, Platform-Tools, command-line tools, NDK, CMake and emulator packages were unavailable from the checked SDK locations. |
| JDK and Gradle | `java`, `javac` and `gradle` did not resolve, `JAVA_HOME` was unset, and the default user Gradle cache was absent. Node 22.17.0 was available. Expo prebuild supplies the Gradle wrapper in the disposable host. |
| ADB and targets | `adb`, `emulator` and `sdkmanager` did not resolve. PATH had no Android, JDK or Gradle entries. With ADB unavailable, attached or authorized Android targets could not be enumerated. |
| Virtualization | The Intel Core Ultra 7 165H supports VT-x and EPT. Windows blocked the system and firmware status queries. WHPX and emulator acceleration remain unverified. A USB device avoids this dependency. [Intel processor specifications](https://www.intel.com/content/www/us/en/products/sku/236851/intel-core-ultra-7-processor-165h-24m-cache-up-to-5-00-ghz/specifications.html) · [Android Emulator acceleration](https://developer.android.com/studio/run/emulator-acceleration) |

### Local Android setup

1. Install Android Studio with API 37 support and a JDK 17. In SDK Manager install **Android SDK Platform 37**, **Build-Tools 37.0.0**, **Platform-Tools**, **Command-line Tools (latest)**, **NDK (Side by side) 27.1.12297006**, and **CMake 3.22.1**. Accept the SDK package licences. These requirements use the locked Expo 58.1.1, React Native 0.88.1 and expo-sqlite 58.0.18. The generated host targets API 36 with minimum API 24. The installed React Native catalog pins AGP 9.2.1, the Expo template uses Gradle 9.4.1, and the Expo root plugin identifies CMake 3.22.1 as the default. The SQLite patch needs the native C++ source build. [Expo SDK 58 matrix](https://docs.expo.dev/versions/v58.0.0/) · [SDK 58 Gradle wrapper](https://raw.githubusercontent.com/expo/expo/sdk-58/templates/expo-template-bare-minimum/android/gradle/wrapper/gradle-wrapper.properties) · [AGP requirements](https://developer.android.com/build/releases/agp-9-2-0-release-notes) · [NDK and CMake](https://developer.android.com/studio/projects/install-ndk)
2. In a new PowerShell session set `ANDROID_HOME` to the SDK directory shown in Studio, usually `$env:LOCALAPPDATA\Android\Sdk`, and `JAVA_HOME` to the JDK 17 directory. Prepend the JDK's `bin`, the SDK's `platform-tools` and `cmdline-tools\latest\bin` to that session's PATH. Verify with `java -version`, `javac -version`, `sdkmanager.bat --list_installed` and `adb version`. For USB, enable USB debugging, accept the computer's RSA prompt and install the OEM Windows driver if needed. For an emulator, add **Android Emulator** and an **API 37 x86_64** system image, verify `emulator -accel-check`, and start the AVD in Device Manager. Use WHPX if emulator setup requires an approved Windows change. Confirm the selected target appears as `device` in `adb devices -l`. [SDK environment variables](https://developer.android.com/tools/variables) · [ADB setup](https://developer.android.com/tools/adb) · [WHPX setup](https://developer.android.com/studio/run/emulator-acceleration)
3. From the review worktree, choose a short writable path on `C:` with a basename beginning `darts-native-harness-host`. Create the disposable checkout and prepare it before prebuild. Set `expo.android.package` in **only** that checkout's `app.json` to an approved identifier distinct from gameplay installations. Verify the resolved package before installing. [Expo local builds](https://docs.expo.dev/guides/local-app-development/)

   ```powershell
   git worktree add --detach $dartsHarnessHost HEAD
   Set-Location -LiteralPath $dartsHarnessHost
   npm.cmd ci
   node native-harness/prepare.cjs --isolated-host
   # Set the approved harness package in this host's app.json before continuing.
   npx.cmd expo config --type public
   npx.cmd expo prebuild --platform android --no-install
   .\android\gradlew.bat --version
   npx.cmd expo run:android --device --variant debug
   ```

   On Windows, use a checkout close to the drive root. If SDK CMake 3.22.1's Ninja hits a 260-character object path, add `expo.android.cmakeObjectPathMax=240` to the disposable host's generated `android/gradle.properties` and retry. Both measures were needed on the development machine.

4. Keep Metro running for the debug app. Run **Probe SQLite bridge** before enrolling a scenario. Check SQLite version, foreign keys, Unicode and BLOB round trips, affected-row counts, transaction state, rollback and close. Log the selected ADB target, model, Android release and API from `adb shell getprop`, debug variant, package ID, SQLite version, scenario and phase, observed revision and result, and the launcher timings for open, save and foreground recovery.

### Android scenario evidence to collect

Use a new synthetic scenario name for each destructive fixture and interruption phase. Verify reopen with **Open existing**.

| Scenario | Expected observation |
| --- | --- |
| Fresh and restart | Enroll, save once, close, restart and reopen at revision 1. Also exercise holds at `provision` and `initialization`. An incomplete reservation refuses reopen. A complete schema can establish at revision 0. |
| Established restore | At a known saved revision, close, take **snapshot**, apply **restore** at the same external revision and reopen. Verify the previously saved state. A later rollback case deliberately advances the floor before restoring. |
| Refusals | On separate closed fixtures apply `missing`, `corrupt`, `mismatch`, `sidecar` and `record-missing`. Reopen must refuse. |
| Contention and revocation | While open, **Attempt second owner** must report busy. Separately exercise the same platform lock from a second process sharing the synthetic namespace and record busy before owner exit and acquisition after exit. Revoke at `prepare`, verify the old owner cannot dispatch the mutation, then close and explicitly recover the pending command. |
| Pending plus process death | Hold at `prepare`, terminate the live process, relaunch and retry the recorded command once. Verify exactly one mutation. Hold at `intent` in a separate scenario. If SQLite stays at the old revision, reopening must keep writes locked. |
| Lost acknowledgement | Hold at `gameplay` and terminate before the floor update. Reopen must prove the exact receipt and settle one committed revision. Separately use **Lose completion response** at `gameplay` and `floor` to exercise the injected error. |
| Seal and cleanup | Terminate at the durable `seal` and `cleanup` messages in separate runs. Verify repeated recovery keeps the same revision and leaves no duplicate mutation. |
| Same-epoch rollback | Snapshot revision 0, advance to revision 1, close, restore the old database only, and verify refusal with the independent floor still at 1. |
| Foreground and background | Background and foreground an open idle owner, record recovery time and verify the revision. Repeat around a dispatched command and inspect the settled state. |
| Scoring restoration | Run **Run scoring checks**, then reopen after restart and use **Verify restored scoring**. Check the X01 Manual checkout's 40-point visit, the Classic frame after winning Undo, and the Standard review with 20 attempts. |

For direct process-death evidence, wait for the durable hold message and capture `adb shell pidof <approved-harness-package>`. Where the debug device allows it, use `adb shell run-as <approved-harness-package> kill -9 <recorded-pid>`. Confirm that PID exits and relaunch into a new PID. Record `adb shell am force-stop <approved-harness-package>` separately as a forced application stop. **Lose completion response** keeps the process alive and injects an error. Each method has a different scope, and none supplies power-loss evidence. [ADB shell commands](https://developer.android.com/tools/adb)

## iOS gate

Use a Mac with a macOS version supported by Xcode 26.4 or newer, Xcode command-line tools, CocoaPods and an installed iOS Simulator runtime. Prepare the same isolated host on macOS, set an approved `expo.ios.bundleIdentifier` in that checkout, and build using `EXPO_USE_PRECOMPILED_MODULES=0 npx expo run:ios --device` so the patched SQLite pod builds from source. For a physical device, use iOS 16.4 or newer, pair and trust it, enable Developer Mode and configure the authorized Xcode signing team and provisioning for the harness ID. An Apple Account can be used for local device testing under Xcode's personal-team rules where applicable. Signed device operation, lock and process restart behavior, storage and backup behavior, and the recovery matrix remain required for iOS gameplay or release approval. [Expo SDK 58 matrix](https://docs.expo.dev/versions/v58.0.0/) · [Xcode compatibility](https://developer.apple.com/support/xcode/) · [Apple device and signing setup](https://developer.apple.com/documentation/Xcode/running-your-app-on-simulated-or-physical-devices) · [Developer Mode](https://docs.expo.dev/guides/ios-developer-mode/)

## Regression and preservation evidence

- At `a27ff76`, Node 22.17.0 passed **61/61** focused tests from `freshGamePersistence.test.cjs` and `nativeFreshGameHarness.test.cjs`. They execute file-backed desktop SQLite with a simulated platform lease, evidence store and fault callbacks. The patch test checks the installed Expo source replacements. The prior milestone recorded 559/559 on Node 22.17.0 and 24.16.0, plus successful Android/iOS Metro bundling and Expo autolinking. The Android follow-up makes harness-specific changes. The shared runtime and existing tests were left as verified.
- TypeScript test compilation, `tsc --noEmit`, ancestry and whitespace checks passed. Migrations 001–006, production entry files and root manifests match the approved desktop checkpoint. The retained web export matches its reported SHA-256 `0da35b8cf7e4205a3e0fae977d478b239684c693b6a5f3c58de961276a98b5b5`. Full suites and browser audits were outside this documentation-only pass.
- All 12 retained database, report, WAL and SHM SHA-256 values matched by reading the original files. The primary checkout stayed at `618d3835219f21afa4c64035b7ab88a29e98d322` with only `src/navigation/RootNavigator.tsx` modified at SHA-256 `EC3B065D3808059398ED443E9393E8D627107D34AFA9A3235994CB811DE323DD`. Existing worktrees and recovery branches were preserved. [V1 and V2 hashes](historical-reconciliation-independent-review.md#evidence-at-the-review-checkpoint) · [V3 hashes](historical-importer-corrections.md#retained-mixed-v3-candidate)

## Android execution follow-up · 14 December 2026

| Item | Verified configuration |
| --- | --- |
| Build inputs | Review checkpoint `a27ff76` and Android fixes at `c07f19e4b3facc87a0a607baf26f417ac50af7bc`. Locked Expo 58.1.1, React Native 0.88.1 and expo-sqlite 58.0.18. |
| Windows tooling | Temurin JDK and javac 17.0.21.1, Gradle 9.4.1, AGP 9.2.1, command-line tools 24.0, SDK Platform 37.0 revision 2, Build-Tools 37.0.0, NDK 27.1.12297006, CMake 3.22.1 and Platform-Tools 37.0.3. Set `JAVA_HOME`, `ANDROID_HOME` and PATH in the build session. ADB reported WHPX-backed emulator `emulator-5554` as authorized. |
| Debug app | `C:\darts-native-harness-host-m264`, `com.dartstracker.sqliteharness.m264`, `x86_64`, min API 24, target 36 and compile 37. Built patched Expo SQLite from source with the dedicated harness entry. Metro served that entry on port 8096. The install used the debug signing configuration. |
| Emulator | AVD `Medium_Phone_API_37.0`, model `sdk_gphone64_x86_64`, Android 17, API 37, build `CE2A.260420.051.A2` (incremental `16418371`). Android 17 local-network permission was granted only to the disposable debug package after Metro could not connect at `10.0.2.2:8096`. |
| APK | `app-debug.apk`, SHA-256 `EC95CAF0303348A775AB0168B7EEF8329726B88BA5B8E2D76DD524B0E2146FA4`. The first successful native build took 1m 31s. The final incremental rebuild took 11s. |

Expo SDK 58 rejected the local ownership module without a Gradle project version. The Android module now declares `1.0.0`, matching its podspec. The public Android SDK also rejected `OsConstants.O_DIRECTORY`. Directory sync now opens without following a symlink, checks the descriptor with `fstat` and `S_ISDIR`, and calls `fsync` before closing. The APK build is the regression check for those compile failures.

The initial bridge probe passed, but enrollment left an empty reserved file. An Android-only diagnostic reported the extended SQLite code 1550 (`SQLITE_CANTOPEN_SYMLINK`) on the writer open. The ownership module now canonicalizes the trusted Android app-directory prefix. The database and scenario paths still go through SQLite's no-follow handling. The rebuilt app enrolled a fresh fixture, saved revision 1 and restored it after process death. The initial failed fixture was retained with its provisioning record.

**Probe SQLite bridge** passed first, reporting native SQLite **3.53.3**. This exercised prepared Unicode and BLOB round trips, foreign-key enforcement, affected-row counts, transaction state, rollback and close through the Android bridge.

| Scenario | Observed on Android |
| --- | --- |
| Fresh, normal save and restart | Enrolled at revision 0, saved revision 1, closed, sent SIGKILL to PID 8855 and reopened as PID 9231 at revision 1. Read-back of a copy of the closed device database showed one player, one acknowledged receipt and zero pending commands. |
| Established restore | Replaced the closed file with its revision-1 snapshot while the independent floor remained at 1. The app reopened at revision 1. Read-back showed the original player and exactly one acknowledged receipt. |
| Ownership | The in-process second owner was refused. A separate Android VM used Java `FileChannel.tryLock()` on the same synthetic gate and returned busy while PID 9231 held it. It acquired the lock after SIGKILL while the app PID was absent. The new app process reopened at revision 0. |
| Revocation | Revoking immediately after durable prepare locked writes at revision 0. Close and reopen left the command pending. Explicit retry committed revision 1. Subsequent recovery was idle, and a copied device database contained one player, one acknowledged receipt and zero pending commands. |
| Process death after prepare | Sent SIGKILL to PID 10402 at the durable prepare message and relaunched as PID 11665. Recovery returned retryable with writes locked. The unpublished UI revision was `-1` and the on-device independent floor was 0 with no intent. Retrying once yielded revision 1, one player, one acknowledged receipt and zero pending commands. |
| Process death after gameplay COMMIT | Sent SIGKILL to PID 11665 before the external floor update and relaunched as PID 12428. Reopen reconciled the committed command at revision 1. Repeat recovery was idle. The on-device floor advanced to 1, and the copied database showed one player, one acknowledged receipt and zero pending commands. |
| Interrupted journal seal and cleanup | Sent SIGKILL after the durable seal (PID 12428) and cleanup (PID 13070) in separate fixtures. The sealed slot reconciled as committed and the cleaned slot reopened idle. Both settled at revision 1 with one player, one acknowledged receipt and zero pending commands. |
| Same-epoch rollback | Restored the revision-0 snapshot after advancing the floor to 1. The app refused the open with a mismatch against independent installation evidence. The record still showed revision 1. The refused database and the snapshot had the same on-device SHA-256. |
| Untrusted established state | The launcher refused each separate fixture. The failures identified a missing established database, SQLite error 26 for the corrupt file, a mismatched installation epoch, an inconsistent sidecar layout, and a missing independent installation record. |
| Interrupted independent evidence | SIGKILL at durable intent before SQLite COMMIT left the old revision and reopen refused with `Armed SQLite commit has no provable outcome`. In a separate run, SIGKILL after the durable floor update reopened at committed revision 1, then recovered to idle with one player, one acknowledged receipt and zero pending commands. |
| Interrupted provisioning | SIGKILL after the provisioning record and before database creation left the fixture locked on reopen. SIGKILL after initialization COMMIT in a separate fixture let the completed schema establish and recover at revision 0. |
| Injected lost completion responses | With the process alive, injected lost responses after gameplay COMMIT and after the floor update both reconciled to revision 1. Repeat recovery was idle. Each closed device database had one player, one acknowledged receipt and zero pending commands. |
| Background and foreground | Returning to the open idle fixture recovered revision 1. In a second fixture, sending Home immediately after dispatching Save and then returning recovered the same committed revision. A copied device database confirmed one mutation and a settled journal. |
| Scoring restoration | After restart, reopened at revision 28 and verified the X01 Manual checkout's 40-point visit, Classic frame after winning Undo, and the Standard completed review with 20 attempts. |
| Symlinked synthetic directory | After the app-directory path fix, the immutable reader still refused an established fixture whose scenario directory was replaced with a symlink. SQLite returned extended code 1550. |

The interruption tests sent SIGKILL to the live debug process through `adb shell run-as` after the launcher displayed the durable boundary. ADB verified the old PID exited and recorded the replacement PID. The separate lost-response tests kept the process alive. The tests provide emulator process-death evidence. Power-loss, signed upgrade, physical-device storage behavior and backup/transfer behavior remain separate gates.

In the basic emulator run, ADB reported 5,750 ms for the cold Activity launch after SIGKILL. The launcher reported 476.9 ms for initial open and recovery, 391.0 ms for the save, 360.5 ms for reopening at revision 1, and 439.7 ms for foreground recovery. Reopen after process death between gameplay COMMIT and floor update took 459.1 ms. These are individual debug observations.

The follow-up passed all 13 focused native-harness desktop tests on Node 22.17.0 and compiled the TypeScript test program. The Android build and emulator runs exercised the corrected ownership and SQLite open paths. Verified the primary HEAD and navigator SHA-256, migrations 001–006, the production entry files and all 12 retained artifact hashes again. Production gameplay still uses AsyncStorage.

Local evidence is under the primary checkout's ignored `build/` directory in `milestone-2.6b.4-android-build-final.log`, `milestone-2.6b.4-device-evidence.log` and `milestone-2.6b.4-cross-process.log`. The device log includes the first writer refusal and early UI automation attempts as well as the completed device results.

## Milestone 2.6c · Android development integration

The completed Android emulator verification is sufficient to begin development-only Android gameplay integration. The product owner has an iPhone and no physical Android device, so the emulator remains the target for development acceptance. The verified harness at `c07f19e` and the execution evidence at `0ca28fc` are the baseline.

1. **Add an opt-in Android debug entry.** Give the disposable build a distinct app identifier and app-private gameplay database and installation record. Start one instance of the reviewed native SQLite runtime before mounting the real DartsTracker navigator. Reuse the app's loading and retry flow. Keep the AsyncStorage gameplay adapter out of this entry and its imports, including hydration. Leave the default entry, iOS, web and non-gameplay preferences as they are.
2. **Connect existing gameplay through one adapter.** Map current gameplay selectors and actions to the coordinator's verified snapshots and explicit command outcomes. Route player, X01, Classic and Standard mutations through the same owner and journal. Supply history and statistics from the SQLite read paths. Preserve input leases and make successful UI updates follow durable acknowledgement. Reuse migrations 001–006, installation identity, revision evidence and the existing pending-command and receipt recovery.
3. **Verify the actual app on the emulator.** Exercise first launch, representative play and Undo, history and statistics, background and foreground, and restart. Use focused interruption tests at prepare and gameplay COMMIT and verify one durable outcome. Check that an established database failure locks gameplay writes, preserves evidence and only offers recovery against the same SQLite installation. Automatic AsyncStorage fallback, replacement database creation and historical migration are out of scope.

Commercial Android approval still requires physical Android verification, same-identifier signed upgrades on physical devices, and backup and transfer testing with an approved restore policy. Commercial iOS approval requires separate native verification, including signed physical-device upgrades and backup and transfer testing. Those checks can be scheduled when authorized devices are available. This milestone proposes the Android development work. Gameplay integration has yet to begin.
