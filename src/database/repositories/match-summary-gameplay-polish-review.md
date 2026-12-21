# Milestone 2.6c.4 — Match Summary and checkout correction

17 December 2026 · Ready for personal UAT and independent review

The changes are uncommitted in `build/review-worktrees/milestone-2.6c.3` on `feat/milestone-2.6c.3`, based on `294509c`. This follow-up retains the accepted 2.6c.3 queue, projection, checkpoint, gesture and practice behaviour.

## Android screenshots

These are emulator captures from a separate copy of the personal database. The old screen shows a short 40 game. The new multiplayer example is a 301 game with enough visits to compare two players.

| Before | Multiplayer result and Undo | Ada’s visit distribution |
| --- | --- | --- |
| [![Old summary](match-summary-evidence/before.png)](match-summary-evidence/before.png) | [![New match summary](match-summary-evidence/multiplayer.png)](match-summary-evidence/multiplayer.png) | [![Visit chart](match-summary-evidence/chart.png)](match-summary-evidence/chart.png) |

| Small phone | Solo Manual | Restored winning visit |
| --- | --- | --- |
| [![Compact result](match-summary-evidence/compact.png)](match-summary-evidence/compact.png) | [![Solo checkout](match-summary-evidence/solo.png)](match-summary-evidence/solo.png) | [![S20 and S10 remain editable](match-summary-evidence/restored.png)](match-summary-evidence/restored.png) |

The summary keeps Done and Undo Last Dart within reach while the body scrolls. View Match Details opens the existing match and leg screens. Returning from those screens retains the immediate opportunity. Done returns Home and expires it. History never offers correction. Native layout uses theme colours, an aligned score table, labelled bars and per-player chart controls. Compact verification at 320 × 640 dp exposed a narrow name column. The final flex layout kept Konrad and 100.3 on one line each. The larger check used 1080 × 2400 pixels at 420 dpi, about 411 × 914 dp.

## Try it

1. Start a two-player Automatic 40 game. Enter S20, S10 and D5. The result opens after acknowledgement without a confirmation prompt.
2. Open View Match Details, examine the leg and go back. Press Undo Last Dart. The first player should have 10 remaining, S20 and S10 editable and no win credited for this leg.
3. Undo S10 and enter D10. Check the single corrected result, then press Done. Its History entry should be read-only.
4. Repeat in Manual mode. Confirm Checkout is required on each finish. In best of three, ordinary Undo on the untouched next leg can also correct the previous winning dart.

## Implementation and persistence

- The scoring screen passes the winning visit ID and the keypad or dartboard settings to the summary. Only a matching live, in-memory checkout can be consumed. The stores check the same opportunity object again at submission. A later finish has a new visit ID. Hydration and historical navigation do not create an opportunity. A new gameplay operation expires it. The entry method, board mode and guide setting return with an uninterrupted correction.
- `checkoutCorrection.ts` uses credited balances for the prior visits in the leg, checks player order and winner, replays the winning turn through the X01 engine and calls its existing Undo once. It rebuilds leg wins from prior legs. The original match and leg IDs, roster, starting order, completion policy and previous darts survive. A non-final correction removes only the unused next leg.
- SQLite adds the canonical `undo-checkout` mutation with match, leg, visit and final-leg flag. It checks the preceding scoring receipt at the expected revision, exact checkout metadata and workspace. A different active match, a used next leg or intervening command fails validation. The same guarded transaction removes the checkout, clears the winner and applicable completion fields, restores balances and draft rows with source and intention, and records the receipt. Existing receipt encodings and migrations are unchanged. The command does not write to practice tables.
- Normal acknowledged leg boundaries and corrections refresh the affected match by ID. The summary memoizes calculations for that match. Exceptional recovery retains the coordinator's existing coherent restore. The route changes only after success. Rejection, uncertain dispatch and exact acknowledgement use the existing locked, retry and reconciliation paths.
- The ordinary store uses the existing serialized confirmation writer and publishes the complete corrected envelope after acknowledgement. Automatic finishing through the shared scoring screen also waits for its save without adding a user prompt. A lost response is compared with the candidate and previous envelope. Check Save handles unreadable outcomes. An unsuccessful write leaves the prior result in place. The ordinary store has no independent SQLite-style command journal.
- The opportunity is intentionally transient. A cold launch returns through Home. If Undo committed before termination, Resume X01 Match opens the corrected draft. A restart without a correction in flight does not grant editing rights to a saved result. Screen-only input preferences and selection markers are not durable coordinates.

## Statistics

The authoritative match winner and single-match aggregate calculators supply averages, recorded darts, best winning leg by dart count, checkout conversion and milestones. First nine uses up to the first nine recorded darts per eligible leg. Checkout conversion counts successful visits among visits starting with a reachable finish in up to three darts. This does not measure attempted doubles. The 100+ and 140+ counts are cumulative and include qualifying 180s.

High visit, high out and chart bins use the existing visit interpreter. The chart counts credited visits in 0–39, 40–59, 60–99, 100–139, 140–179 and 180. A verified bust counts as zero. Missing credit is excluded. Unavailable values display a dash, valid zeros remain zero, and partial samples are identified. Bars scale to the selected player's largest count and expose numeric counts and screen-reader labels. Elapsed play time is omitted because timestamps can include interruptions.

## Verification

| Check | Result |
| --- | --- |
| Node 22.17.0 | 626 passed, 0 failed |
| Node 24.16.0 | 626 passed, 0 failed |
| TypeScript | Full no-emit and engine test compilation passed |
| Whitespace | Git diff check passed and new source files checked |
| Production web | `build/web264-final` JavaScript SHA-256 `752378061B1BE68457B5E9E3EB7888475E9D783C364268DD9F4EA552209794E8` |
| Bundle isolation | Ordinary storage key and summary controls present. SQLite gameplay, harness ownership, pending command, Node SQLite and development retry markers absent |
| Gameplay audit | All 12 scenarios passed, including Undo, exact editable draft, re-finish, original statistics checks and read-only historical detail |
| Fixtures | Passed |
| Recommendations | 16 viewport and theme combinations plus saved gameplay parity passed |
| Practice | 4 sessions, 16 viewport and theme combinations and the 70/80/50 case passed |

All four final Chrome audits reported zero browser errors. Local results are in `%LOCALAPPDATA%\Temp\DartsTracker-264-final-audit-a4efc135-abef-4d91-acb1-be8d6f9a04c3`. Suite logs are `build/264-v22.17.0.log` and `build/264-v24.16.0.log`. Existing tests retain the single-navigation assertion with the added route identity and acknowledged Automatic save. Additional cases cover both policies, all three checkout lengths, non-final legs, stale routes, rejected commands, duplicate presses, interruption at each planned repository write and COMMIT, lost responses, evidence, corrected statistics and unavailable chart data.

### Emulator evidence

- Two-player Automatic 301 finished with S20, S10, D5 at revision 600. After a trip to Match Detail, Undo at 601 restored Konrad on 10, Ada on 104 and exactly S20 and S10. Re-finishing committed 602.
- The existing Hold after gameplay seam interrupted the next Undo after its SQLite gameplay commit. Force-stop and relaunch reconciled revision 603 with zero pending. Resume restored the two darts and both balances. Re-finishing on the final layout committed 604.
- In solo Manual 40, S20 and D10 required confirmation. Undo at 609 retained S20 and 20 remaining. S10 and D5 then required confirmation again. Revision 611 contained a single winning visit with scores 20, 10, 10. The earlier Automatic match had five visits and one checkout. The stopped copy had 611 acknowledged receipts, zero pending commands and a clean foreign-key check.
- The interrupted correction was exercised before the last comparison-column layout adjustment. The final executable and source map were checked on fresh Metro, then the corrected Automatic finish and Manual sequence were run there. Multi-leg previous-checkout Undo and synthetic failure combinations were covered by Node tests. No physical device, iOS runtime, power-loss or commercial persistence guarantee is inferred.
- The verification copy remains at `no_backup/dt264-evidence`. Personal DB and WAL hashes matched before relaunch. The live original reopened at revision 592, zero pending, three players and seven matches. The emulator display override was reset. Primary HEAD `618d383`, navigator hash, numbered migrations, three retained APK hashes and twelve historical artifact hashes remained unchanged. No staging or commit.

## Android launch

The prepared build host is `C:\dt261-m263`. It contains the current worktree application sources and the existing Android-only entry point and resolver. The installed APK SHA-256 is `C0828296D4354C397602DEA68D5869FC2E6637038B44F2BDD303978284469C7A`. No rebuild or reinstall was necessary. The existing emulator and server are running. For a cold start, use separate PowerShell terminals as needed.

```powershell
Start-Process "$env:LOCALAPPDATA\Android\Sdk\emulator\emulator.exe" -ArgumentList '-avd','Medium_Phone_API_37.0'
Set-Location C:\dt261-m263
$env:CI='1'
$env:EXPO_OFFLINE='1'
node node_modules/expo/bin/cli start --localhost --port 8095
```

```powershell
$adb = "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe"
& $adb -s emulator-5554 wait-for-device
& $adb -s emulator-5554 reverse tcp:8081 tcp:8095
& $adb -s emulator-5554 shell am start -n com.dartstracker.sqliteplay.dev/.MainActivity
```

Device bundle host is `127.0.0.1:8081`. Restart CI Metro after syncing source changes. Verify the executable `/android-gameplay/index.bundle?platform=android&dev=true&minify=false` contains `undo-checkout`, `Undo Last Dart` and `Visit distribution`. The final source map matched controller, SQLite adapter, correction helper, repository writer, Scoreboard and Match Summary. It excluded the ordinary store. The historical migration in the Android graph also contains the legacy storage key, so that string alone cannot identify the running adapter.

## Future Match Insights

The per-player chart can later expose observed segment frequencies and chronological visit consistency. Spatial heatmaps require genuine persisted landing coordinates. Keypad scores cannot establish grouping. Doubles analysis should distinguish observed landings from recorded intent and opportunities. Practice recommendations, Smart Insights and coaching should show supporting observations and coverage before suggesting drills. No coordinates, coaching engine or schema changes were added.

## Development baseline closure — 21 December 2026

The product owner confirms focused independent ChatGPT development-baseline approval of the combined milestones 2.6c.3 and 2.6c.4. Independent review reportedly freshly transpiled 125 TypeScript modules with TypeScript 6.0.3 and passed 107/107 targeted tests using file-backed SQLite. The retained implementation logs report 626/626 on both Node versions, with Android verification and all four browser audits passing. Normal gameplay responsiveness and the redesigned Match Summary are accepted. Visit-based persistence, nine-operation backpressure and immediate checkout correction are retained. The dedicated persistence development phase is closed. Next milestone is 2.7 — Settings and Data Management.

Historical certification and commercial SQLite activation remain deferred. Commercial gates include physical-device verification, release performance, signed upgrades, backup and transfer, physical power-loss limitations and native iOS verification. This is development-baseline approval. Earlier verification and launch details above are historical evidence.

The isolated branch is feat/milestone-2.6c.3, based on 294509c. The closure checkpoint is intended for fast-forward publication to feat/sqlite-repositories.\n