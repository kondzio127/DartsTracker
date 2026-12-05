# Expo dependency modernisation

## Scope and starting point

- Approved checkpoint `1aeb7a049fdbf4f1a42b63dfc924ff8031832adf` on `feat/visual-dartboard`. The local checkout and the live origin feature ref matched, and the working tree was clean.
- Migration branch `chore/expo-modernisation-v2`, created from that checkpoint on 5 December 2026. Origin had no branch of the same name. Origin's default branch pointed to `main` at `1524ba53252b0b07b38e782d97222ba6d679ac3a`.
- The stable upgrade path is Expo 54.0.33 → 54.0.38 → SDK 55 → SDK 56 → SDK 57 → SDK 58. SDK 58 was the latest stable series in the [Expo SDK index](https://expo.dev/sdk). Follow the [Expo upgrade walkthrough](https://docs.expo.dev/workflow/upgrading-expo-sdk-walkthrough/) and release notes for [54](https://expo.dev/changelog/sdk-54), [55](https://expo.dev/changelog/sdk-55), [56](https://expo.dev/changelog/sdk-56), [57](https://expo.dev/changelog/sdk-57) and [58](https://expo.dev/changelog/sdk-58).

## Baseline

| Dependency or tool | Installed version |
| --- | --- |
| Node / npm | 22.17.0 / 10.9.2 |
| Node for Chrome audits | 24.16.0 |
| Expo / Expo SQLite / Expo Status Bar | 54.0.33 / 16.0.10 / 3.0.9 |
| React Native / React Native Web | 0.81.5 / 0.21.4 |
| React / React DOM / React types | 19.1.0 / 19.1.0 / 19.1.17 |
| TypeScript / Zustand | 5.9.3 / 5.0.11 |
| AsyncStorage / React Native SVG | 2.2.0 / 15.12.1 |
| React Navigation Native / Native Stack | 7.1.28 / 7.13.0 |
| React Native Screens / Safe Area Context | 4.16.0 / 5.6.2 |
| Babel core / Expo Babel preset | 7.29.0 / 54.0.10 |
| Metro / Expo Metro / Expo Metro runtime | 0.83.3 / 54.2.0 / 6.1.2 |

The project uses the Expo app config and a TypeScript registration entry point, with React Navigation and no checked-in Android or iOS project. The config enables the New Architecture, configures the legacy splash fields and loads the SQLite config plugin. SQLite remains dormant in gameplay. Babel uses the Expo preset with its web `import.meta` transform enabled. There is no custom Metro config. The test script compiles its TypeScript inputs and runs the Node test runner. Chrome audits run separately using the checked-in harnesses under `tests/audit`.

- All 184 automated tests passed. TypeScript, `git diff --check`, `npm ls --depth=0` and Expo public config validation passed.
- Expo's dependency check and Expo Doctor flagged the same pre-existing patch mismatch. Expo 54.0.33 was installed and Expo's compatibility service expected `~54.0.37`. Doctor passed 17 of 18 checks.
- Both full and production npm audits reported 44 affected packages (1 low, 23 moderate, 17 high, 3 critical). Expo and React Native were direct moderate findings through transitive dependencies. The critical findings affected `cross-spawn`, `shell-quote` and `tar` in the tooling dependency tree. Preserve the raw audit reports and compare with each SDK stage before selecting compatible fixes.
- Expo Web served successfully. All four isolated Chrome audit modes passed with zero uncaught browser exceptions. X01 checked 12 matches against its independent ledger. The historical fixtures passed. Recommendations checked saved gameplay parity, and Practice checked four complete sessions, mixed input, restore and the 70% / 80% / 50% accuracy and coverage example. Each layout audit covered all 16 theme and viewport combinations. The captured Precision matrix establishes the visual baseline.
- Expo production export generated a web bundle and Android and iOS Hermes bytecode. Windows restricted the initial Chrome and Hermes processes in the sandbox. The checks succeeded with reviewed permissions and isolated Chrome profiles.

## Local verification environment

The Windows host has Chrome and a previously installed portable Node 24 runtime for the browser harness. SDKs 54 and 55 require Node 20.19.x or later, SDK 56 raises that floor to 20.19.4, and SDKs 57 and 58 require 22.13.x or later on the Node 22 line. Both installed runtimes satisfy the migration path. [SDK 55 runtime matrix](https://docs.expo.dev/versions/v55.0.0/) · [SDK 56 release notes](https://expo.dev/changelog/sdk-56) · [SDK 58 runtime matrix](https://docs.expo.dev/versions/latest/)

PowerShell's script policy requires the Windows `.cmd` launchers for npm and npx. In the sandbox, Git warned about an unreadable global ignore file, and some Metro workers reported `NO_COLOR` taking lower priority than `FORCE_COLOR`. The checks continued. No local JDK, `adb`, Android SDK or Xcode was found in the inspected locations. Record production bundles and native application builds independently.

## SDK 54 patch

- Checkpoint `d68df5efe4f7b8da591ef8c84986df2dd7120f79` was pushed and matched the live origin migration ref.
- Used `expo install expo@~54.0.38 --fix` to align the patch. The other direct dependencies stayed at their baseline versions. The lockfile captures the updated Expo toolchain and its transitive resolutions.
- `npm ci --no-audit` reproduced the lockfile with Node 24.16.0 and npm 10.9.2. Tests passed 184/184. TypeScript, Git whitespace, dependency-tree resolution, Expo config and `expo install --check` passed. Expo Doctor passed 18/18. Metro rebuilt a file-map cache written under Node 22 after the test runtime moved to Node 24.
- Expo Web returned HTTP 200 for the page and development bundle. Production export generated the same web JavaScript as the baseline and new Hermes bytecode for both Android and iOS.
- X01 passed all 12 matches and ledger comparisons. Historical fixtures, recommendations and all four Practice sessions passed with zero uncaught browser exceptions. Both layout audits covered all 16 combinations. Of 273 captures, 263 matched byte for byte. Side-by-side review of the remaining captures found no change in layout or dartboard geometry.
- Both npm audits reported 34 affected packages (1 low, 20 moderate, 12 high, 1 critical). The `cross-spawn` and `tar` critical findings cleared. The remaining critical path was `react-native → react-devtools-core → shell-quote`, which is used by development tooling. `react-devtools-core` accepts a fixed `shell-quote` 1.x release, so recheck the lockfile resolution with SDK 55.

## SDK 55

- Checkpoint `67142bb1ab3bb35c9de7d948e7f18a28a24c7f73` was pushed and matched the live origin migration ref.
- Expo 54.0.38 → 55.0.32. Expo aligned React Native to 0.83.10, React and React DOM to 19.2.0, Expo Metro Runtime to 55.0.12, SQLite to 55.0.20, Status Bar to 55.0.6, Screens to 4.23.0, SVG to 15.15.3 and React types to 19.2.18. The full clean install passed.
- Removed `newArchEnabled` from `app.json` after Expo made the New Architecture mandatory. Expo Doctor also rejected `android.edgeToEdgeEnabled`; removing the obsolete flag preserves Android's default edge-to-edge behavior. Expo Doctor then passed 20/20 checks.
- Updated the transitive `shell-quote` resolution to 1.12.0 within `react-devtools-core`'s existing range. The audit count fell to 29 (1 low, 17 moderate, 11 high, zero critical).
- Captured 690 legacy advice and typed recommendation outputs from the SDK 54 checkpoint and independently enumerated 510 checkout reachability cases. Each subsequent checkpoint compares against both sets in addition to running the checked-in tests.
- Metro reached and served Expo Web despite an optional React Native DevTools download warning. The first invocation lacked permission for the default DotSlash cache. A temporary cache let the fetch run, and the debugger used its bundled fallback after the remote download failed.
- The corrected config passed the complete rerun. All 184 tests, TypeScript, compatibility and resolution, the four browser modes, and web plus Android and iOS production exports passed. Both layout audits covered all 16 combinations and reported zero uncaught browser exceptions. The visual comparison found 264 byte-identical captures and nine captures with up to 1.435% of pixels changed. Side-by-side inspection showed equivalent controls, dartboard geometry and layout.

## SDK 56

- Checkpoint `049f9909fdeadcc4b258c295b5e40b6d37a9cff9` was pushed and matched the live origin migration ref.
- Expo 55.0.32 → 56.0.24. The main alignment was React Native 0.85.3, React and React DOM 19.2.3, TypeScript 6.0.3, Metro Runtime 56.0.21, SQLite 56.0.6, Status Bar 56.0.4, Screens 4.26.2, Safe Area Context 5.7.0 and SVG 15.15.4.
- TypeScript 6 rejects the old `Node` resolver. The engine test config now uses `Bundler` resolution with CommonJS output, matching Expo's resolution for app imports and preserving the existing Node tests. React Native 0.85 removed `StyleSheet.absoluteFillObject`. The Practice performance ring now uses `StyleSheet.absoluteFill` for the same positioning. Expo's Babel preset enables the `import.meta` transform by default.
- Expo Doctor rejected the legacy `splash` field. Moved the same image, white background and `contain` behavior to `expo-splash-screen@56.0.16`, with its full-screen compatibility setting for the existing iOS storyboard. Expo install added the `expo-status-bar` config plugin. Native launch appearance needs a device check.
- Expo Doctor flagged Hermes V1 `250829098.0.10`. Opted out for SDK 56 using `expo-build-properties@56.0.27` with its required source-build setting and a React Native-scoped `hermes-compiler@0.15.0` override. Expo config introspection confirmed the legacy Hermes selection in the generated settings for both platforms. Expo's default Babel transform left private class fields that the legacy compiler rejected. The SDK 56 Babel config selects Expo's `hermes-v0` profile for native bundles. Remove the temporary build plugin, compiler override and Babel profile when upgrading to the fixed SDK 57 Hermes release.
- The complete rerun passed clean install, 184 tests, TypeScript, dependency checks, Expo Doctor (22/22), all four Chrome audits and all three production bundles. There were zero uncaught browser exceptions. Visual review found 266 of 273 captures byte-identical, with at most 1.435% of pixels changed in the others. The early Practice Arena image capture preceded the back icon load. A fresh-profile probe verified that the icon decoded, rendered and returned to Home when pressed.
- Full and production audits reported 14 affected packages (1 low, 5 moderate, 8 high, zero critical).

## SDK 57

- Checkpoint `93bddb1e46474be8ce91a8d949f8e34f71f4b07b` was pushed and matched the live origin migration ref.
- Expo 56.0.24 → 57.0.34, React Native 0.85.3 → 0.86.3, Metro Runtime 56.0.21 → 57.0.19, SQLite 56.0.6 → 57.0.7, Status Bar 56.0.4 → 57.0.1 and Splash Screen 56.0.16 → 57.0.12. React and TypeScript stayed at 19.2.3 and 6.0.3.
- React Native now resolves the fixed `hermes-compiler@250829098.0.17`. Removed the SDK 56-only compiler override, `expo-build-properties` plugin and dependency, and custom Babel config. Expo's default Babel preset handles `import.meta` and Hermes V1.
- A clean install reproduced the lockfile. All 184 tests, TypeScript, dependency and Expo configuration checks, and Expo Doctor (21/21) passed. Web export and Android and iOS Hermes V1 bytecode passed. All four browser modes passed with zero uncaught exceptions. Both layout audits covered all 16 combinations. Of 273 images, 262 matched byte for byte, and the remaining side-by-side comparisons preserved the baseline layouts and geometry.
- Both npm audits reported 11 affected packages (1 low, 5 moderate, 5 high, zero critical).

## SDK 58

- Checkpoint `54092bf0008411646cca45afd82e0eb0580a3698` was pushed and matched the live origin migration ref.
- Expo 57.0.34 → 58.1.1. npm's `latest` tag agreed with the stable SDK 58 series in Expo's release index. Expo aligned React Native to 0.88.1, React and React DOM to 19.3.0, React types to 19.3.3, Metro Runtime to 58.0.18, SQLite to 58.0.18, Splash Screen to 58.0.15, Status Bar to 58.0.5, Screens to 4.30.1, Safe Area Context to 5.11.1 and SVG to 15.16.0. Expo resolves Metro 0.88.1 through `@expo/metro@58.1.0`, `babel-preset-expo@58.0.28` and Hermes `260318099.0.5`. The direct versions of React Navigation, React Native Web, AsyncStorage, Zustand and TypeScript are unchanged from SDK 57.
- Adapted the Practice tutorial's scroll ref to `ScrollViewInstance` and the tutorial, X01 mode menu and recommendation switch keyboard handlers to `KeyDownEvent`. The mode menu's `onShow` now returns `void` while scheduling its existing focus callback. Both TypeScript configurations pass with React Native's strict types.
- The aligned SDK initially had 10 affected packages (1 low, 4 moderate, 5 high). A non-forced audit fix dry run left the lockfile intact and proposed no improvements. Targeted updates within declared ranges moved `@babel/core` to 7.29.17, React Navigation Core to 7.25.0, `picomatch` to 2.3.2, `terser` to 5.51.4 and `ws` to 7.5.14. React Navigation Core dropped the vulnerable `query-string → decode-uri-component` path.
- Three moderate findings remain in the production installation tree through `expo@58.1.1 → @expo/fingerprint@0.22.0 → minimatch@10.2.6`. Expo and its fingerprint package are indirect findings from the two minimatch advisories. The available SDK-compatible fingerprint range declares `minimatch ^10.2.6`, and fixed minimatch releases are outside it. npm's suggested Expo 52 downgrade would break SDK alignment. Fingerprinting consumes project file patterns during development and builds. Use trusted project inputs and recheck on the next stable upstream patch. [Minimatch advisory GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) · [Minimatch advisory GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4)
- Final `npm ci` reproduced the lockfile. All 184 tests and TypeScript passed on Node 24.16.0 and the system Node 22.17.0. Expo configuration, dependency compatibility and the complete resolved dependency tree passed. Expo Doctor passed 20/20. The full and production audits both reported the three moderate findings.
- X01 completed 12 matches with independent ledger and visible statistics comparisons. The recommendation audit passed interaction and saved gameplay parity, and 690 advice and typed outputs matched the SDK 54 capture. The 510 independent reachability cases passed. Practice covered four complete sessions, mixed inputs, visual statistics, the 70% / 80% / 50% example, save and restoration. Historical fixtures passed. All four Chrome modes reported zero uncaught exceptions.
- Checked all four themes at 320 × 568, 375 × 667, 393 × 852 and 440 × 956, including Precision, enlarged text and keyboard flows. Of 273 captures, 256 matched the baseline byte for byte. The largest difference was 1.435% of an image, and the visual review showed equivalent layouts. A separate served production export passed the historical fixture and decoded back icon checks.
- Expo produced the web JavaScript bundle and Android and iOS Hermes V1 bytecode. Native config introspection passed, and autolinking found no duplicate modules. The resolvers produced 12 Expo modules for Android and 13 for Apple. The diff against the approved checkpoint confirms identical engine, application operations, stores, database, domain types and test sources.
- Android `expo prebuild --no-install` passed in an isolated copy with its own clean install and a synthetic application ID. Checked the generated Gradle application ID, Android manifest splash theme and five density-specific splash assets. Earlier scratch runs stalled in package refactoring when the copy referenced dependencies through a Windows junction. Expo skips iOS project generation on Windows.

## Native verification before SQLite integration

1. On a machine with Android Studio, a supported JDK, the Android SDK with API 37, `adb` and an emulator or connected device, run `npm ci` and `npx expo run:android --device`. Also run `npx expo run:android --variant release --device` to exercise the SDK 58 release configuration.
2. On a Mac with Xcode 27, CocoaPods and a simulator or correctly signed device, run `npm ci` and `npx expo run:ios --device`. Verify the release configuration with `npx expo run:ios --configuration Release --device`. [Expo local compilation guide](https://docs.expo.dev/guides/local-app-development/) · [Expo SDK platform matrix](https://docs.expo.dev/versions/latest/)
3. Verify the native splash and status bar, dartboard touch and magnifier behavior, checkout confirmation, Practice tutorial gestures, and restore across restart. Use a synthetic version-4 AsyncStorage history and Practice v1 and v2 records. Test upgrading an existing installation with the same native app identifiers and signing so the data remains in its original app container.
4. Record both platform results before treating this branch as release-ready or starting SQLite repository integration.

## Resume point

SDK 58.1.1 passed the local migration gate and is on `origin/chore/expo-modernisation-v2`. Native compilation, device execution and Expo Go verification remain outstanding. Browser reports, screenshots, temporary Chrome profiles and Expo exports are under the temporary directory in `DartsTracker-expo-modernisation-v2`. The audit setup is documented in [tests/audit/README.md](../tests/audit/README.md).
