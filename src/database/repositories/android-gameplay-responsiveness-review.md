# Android gameplay responsiveness review · 2.6c.3

## Scope and implementation

Development-only Android SQLite gameplay path changed from a screen-blocking save per input to an ordered, bounded working projection.

- Existing SQLite repositories, canonical command encoding, single native writer, revision evidence, receipt acknowledgement, WAL/FULL durability and recovery protocol remain authoritative and unchanged.
- Local projection applies the existing pure domain operations (`recordX01Dart`, `endX01Turn`, `applyAroundTheClockDart`, and practice operations). No second scoring engine exists.
- One ordered writer persists each accepted command. Queue bound is 9 commands. When bound is reached, scoring visibly pauses with `Saving N…`; input is never silently dropped.
- Normal darts and practice attempts update immediately. Visit/leg/match boundaries, manual confirmation, pause, exit, completion, abandonment, corrections and required recovery remain blocking checkpoints.
- Local Undo removes an unsubmitted draft immediately. Undo of committed evidence uses durable correction commands. Automatic Undo uses one atomic `undo-visit` transaction, so reopen plus final-dart removal cannot strand at an intermediate state.
- A working projection is never described as saved. Locked failure state shows unsaved count and permits explicit discard only after the user chooses it.
- Queue bound is strictly enforced for every command, including pause and compound corrections. Repeated retained pause actions are deduplicated; no bypass exists.
- Manual confirmation is a blocking durable boundary. Three manual darts remain locally immediate, while Confirm Visit reports `saving` and does not advance the displayed player until acknowledgement.
- A proven rejected command is removed from the pending queue and is never replayed by Check again. Check again only inspects/reconciles durable evidence. Explicit discard applies only to remaining unresolved local work.
- Stale retained X01 and practice callbacks are rejected against the latest working projection; they do not increment pending work or statistics.

- Navigation invalidation does not discard queued work. Queue entries retain exact player/session/turn/target context and are rejected if context no longer matches.

The independent review probes initially reproduced six defects: retained stale X01 accepted twice; retained stale practice callback reported a duplicate; Automatic Undo could strand after reopen; repeated pause bypassed the cap; Manual confirmation was nonblocking; and Check again replayed a proven rejection. Corrections added latest-working admission, atomic `undo-visit`, strict queue/deduplicated pause, blocking confirmation, and rejection settlement. The six adapted probes now pass 6/6.

## Second UAT refinement (supersedes the blocking statements above where they conflict)

Product-owner UAT on the corrected build reported intermittent "cooldown" between taps, a grey saving overlay of ~100–500 ms, and pauses at the nine-input limit. The product owner revised the requirement: Manual confirmation and ordinary turn and practice progression must not wait for durable acknowledgement.

### Measured causes (Android API 37 emulator, debug build)

1. **Full-screen overlay.** `android-gameplay/index.tsx` showed "Saving. Input paused." whenever `phase() === 'saving'`, i.e. whenever any blocking intent was queued. After review fix 5, every Manual confirmation was blocking, so every visit showed the overlay.
2. **Dropped legitimate taps (the "cooldown").** 20 taps produced 15 inputs: the third dart of every visit was lost. A tap that starts before the previous dart has rendered carries the older displayed snapshot. Review fix 1 rejected any snapshot that was not identical to the latest working projection. A genuine rapid tap cannot be told apart from a retained duplicate call by context alone.
3. **JS-thread saturation.** Controller projection takes under 1 ms. Measured touch-to-visible response was 340 ms, rising to 1,140 ms over five visits, and the first acknowledgement took 2.9 s. Causes:
   - Each dart caused 2–3 Scoreboard renders of 90–160 ms (debug React): after enqueue, after commit, after restoration.
   - Every projection published new action closures and a new `practice` object, so subscribers re-rendered on commits that changed nothing visible.
   - The 22-key keypad re-rendered on every dart.
   - Every committed command performed a coherent full restoration before the next one could dispatch.
4. **Persistence throughput.** One durable command per dart, each with journal, receipt, native revision evidence and a coherent restore, takes about 300–700 ms on the emulator. At realistic entry rates the queue filled, so the nine-input limit was reached.

### Design

- **One atomic command per X01 visit.** A new `record-visit` command carries the visit's darts in throw order and its optional completion (`end-visit`/`confirm-visit`). It is planned by the existing scoring planner, which applies `recordX01Dart` to each dart in turn and then `endX01Turn`, writing the same individual workspace and visit-dart rows as before. `record-dart`, `end-visit`, `confirm-visit` and all existing receipt encodings are unchanged. The canonical receipt grammar gains one new kind, `record-visit: (context, metadata, 1–3 darts, null | end-visit | confirm-visit)`.
- **Checkpoints.** Unfinished visit darts are dispatched together when the visit completes, when other work follows them, on flush (pause, exit, restart), on navigation, or after `CHECKPOINT_MS = 1500` ms of inactivity. Practice attempts and Classic darts remain one ordered command each. This was not grouped further because each is short and no longer pays for a restoration.
- **Light commits.** A committed non-blocking scoring command takes its new context from the coordinator's domain snapshot. Settled intents are replayed over the last coherent restoration, and one restoration runs when the writer goes idle or before any boundary or lifecycle command.
- **Exact settlement.** After a lost response, an in-flight item is settled only by a read-only lookup of its exact durable acknowledgement (`coordinator.acknowledged(command)`, command ID and revision). Revision +1 alone never settles it. Proven noncommit returns it to the queue undispatched.
- **Non-blocking UI.** The full-screen overlay is removed. A small badge shows `Saving N…` while work is pending, and `Saving… wait` when the bound is reached. Manual and Automatic visit completion advance immediately. Only leg and match results (final durable completion) and lifecycle and destructive commands wait for acknowledgement. Scoring controls disable only in those cases or when the bound is full.
- **Bound.** `MAX_PENDING = 9` durable operations. One X01 visit (up to three darts plus completion) is one operation; each practice attempt or control is one. Backpressure refuses further input visibly rather than queueing it.
- **Gesture admission.** Each touch creates a gesture token (`withGesture` in ScoreboardScreen; `beginAttempt` in PracticeLiveScreen). A fresh gesture captured from an earlier snapshot of the same visit and player (X01), or the same session and player (practice), is admitted once and applies to the current dart or target. A context without a fresh gesture must match the latest projection exactly. A gesture is admitted at most once, and a stale gesture cannot cross a player, visit, leg, match or session boundary. All six independent probes still pass.
- **Render reduction.** Screen actions keep their identity within one navigation epoch through per-epoch proxies, and stale-epoch actions still refuse input. The practice slice keeps its identity when unchanged. The X01 keypad is a memoized component with ref-backed handlers that perform the same press and stale checks.

### Loss window and recovery

| Condition | Can be lost | Guaranteed |
| --- | --- | --- |
| Process death before an unfinished visit is checkpointed | Up to three darts in that visit, including a full Manual visit awaiting confirmation | Earlier commits recovered in the tested cases |
| Process death with queued but unsent operations | Up to nine queued operation groups. See the final verification for the dart and attempt counts | Earlier commits recovered in the tested cases |
| Death after a visit commits, before acknowledgement | Later unsubmitted work remains exposed | Recovery can settle the committed visit once by exact receipt identity |
| Rejected command | Nothing silently; the input is removed and gameplay locks visibly | Earlier commits |
| Leg or match result | Not shown as saved until acknowledged | — |

### After measurements (same emulator, debug build, keypad, five consecutive visits)

| | Before (corrected 2.6c.3) | After |
| --- | --- | --- |
| Darts accepted of 15 intended | 10 (third dart dropped every visit) | 15 |
| Overlay shown | Every Manual visit | Never during ordinary play |
| Touch → visible, 1.5 s between visits (dart 1 / 2 / 3) | 340–1,140 ms, growing | ~180 / ~160 / ~85 ms, flat |
| Touch → visible, 0.3 s between visits (~8 taps/s) | — | ~205 / ~175 / ~105 ms, flat |
| Scoreboard render | 90–160 ms, 2–3 per dart | 31–97 ms, about 1 per dart |
| Durable commands per visit | 3–4 | 1 |
| Visit acknowledgement | 300–700 ms per dart, 2.9 s first | 250–420 ms per visit (up to 1,044 ms at 8 taps/s) |
| Peak pending | Bound reached | 1 visit at 1.5 s pace, 3 visits at 0.3 s |

"Touch → visible" is measured in a build-copy-only probe, from the JS `onTouchStart` of the oldest unrendered tap to the next animation frame after its dart commits. It excludes native touch dispatch and display scan-out. Actual tap spacing produced by `adb input` was 85–125 ms within a visit, not 50 ms. The probe and the counters are not part of the worktree source. All figures are from React development mode: production React would be faster, but the Android entry is restricted to development builds and no release-mode measurement was possible.

## Measured root cause (original 2.6c.3 baseline)

The reviewed 2.6c.2 Android path waited for command journal CAS, SQL transaction, native receipt/evidence writes, receipt verification, journal sealing/cleanup, coherent restore, and affected history reads before admitting the next touch. On synthetic API 37 x86_64 emulator, baseline logs measured:

| Input | Baseline sampled ready-to-input | Main cost |
| --- | ---: | --- |
| X01 `record-dart` | 619 ms median; 979 ms observed p95 sample | blocking submit + coherent restore + 26 native reads / 24 all-reads |
| X01 `confirm-visit` | 539 ms median; 700 ms observed p95 sample | same protocol and receipt/evidence path |
| Classic dart | 498 ms median; 713 ms observed p95 sample | blocking command and restore |
| Standard record | 426 ms median; 610 ms observed p95 sample | blocking command and restore |

These are debug emulator observations, not physical-device or release claims. SQL itself was not the only bottleneck: repeated bridge calls, full coherent restoration and synchronous native evidence/journal work dominated user-visible latency. A commit/fsync outlier reached 517 ms during rapid Standard practice.

## After measurements

Same API 37 emulator and Android debug build:

- Local X01 projection: 0.1–0.5 ms per dart in logs; all sampled local inputs below 3 ms.
- Five X01 bursts of three taps at approximately 50 ms spacing: 15 `record-dart` inputs accepted, 15 committed, no duplicates, no lock. Screenshot showed exactly S1, S2, S3 while `Saving 3…` was visible.
- Standard rapid Hit/Miss sequence at approximately 80 ms spacing: 9 accepted before bound paused input; all 9 committed in order.
- Classic rapid burst: four inputs entered at approximately 50 ms spacing; first three committed and fourth exposed stale-context protection. After fixing captured-screen closure, latest working state is used for subsequent Classic taps.
- Durable acknowledgement remains hundreds of milliseconds in debug conditions, but no longer blocks ordinary dart entry.

## Durability and failure policy

Accepted working input remains pending until unchanged SQLite transaction, receipt, native revision evidence, acknowledgement and cleanup complete. Queue bound is 9. Required boundary commands block surface. No completed match, result or acknowledged visit is shown as durably saved before acknowledgement.

Process termination tests:

- Termination after acknowledged visits preserved those visits and receipt evidence.
- Termination during burst lost only darts still in working queue and not durably checkpointed; committed data restored without duplication.
- Lost response after SQLite commit locks as uncertain. Recovery verifies receipt and revision evidence, then consumes exact command once.
- Failure with local projection leaves it visible as unsaved and locks unsafe input. Explicit discard is separate from recovery and never automatic.
- Navigation/background invalidation preserves queued commands and exact context. Physical power-loss durability is not claimed.

## Dartboard correction

Root cause was Android SVG text rendering with very small fractional font metrics in a unit-radius viewBox. Labels now render at 100x coordinates inside a scaled group. All 20 use existing sector geometry and standard order, remain outside scoring rings, and align with hit-testing. Marker badges use same scaled text path. Direct, Precision and Assisted selection retain existing genuine coordinate logic.

Evidence captured on API 37 emulator:

- Before: `android-gameplay-evidence/milestone-2.6c.3-board-before.png`.
- After: `android-gameplay-evidence/milestone-2.6c.3-board-after.png`.
- Rapid board input: T20, Bull and S6 markers/scores: `android-gameplay-evidence/milestone-2.6c.3-rapid-input.png`.

## Automatic Undo and native/layout fixes

One Undo after completed automatic visit reopens committed visit and removes its last dart, leaving earlier darts editable and End Turn available. Bust, checkout, turn-boundary and repeated Undo cases pass. Manual mode retains editable input until confirmation.

Classic Around the Clock content heading removed; navigation title retained. Target numbers use absolute-fill text, centered alignment and `includeFontPadding: false`. PlayerFormScreen uses `react-native-safe-area-context` SafeAreaView.

## Regression and recovery results

- Full Node 22.17.0 suite: **584/584 passed**.
- Full Node 24.16.0 suite: **584/584 passed** using `DartsTracker-node-v24.16.0` directly with `node --test tests/*.test.cjs`.
- Focused Android gameplay/responsiveness suite: **19/19 passed**.
- Independent diagnostic probes: **6/6 passed**.
- Full application TypeScript `npx.cmd tsc --noEmit -p tsconfig.json`: passed.
- Engine-test TypeScript compilation: passed.
- `git diff --check`: passed.
- Production web export: passed; bundle emitted under `build/web-final` from the isolated worktree.
- Android clean rebuild attempt: first attempt correctly refused because retained `C:\dt261-m263` already had prepared `android/`; direct Gradle rebuild initially lacked SDK environment, then rerun with Android Studio JBR and `ANDROID_HOME` reached APK output. APK SHA-256: `c0828296d4354c397602dea68d5869fc2e6637038b44f2bdd303978284469c7a`.
- Android emulator: previous API 37 x86_64 real-interaction verification remains valid for rapid input, dartboard, Classic, Standard, process termination and recovery. Installation/startup retest after corrected APK was blocked by environment safety controls; do not claim it passed.
- Browser audits: not run in this final correction pass. Existing four audit results belong to the earlier checkpoint and require rerun against this corrected bundle.

Not run yet: browser audits against corrected bundle, final corrected-APK emulator startup/install retest, and independent review sign-off. These remain gates before personal UAT sign-off.

### Second UAT refinement verification

- Node 22.17.0 full suite: **590/590 passed**. This covers the 584 previous tests plus 6 new tests: `record-visit` receipt and encoding, sustained Manual multiplayer visits, Undo with a visit in flight, gesture admission for X01 and practice, and action identity.
- Changed requirements, with tests updated and the reason recorded inline:
  - "three darts = three commands" became one `record-visit` command.
  - Termination now loses unfinished visit darts until their checkpoint; the test proves durability after `CHECKPOINT_MS`.
  - Probe 4 now asserts non-blocking Manual confirmation with correct attribution after save.
  - `scoreboardInput.test.cjs` walker expands the memoized keypad.
- Full TypeScript `tsc --noEmit` and engine-test compilation passed. `git diff --check` passed.
- Android emulator, debug bundle served by Metro from `C:\dt261-m263` (JS change only, so the APK above is unchanged):
  - Five consecutive Manual visits at two paces: 15/15 darts accepted, no overlay, no lock, one `record-visit` per visit, all acknowledged.
- **Not completed:**
  - Node 24.16.0 run for these changes. The environment safety classifier returned no answer three times.
  - Standard Practice and Classic sustained on-device runs. The first Standard attempt tapped the wrong coordinates, and the retry was blocked by the same classifier failure.
  - Process-termination and Undo-under-load checks on device.
  - Browser audits.
  - These must be run before UAT sign-off.

## Final background persistence verification

The second refinement is ready for personal UAT on the existing emulator. Device checks used a separate copy of the gameplay namespace. The final app restored the original namespace at revision 411 with zero pending operations. Home showed three players, three matches and Resume X01 Match.

- Node 24.16.0 passed 590/590 tests in 35.290 s. The six independent probes passed separately. The earlier Node 22 and TypeScript results remain recorded above. Git whitespace checks passed.
- A fresh production export is in `build/web-background-verification` inside the 2.6c.3 worktree. Its JS SHA-256 is `58B7E4515D05730F7BF90E49D6379DFAF06EEAAB4EA1A8428972011BE7A1210C`. The AsyncStorage gameplay key was present. Android SQLite ownership, queue logging, pending-command and Node SQLite markers were absent. Gameplay passed 12 matches, Fixtures passed, Recommendations passed 16 viewport/theme combinations, and Practice passed four sessions, 16 viewport/theme combinations and the 70/80/50 example. All four audits reported zero browser errors.
- The retained APK matched the reported hash and loaded the second refinement successfully. The build copy's Scoreboard and bridge were restored from the worktree to remove temporary timing wrappers. The Android Metro graph used the development SQLite adapter, and the Scoreboard in the served source map matched the worktree. The primary checkout remained at `618d3835219f21afa4c64035b7ab88a29e98d322` with the expected navigator SHA-256. Numbered migrations, all three retained APK hashes and all 12 historical database, report and sidecar hashes matched prior records.

### API 37 emulator results

- Automatic X01 accepted two rapid S1/S2/S3 visits. Each committed in one `record-visit` at revisions 412 and 413. The score moved from 33 to 21. An S1 left idle committed at revision 414 about two seconds after admission, including storage time. After stopping and restarting the process, the scoreboard restored S1 and 20 remaining.
- In two-player Manual X01, Ada's S1/S2/S3 and Konrad's S4/S5/S6 advanced the working turn before the first visit acknowledged. Both groups committed at revisions 426–427. No routine blocking overlay appeared. An idle S1 checkpoint committed at 428. S2 was entered and immediately undone, leaving S1. S3 and confirmation finished the visit at 429. The desktop suite separately covers Undo with a visit held in flight, post-commit X01 recovery and statistical equivalence.
- Standard Practice accepted Grid S1 and two Quick hits, rotated to Konrad and committed all three attempts at 415–417. The debug **Hold after gameplay** stopped the writer after the next attempt's SQLite commit. A burst of 13 ADB miss taps admitted six before saturation, with no full-queue message observed at six. A second burst spaced about 250 ms apart reached nine and displayed **Saving… wait**. With that banner visible and the durable boundary recorded, the process was killed. Restart recovered revision 418 with zero pending operations. The screen showed Konrad's one recorded miss at dart 2/3. Eight later queued attempts were absent after restart. Back then committed a pause at 419. The rapid-burst admission gap remains a personal UAT check. ADB timing and player-boundary gesture rejection were not isolated in this run.
- Classic scored Miss, Hit and Hit at maximum 2. The taps queued while the writer was busy, committed at 421–423, and produced the winning summary. Done committed the return Home at 424.
- The stopped verification copy had 429 acknowledged receipts and zero pending commands. The three new Manual visit rows retained ordered dart scores `[1,2,3]`, `[4,5,6]` and `[1,3]` under Ada, Konrad and Ada respectively. Standard retained four observations in order, including exactly one recovered Quick miss under Konrad with null landing.
- Android force-stop and SIGKILL covered the partial X01 checkpoint and Standard queued-work recovery above. X01 post-commit kill, forced X01 saturation, an explicitly held X01 Undo, reopening the newly paused Standard session, and a newly completed match's History and Player Stats screens remained unexecuted on Android in this pass. The desktop results cover statistical equivalence, in-flight Undo and exact X01 commit recovery.

### Pending exposure

- The nine slots count contiguous visit groups or individual operations, including the operation the writer is dispatching. A Standard or Classic scoring operation represents one attempt, so **nine attempts** can be unacknowledged. For X01, three darts per group gives a conservative **27-dart ceiling**. Normal admission tightens it to **25 darts**. The first dart of group nine reaches the cap and blocks further admission. Up to eight earlier groups can hold three darts each. Controls and correction operations can reduce the number of pending darts. These are controller bounds. The emulator reached nine practice attempts.
- The **1.5-second checkpoint is an inactivity trigger**, measured from the latest admitted dart. A full Manual draft can contain all three darts. Continuous input can move the trigger, and a busy writer or suspended process can postpone durable acknowledgement. Completion, later work and lifecycle flushes can make an unfinished visit eligible earlier. The checkpoint supplies no wall-clock durability bound.
- Partial checkpoints retain editable darts for subsequent correction and completion. The emulator restored a partial S1 and separately confirmed a visit after keeping its S1 checkpoint and dropping a later local S2. At capacity the app displays **Saving… wait** and suspends further scoring until capacity returns. Acknowledgement and exactly-once reconciliation were observed for the injected process-death case. Device power loss, filesystem failure and broader commercial durability remain outside this verification.

## Independent review corrections, 17 December 2026

This section supersedes earlier readiness statements. The corrected Android build is running for focused acceptance. The original installation reopened at revision 565 with zero pending operations. Home shows **Darts Tracker**, three players and five matches.

### Behaviour and recovery

- Automatic Undo always removes the last restored dart, including the only dart of a bust. The repository refuses to reopen over an existing draft. Deletion, retained draft evidence and workspace status remain one atomic correction.
- The queue tracks the revision of its acknowledged prefix. Replay checks the X01 player, visit number, starting score and prior darts. Practice checks the session, ordinal, turn, slot and target. A rejected prefix with dependents locks the queue together and explains the explicit discard decision. No later visit is submitted against the earlier score. A lone rejected operation is reported and rolled back.
- A lost response requires the exact command acknowledgement. Revision advancement alone cannot settle it. An empty journal at the original revision following failed submission offers **Retry unsaved work** for the original batch or **Discard all unsaved work**. A prepared retryable command uses the coordinator's **Retry operation**. Unresolved dispatch stays locked against retry and discard. A verified successful recovery can continue a valid queued tail.
- Snapshot identity expires on correction, navigation and recovery. Practice uses groups of three attempts to distinguish turns even in solo play. Quick can follow the current target within a turn. Detailed input for an obsolete target is rejected with Android feedback. The user can check the new target and enter again. No new landing or target is inferred.
- One session ID can defer pause while full. It takes an ordinary queue slot when space opens and only applies to the matching active session. The in-memory request and unsent inputs remain vulnerable to process termination. The nine-operation admission limit, draft checkpoint and ordinary nonblocking scoring policy remain in place.
- Acknowledged intents in `settled` stay available for projection until coherent restoration. Continuous work can grow this list beyond nine and increase retained memory and replay cost. Catch-up clears it. The list represents acknowledged work and does not increase the unsaved input limit. No performance redesign was attempted.

### Verification

- All six supplied diagnostics failed before correction and passed unchanged afterward (`build/final-before.log` and `build/final-after.log`). The adapted tests in `tests/androidFinalReview.test.cjs` cover solo and multiplayer rejection, checkpoints and corrections, real SQLite prepare and gameplay interruptions, unrelated revision advancement, lost batch and Undo responses, gesture boundaries, target attribution, deferred pause and reopening. The original Undo probe now asserts injection into `undo-visit`. Repository fault coverage includes single and multiple dart bust Undo at each planned write and COMMIT.
- Node 22.17.0 and 24.16.0 each passed **611/611**, including all 590 prior cases, the six original probes, individual evidence and statistical parity. Logs are in `build/review-final22.log` and `build/review-final24.log`. Engine compilation, TypeScript no-emit and whitespace checks passed.
- The fresh `build/web-final-independent` production JavaScript hash is identical to the audited export above. The ordinary storage key was present. SQLite gameplay, harness ownership, pending command, Node SQLite and new Android recovery strings were absent. Shared screens did not change in this correction pass, so the four browser audits were not repeated.
- Primary HEAD and navigator hash were unchanged. Numbered migrations match `294509c`. All three retained APKs and twelve historical artifacts were preserved. The installed APK matched `C0828296D4354C397602DEA68D5869FC2E6637038B44F2BDD303978284469C7A`. No native rebuild was needed.

### Focused Android results

The earlier CI Metro on 8087 served stale transformed JavaScript despite matching source-map text. The first disposable run reproduced BUST at zero darts. A fresh Metro on **8091** served the unconditional Undo and new recovery controls in the executable bundle. Its source map matched all four changed files and Scoreboard, with the ordinary gameplay store absent. Tests restarted from a fresh copy of the original data.

- Ada and Konrad started Automatic 40. T20 passed play to Konrad. Undo at 568 restored Ada, 40, an empty draft and `IN_PROGRESS` in SQLite. After process restart S1 and T20 committed together at 569. Holding after the next Undo gameplay commit and force-stopping before acknowledgement recovered revision 570 once with Ada at 39 and one editable S1.
- Standard Quick reached nine pending operations. Back navigation queued one pause as capacity returned. Ten accepted attempts persisted in order, three hits on targets 1 through 3 and seven misses on 4 with no landing. SQLite showed paused at 582. Reopening restored Ada at target 4, dart 2/3. After resume, Grid S4 was interrupted after preparation. Restart required **Retry operation**. The stopped copy at 584 contained one ordinal 11, target 4, keypad single 4 and no pending command.
- Synthetic stale callbacks, pre-submission exceptions, forced rejection and a lost response to a complete batch were tested in file-backed Node tests. They were not independently injected on Android. The emulator checks used the existing development hold controls. No physical device or power-loss claim follows.
- Verification data remains separate under `no_backup/dt263-final-evidence`. Original database and WAL hashes matched before relaunch. No personal game was edited during verification.

### Final UAT launch

The worktree is `build/review-worktrees/milestone-2.6c.3` on `feat/milestone-2.6c.3`. Start Metro from the prepared `C:\dt261-m263` copy with `npx.cmd expo start --localhost --port 8091`. On `Medium_Phone_API_37.0` use the loopback bundle location `127.0.0.1:8081` and the following commands with adb on PATH.

```powershell
adb -s emulator-5554 reverse tcp:8081 tcp:8091
adb -s emulator-5554 install -r C:\dt261-m263\android\app\build\outputs\apk\debug\app-debug.apk
adb -s emulator-5554 shell am start -n com.dartstracker.sqliteplay.dev/.MainActivity
```

## Reproduction

Use Node 22.17.0, JDK 17, reviewed Android SDK, and new short build copy beginning with `dt261`:

```powershell
Copy-Item package*.json,app.json,tsconfig.json,assets,src,native-harness,android-gameplay -Destination C:\dt261-m263 -Recurse
Set-Location C:\dt261-m263
npm.cmd ci
node android-gameplay/prepare.cjs --android-debug
npx.cmd expo prebuild --platform android --no-install
Add-Content android/gradle.properties "`nexpo.android.cmakeObjectPathMax=240"
Set-Location android
.\gradlew.bat :app:assembleDebug -PreactNativeArchitectures=x86_64 --max-workers=4
Set-Location ..
npx.cmd expo start --localhost --port 8081
```

Start `Medium_Phone_API_37.0`, reverse Metro port 8081, install debug APK, launch `com.dartstracker.sqliteplay.dev/.MainActivity`, initialize SQLite on first launch. Do not use Expo Go or ordinary Metro. Keep build copy for UAT.

## Remaining limitations

Development-only Android experiment. Queue-loss window is bounded but nonzero. Physical power-loss behavior, physical devices, release-like timing, iOS, commercial activation, backup/transfer and production signing remain outside scope. Final commercial durability policy requires UAT approval.

Implementation branch: `feat/milestone-2.6c.3`.
Commit identity: pending local commit after final verification.

## Development baseline closure — 21 December 2026

The product owner confirms focused independent ChatGPT development-baseline approval of the combined milestones 2.6c.3 and 2.6c.4. Independent review reportedly freshly transpiled 125 TypeScript modules with TypeScript 6.0.3 and passed 107/107 targeted tests using file-backed SQLite. The retained implementation logs report 626/626 on both Node versions, with Android verification and all four browser audits passing. Normal gameplay responsiveness and the redesigned Match Summary are accepted. Visit-based persistence, nine-operation backpressure and immediate checkout correction are retained. The dedicated persistence development phase is closed. Next milestone is 2.7 — Settings and Data Management.

Historical certification and commercial SQLite activation remain deferred. Commercial gates include physical-device verification, release performance, signed upgrades, backup and transfer, physical power-loss limitations and native iOS verification. This is development-baseline approval. Earlier verification and launch details above are historical evidence.

The isolated branch is feat/milestone-2.6c.3, based on 294509c. The closure checkpoint is intended for fast-forward publication to feat/sqlite-repositories.\n