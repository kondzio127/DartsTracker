# Milestone 2.7 | Settings and Data Management

21 December 2026. Ready for personal UAT and independent review. Changes are uncommitted on `feat/milestone-2.7` in `build/review-worktrees/milestone-2.7`. HEAD equals the verified origin/feat/sqlite-repositories checkpoint `be3f11b8a0706f4bf6ebc9488b3efaee26083e79`, descended from 294509c.

## Try it

1. Open Settings from Home. Select a theme, 301, best of five, Manual, Dartboard, Assisted and Guide on. Restart. Check the theme and selected values.
2. Start a new game, overriding 301 to 501. Check the board and guide. Go Home and change settings. Resume and check scores, match format and confirmation policy. Input controls are screen preferences and can be changed during play.
3. Open Practice Preferences from Settings or Practice Arena. Set Grid or Quick and check a fresh Standard setup. Classic continues to offer Hit and Miss.
4. In Data management, compare the totals with History. Export and inspect the JSON. Use a test profile when sharing. Cancel reset once, then confirm and verify players, scores and history remain intact.

## Screenshots

| Android API 37 | Android data overview |
| --- | --- |
| [![Settings](settings-evidence/Android.png)](settings-evidence/Android.png) | [![Local history](settings-evidence/AndroidData.png)](settings-evidence/AndroidData.png) |

| Neon Arena 320 x 640 | Clubhouse Paper 412 x 914 | Precision Lab 360 x 780 | Tournament Broadcast 390 x 844 |
| --- | --- | --- | --- |
| [![Compact](settings-evidence/Neon.png)](settings-evidence/Neon.png) | [![Light](settings-evidence/Clubhouse.png)](settings-evidence/Clubhouse.png) | [![Precision](settings-evidence/Precision.png)](settings-evidence/Precision.png) | [![Broadcast](settings-evidence/Tournament.png)](settings-evidence/Tournament.png) |

The second row uses production web with mobile emulation. [Web data and reset](settings-evidence/Data.png).

## Preference audit and behaviour

- Home previously hosted ThemePicker. Settings now owns that control. The four themes still use the existing independent Zustand/AsyncStorage key `darts-tracker-theme-v1`. Changes apply immediately. About reads the Expo version from app.json.
- Practice already persisted Quick, Grid or Dartboard, interaction mode and highlighting under `darts-tracker-practice-preferences-v1`. Both entry points open the same screen. Standard retains its existing session overrides. Classic has fixed binary input. No speculative game options were added.
- New Game formerly initialised 501, single leg and Automatic in local state. Scoreboard started with keypad, Direct and guide off unless given explicit correction parameters. The new `darts-tracker-x01-defaults-v1` stores those six preferences independently at version 1. Invalid fields fall back individually. Presets are 301/501/701 and 1/3/5/7/9 legs. Custom values stay available in New Game.
- New Game copies defaults at setup. Rules belong to the match and scoring view options pass to the new scoreboard. Changes in play do not write back. Resume retains the baseline screen behaviour of keypad, Direct and guide off on a fresh route. Immediate checkout correction carries the explicit view. No active or historical match is rewritten.
- Reset requires inline confirmation. It writes only the three preference stores. Defaults are Neon Arena, the original X01 settings and Grid, Direct, highlighting on for practice. Writes are independent. Storage failure can leave a partial reset and Settings reports failed preference writes. No schema or controller changes.
- The existing gameplay stores provided history and recovery, with no customer export. The overview uses the current screen projection and memoizes the counts. Legs count only completed matches. Standard history includes abandoned sessions. Unreadable practice is unavailable and blocks export.

## Export and limitations for owner review

The v1 analysis export includes visible and hidden players, completed and abandoned X01 history, Classic results and concluded Standard sessions. Active and paused play is explicitly excluded. It preserves public identifiers, roster, timestamps, rules, visits, balances, bust and checkout flags, results, Standard targets and observations. It exports the app's available evidence. Legacy segments can be inferred and reported hits are distinct from observed landings. It does not supply raw SQLite evidence beyond the screen projection or calculate new statistics. No receipts, undo stacks, paths, journals or ownership information are exported.

Ordinary export verifies the saved envelope against the current projection behind the serialized writer and checks hydration, confirmation lock and state identity. The opted-in Android adapter reads a ready projection only with zero pending operations. An unavailable snapshot asks the player to resolve saves and retry. Export never writes gameplay.

Web downloads a dated JSON file. Native uses React Native Share for JSON text, with a conservative 100,000 UTF-16 code unit limit. Larger histories are refused intact. Receiving apps can truncate messages. Review this limit and the concluded-history scope before wider release. Native file attachments, CSV, backup, restore, import, transfer, permanent deletion and sync are outside this delivery. No commercial SQLite activation or migration changes.

## Verification

| Check | Result |
| --- | --- |
| Node 22.17.0 and 24.16.0 | 632/632 on each, zero skipped. Logs in build/v22.17.0.log and build/v24.16.0.log |
| TypeScript | Full no-emit and engine test compilation passed on both |
| Git | Whitespace check passed. No staging, commit or publication |
| Production web | build/web-final JS SHA-256 92281DAB482CFF6092496C79BB61E324E3EC7EFA7DBC9173524D45E312C8A37A |
| Bundle isolation | Ordinary key and Settings present. SQLite gameplay, native ownership, pending_commands, Node SQLite, hold and Android snapshot markers absent |
| Gameplay and fixtures | All 12 gameplay scenarios and fixtures passed |
| Recommendations | 16 viewport/theme pairs and gameplay parity passed |
| Practice | Four sessions, 70/80/50 and 16 viewport/theme pairs passed. Audit navigates through Settings to select themes |
| Focused Chrome | Four theme captures, persistent defaults, score override, best of five, Manual, visible board and guide, active game unchanged after reset, JSON payload and completed 526-byte test download |
| Android | API 37 opened at revision 628, zero pending. Settings, current theme, counts, scrolling and native chooser verified. Chooser dismissed without sending |

All four established browser reports had zero browser errors. Paths are recorded under build in the corresponding .path files. The six added tests cover validation, compatibility, restart, overrides, reset, error handling, unavailable data, export content, pending SQLite input and revision stability. Scoring remained functional in the gameplay audit and queue tests. No new latency benchmark was performed.

The emulator initially had no activity service. A cold boot without loading its snapshot restored Android. Personal game.db, WAL and RKStorage hashes matched before and after verification. No scoring or preference writes were attempted on that profile. Android scoring responsiveness, native iOS, receiving apps and physical devices were not separately exercised. Existing hosts and APKs were retained. The executable contained Share gameplay JSON, readCommittedGameplay, the X01 key and undo-checkout. Its source map matched Settings, New Game, X01 preferences, export, Android store and snapshot helper and excluded the ordinary game store.

## Android launch

The installed development app uses the existing resolver in a separate prepared host. Metro uses port 8097. If the emulator and server are already running, use only the last block. For a cold start, run these blocks in separate PowerShell terminals as needed.

```powershell
Start-Process "$env:LOCALAPPDATA\Android\Sdk\emulator\emulator.exe" -ArgumentList '-avd','Medium_Phone_API_37.0','-no-snapshot-load'
```

```powershell
Set-Location "$env:TEMP\dt27-metro"
$env:CI='1'
$env:EXPO_OFFLINE='1'
& "$env:TEMP\DartsTracker-background-node24\node.exe" node_modules/expo/bin/cli start --localhost --port 8097
```

```powershell
$adb = "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe"
& $adb -s emulator-5554 wait-for-device
while ((& $adb -s emulator-5554 shell getprop sys.boot_completed) -ne '1') { Start-Sleep 2 }
& $adb -s emulator-5554 reverse tcp:8081 tcp:8097
& $adb -s emulator-5554 shell am start -n com.dartstracker.sqliteplay.dev/.MainActivity
```

The device host stays 127.0.0.1:8081. The prepared host is a temporary copy. After edits, copy src and android-gameplay there and restart CI Metro. Check http://127.0.0.1:8097/android-gameplay/index.bundle?platform=android&dev=true&minify=false for the markers above.

## Milestone 2.7.1 | Settings recovery and native file export

22 December 2026. The earlier implementation and verification sections describe the 2.7 baseline. Independent review reported 632/632 tests on Node 22.17.0, 24.16.0 and 24.24.0, successful TypeScript and engine compilation, and validation of the 79,221-character UAT export. The following changes address the three reproduced findings and the native sharing limitation.

- F1: JSON parsing errors previously trapped users behind a disabled reset. A common preference persistence helper validates the versioned envelope and required structure before hydration. Missing storage initializes defaults. Corrupt content, unsupported versions and storage access errors have distinct statuses. Normal field normalization retains the existing valid-value compatibility. Retry remains available. Settings reset and practice recovery require explicit confirmation and warn that unsupported versions will be replaced. Failed writes are reported per key, so a partial reset remains visible. The same separate preference keys and version 1 format are used.
- F2: Ordinary gameplay export formerly compared payloads without checking envelope identity. The committed snapshot now requires a JSON object, exact current storage version 4, a state object, required fields and appropriate top-level collection/object/integer shapes. Missing storage remains eligible only when the projection equals the initial state. Missing versions and incompatible versions are refused. Numeric older versions are handled by the existing gameplay hydration/migration path where supported. Export itself never migrates, repairs or writes storage.
- F3: Theme selections made during hydration are deferred until the read validates the stored version. The latest selection wins, including after a transient read failure and retry. Explicit recovery invalidates prior reads with a generation check at merge and completion, and discards obsolete deferred selection. Theme recovery is available in Settings. Practice input retains its existing hydration gate.
- F4: Android and iOS use Expo Sharing with a real UTF-8 JSON file in private application cache, JSON MIME type and iOS public.json UTI. Android also offers Save gameplay JSON to device via the Storage Access Framework folder picker, writing directly to the granted document URI. On iOS, choose Save to Files when offered by the system share sheet. Native text sharing and the 100,000-character limit are removed. Share result wording reports that the sheet closed, because Expo returns no reliable recipient or dismissal result. Missing native sharing module is handled with a rebuild message. Web Blob download is retained.

The existing committed snapshot gate and all v1 gameplay fields remain in use. The definition now explains that X01 input source and intended targets may be unavailable in the screen projection. Hidden player disclosure, concluded-history scope, exclusion of active/paused gameplay and inability to restore games remain explicit.

### File lifecycle and dependencies

Each share writes one dated JSON file in a uniquely named private cache subdirectory. The directory is retained after the chooser opens, including uncertain chooser failures, to avoid breaking delayed reads by a receiver. On later share exports, only matching export directories older than seven days are removed. Cache eviction is also at the discretion of the OS. A failed write attempts to remove its incomplete directory or newly created SAF document. Failed cleanup may leave a partial file. Android folder selection cancellation creates no document. A successfully written SAF file is user-owned and persists independently of cache cleanup. Sharing availability, permissions and disk failures are handled with visible messages.

Expo 58.1.1 was already installed with transitive expo-file-system 58.0.16. Expo install made filesystem a direct dependency (~58.0.16) and added expo-sharing (~58.0.24, resolved 58.0.25) plus its default config plugin. The lockfile records the required config-plugins/plist patch updates. The SDK plugin's incoming-share features default to disabled. npm reported 20 dependency audit findings during installation (5 moderate and 15 high). No unrelated dependency remediation was attempted. A new native APK/build with Expo Sharing autolinked is needed for file sharing. Metro refresh alone cannot add native modules.

### Verification

| Check | Result |
| --- | --- |
| Node 22.17.0 | 638/638 passed, zero failures/skips |
| Node 24.16.0 | 638/638 passed, zero failures/skips |
| TypeScript and engine compilation | Both target versions passed |
| Production web | build/271/web, SHA-256 9EC47FD546A24B7CB10D5D72C999F161A46C9032DECD8910B5CC592D7806DAD0 |
| Web isolation | Ordinary storage and download present. SQLite gameplay, native ownership, Node SQLite and native file provider absent |
| Browser audits | All 12 gameplay scenarios, fixtures, 16 recommendation combinations, four practice sessions and 16 practice combinations passed, zero browser errors |
| Focused Settings browser | Defaults and overrides, four themes, restart, reset isolation, complete JSON download passed; separate corrupt X01/practice and unsupported theme UI recovery, cancel, confirmed reset and restart passed |
| Fresh Android Metro bundle | SHA-256 17F6E896FE7E1634BCD3AFCAF9A4322FFC10FA775F782ADF00F7654A54F9B5EE. Source map matched Settings, native adapter, file lifecycle, serializer, preference persistence and Android store. Ordinary game store absent |

Logs are under build/271-v22.17.0.log, build/271-v24.16.0.log and build/271. Two initial Chrome startup timeouts were resolved by sequential isolated-profile reruns. Six new tests reproduce corrupted/unsupported preferences, late reads versus selection/reset, transient failure and partial writes, malformed storage envelopes and empty installs, native mock file sharing and SAF saving of complete Unicode JSON exceeding 1 MB, cancellation, unavailable sharing, low storage and chooser failure. The existing file-backed SQLite pending and revision stability test is retained. The native lifecycle tests use mocked filesystem and chooser boundaries. The browser audit uses synthetic player data. No historical recertification campaign was repeated.

### Personal UAT checklist

Use the fresh test package first. Initialize its empty development database, add synthetic players, complete an X01 match and pause another game. Open Settings, choose new defaults and a theme, restart the test app, and verify the choices and untouched game history. Download/share a JSON file and save it using the Android folder picker. Inspect the complete file in Files, including Unicode names and the absence of active/paused gameplay. Cancel the chooser once. Test malformed preferences only on the isolated test installation with synthetic records. Verify the recovery prompt, cancellation, confirmed reset and restart.

The original installed personal package com.dartstracker.sqliteplay.dev requires a separately approved in-place debug APK upgrade signed with the existing compatible debug key. Do not uninstall or clear it. Before that upgrade, retain a verified personal export and follow the existing development database preservation workflow. The original Metro host and its port 8095/8097 workflow remain historical launch instructions for 2.7. The 2.7.1 test host is C:\dt261-m271 and package com.dartstracker.sqliteplay.uat271, with a distinct AVD and port 8098. The host's package-specific ownership check was adjusted only in the isolated build copy.

### Actual native Android verification

A new API 37 AVD named Darts271_Test was created in %TEMP%\dt271-avd, serial emulator-5556. The distinct test package com.dartstracker.sqliteplay.uat271 was installed there. The original personal AVD was absent from ADB and its application, data, preferences and APK were never accessed or changed. The isolated native build initially hit the Windows Ninja object-path length limit. The known previous host configuration expo.android.cmakeObjectPathMax=240 fixed it. Gradle assembleDebug succeeded using x86_64 and the existing offline cache. Debug APK:

    C:\dt261-m271\android\app\build\outputs\apk\debug\app-debug.apk

Size 63,765,794 bytes. SHA-256 B3E653B1B3D420E780497ECB022C75999064F3639FC88538BC7FDB40D5E033A0.

The test APK initialized a new SQLite database at revision 0 with zero pending operations. Settings showed empty counts. Share gameplay JSON opened the Android file chooser with one .json attachment. The chooser was dismissed without sending. The actual native adapter was then called on a synthetic serializer output containing 10,000 matches and a Unicode player name via the test-only Metro inspector. The native cache file contained exactly 2,007,200 UTF-8 bytes (2,007,193 UTF-16 code units). Byte-for-byte comparison against the serializer returned SHA-256 41753270d2456ad309f15de6d3189aeffe95e0310a86ab832fbdf4169faffeea. The chooser showed a single dated file and closed with neutral delivery status. This is real Android sharing and filesystem evidence, with synthetic history supplied to the serializer rather than recorded in SQLite.

Save gameplay JSON to device opened the system folder picker, selected Documents and wrote a real 490-byte .json file. The file parsed with version 1 and empty players/matches/Classic/Standard arrays. SHA-256 57db7e4f97b6473d0f41ec05c3a110433372c3ec2fca9cbed2ff6b83b9d41e58. A second picker was cancelled and showed Save cancelled; Documents still had exactly one export. The real large-file test exercised share; the large SAF write was verified with the mocked filesystem boundary.

Both test game.db and WAL hashes were unchanged across the native operations. The live projection still reported ready, zero pending, zero players. No sharing recipient was selected. Android emitted a development-server reconnect warning after the folder picker; saving and cancellation completed successfully, but the Metro inspector disconnected. Native iOS and receiving app delivery remain unverified. Actual low-storage and aged-file cleanup cases are mocked. The original personal app needs a separate approved upgrade before testing on the personal profile.

### Launch the isolated UAT app

The test emulator and Metro are already prepared. For a cold start, use separate PowerShell terminals. The test APK is installed on the separate AVD; there is no need to reinstall it.

~~~powershell
$env:ANDROID_AVD_HOME="$env:TEMP\dt271-avd"
Start-Process "$env:LOCALAPPDATA\Android\Sdk\emulator\emulator.exe" -ArgumentList '-avd','Darts271_Test','-port','5556','-no-snapshot'
~~~

~~~powershell
Set-Location C:\dt261-m271
$env:CI='1'
$env:EXPO_OFFLINE='1'
& "$env:TEMP\DartsTracker-background-node24\node.exe" node_modules/expo/bin/cli start --localhost --port 8098
~~~

~~~powershell
$adb="$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe"
& $adb -s emulator-5556 wait-for-device
while ((& $adb -s emulator-5556 shell getprop sys.boot_completed) -ne '1') { Start-Sleep 2 }
& $adb -s emulator-5556 reverse tcp:8081 tcp:8098
& $adb -s emulator-5556 reverse tcp:8098 tcp:8098
& $adb -s emulator-5556 shell am start -n com.dartstracker.sqliteplay.uat271/.MainActivity
~~~

Allow the test app's nearby-device permission if Android prompts for local Metro connectivity. Verify the package label Darts 2.7.1 Test. The test app can be launched on the current AVD without rebuilding. If the headless test emulator is running and a visible window is desired, stop only emulator-5556 using adb -s emulator-5556 emu kill, then start Darts271_Test with the first command above and reapply reverse mappings. The original personal package and its separate AVD require their own approved upgrade plan.

For rebuilding the isolated copy, use the source's android-gameplay/prepare.cjs --android-debug in a short dt261-prefixed clean build copy with dependencies. Change only that copy's app.json Android package and native ownership check to com.dartstracker.sqliteplay.uat271, run Expo prebuild for Android, and set expo.android.cmakeObjectPathMax=240 in generated android/gradle.properties on its own line. Then run from android:

~~~powershell
.\gradlew.bat :app:assembleDebug -PreactNativeDevServerPort=8098 -PreactNativeArchitectures=x86_64 --offline
~~~

The APK, emulator database, raw cache exports, screenshots and generated build artefacts are excluded from the independent review ZIP. All original 2.7 work remains uncommitted. No stage, commit, push or migration modifications.

## Milestone 2.7.1 final correction | Future gameplay storage versions

24 December 2026. Independent review of the 2.7.1 ZIP confirmed its SHA-256, 638/638 on Node 22.17.0 and 24.16.0, TypeScript and engine compilation with matching output, and a 2,800,025-byte Unicode export using real filesystem writes and simulated native interfaces. The reviewer reproduced one additional ordinary AsyncStorage startup issue.

The v4 export check already refused a future envelope on direct read. During hydration, the storage adapter could run checkout recovery before validating the version. Zustand then passed numeric version mismatches to the legacy migration callback, which accepted future versions and wrote the ordinary v4 projection. That could discard unknown fields and make the rewritten snapshot eligible for export.

The serialized storage read now validates any explicit version before reusing a recovery candidate, normalizing state or handing the envelope to Zustand. Safe integer versions 0 through 4 use the existing paths. Higher versions and malformed explicit values fail hydration with no storage write. A missing version retains the historical versionless hydration behavior. Export still requires the verified current envelope or a genuinely empty installation. On future-version error the ordinary app root explains that a compatible app version is needed. Navigation stays blocked and Retry rechecks the same storage without resetting it.

The new cold-start test sets future bytes before importing the real Zustand store. The explicit rehydration test uses a checkout that would otherwise trigger recovery. Together they verify blocked gameplay and export, repeated retry, no writes or removal, exact byte preservation and preservation of the unknown field. Malformed explicit versions are also tested. The historical source fixture now expects its future envelope to fail ordinary hydration. Existing v4, legacy versions 0 through 3, versionless and empty cases were exercised without changes to SQLite migrations or historical fixtures.

| Verification | Result |
| --- | --- |
| Focused hydration and compatibility tests | 19/19 passed on Node 22.17.0 |
| Full Node 22.17.0 | 641/641 passed |
| Full Node 24.16.0 | 641/641 passed |
| Full TypeScript and engine compilation | Passed on both versions |
| Git whitespace | Passed |
| Production web | build/271-final-web, SHA-256 565DCCC379763CFC013CF16DA603BAE86C09D991682246585B23C3E420F23A6F |
| Web isolation | Ordinary gameplay storage, download and future-version message present. SQLite gameplay, native ownership, pending commands, Node SQLite and native file-sharing markers absent |

Full suite logs are build/271-final-v22.17.0.log and build/271-final-v24.16.0.log. The real native export evidence above remains from the previous checkpoint. This correction concerns ordinary hydration only. Native builds, emulator runs and browser audits were not repeated. Existing native limitations remain documented above. A future save stays blocked until a compatible version can read it. This app cannot export that incompatible save.

Changed files for this correction are App.tsx, src/store/gameStore.ts, tests/futureGameplayStartup.test.cjs, tests/startupHydration.test.cjs, tests/historicalSourceFixtures.test.cjs and this report. All changes remain unstaged and uncommitted on feat/milestone-2.7 at be3f11b8a0706f4bf6ebc9488b3efaee26083e79.

### Final defensive hydration guard

30 December 2026. The independent reviewer reproduced a direct ordinary-store mutation that could overwrite an incompatible save while the app was blocked on hydration. The supplied patch requires ready hydration and an unlocked confirmation writer for gameplay mutations, direct setState and clearStorage. Retry remains available through the existing read and recovery flow. Regression assertions exercise direct mutation and storage clearing across repeated retries, checking that the original future-version envelope stays intact. Two test fixtures now establish ready hydration before attempting gameplay writes.

Independent verification reported 641/641 passing on both Node 22.17.0 and 24.16.0, passing TypeScript, and direct mutation and repeated retry protection. Local verification confirmed the pre-patch worktree matched all 268 files in the reviewed archive. The patch passed git apply --check --ignore-space-change before unstaged application. Exactly the four patch files differed from the archive before this report update.

Local focused verification passed 64/64 on each Node version, covering startup, rehydration, theme persistence, legacy compatibility, gameplay, confirmation recovery and Settings export. Full TypeScript, engine compilation and whitespace checks also passed locally. Full suites and native or browser checks were not rerun in this pass.
