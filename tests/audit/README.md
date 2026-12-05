# X01 browser audit

The audit needs Node.js 24 LTS, Google Chrome with Chrome DevTools Protocol access, and the project's installed dependencies. Start Expo Web from the repository root in a separate terminal with `npm run web -- --port 8081`. Wait for Expo to serve the app before running the audit. The default URL is `http://localhost:8081/`. Set `DARTS_AUDIT_URL` to use another local HTTP port.

Run the following from the repository root in PowerShell. Set `$chrome` to the Chrome executable on your machine if it is outside your PATH.

```powershell
$chrome = 'chrome.exe'
$auditRoot = Join-Path ([IO.Path]::GetTempPath()) ('DartsTracker-audit-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $auditRoot | Out-Null

foreach ($mode in @('gameplay', 'fixtures')) {
    $profile = Join-Path $auditRoot $mode
    $browser = Start-Process -FilePath $chrome -ArgumentList @(
        '--headless=new'
        '--remote-debugging-address=127.0.0.1'
        '--remote-debugging-port=0'
        ('--user-data-dir="{0}"' -f $profile)
        '--no-first-run'
        'about:blank'
    ) -WindowStyle Hidden -PassThru
    try {
        node tests/audit/x01-browser-audit.cjs (Join-Path $profile 'DevToolsActivePort') (Join-Path $auditRoot "$mode.json") $mode
        if ($LASTEXITCODE -ne 0) { throw "The $mode audit failed. See its JSON report in $auditRoot." }
    } finally {
        if (!$browser.HasExited) { Stop-Process -Id $browser.Id }
    }
}
$auditRoot
```

Each mode uses a fresh temporary Chrome profile and a loopback debugging port. Use the new `DevToolsActivePort` file from that profile. The harness starts in a blank tab and refuses to run if it finds an existing game-storage entry. It also refuses to overwrite a report file. The profiles and JSON reports stay in the temporary directory for inspection.

- **Gameplay** creates four synthetic players and plays 12 matches through the UI. It reads browser storage to compare saved records with an independent ledger, and checks match, leg and player statistics in the UI.
- **Fixtures** writes synthetic legacy records into its own fresh profile to check historical data coverage, contradictory landing metadata and time windows. Run it with a profile separate from gameplay and everyday browsing.
- **Recommendations** is opt-in. Add `'recommendations'` to the PowerShell loop to use a third isolated profile. It starts synthetic in-progress matches at useful checkout scores, plays through the live UI, checks all four themes and four phone viewport sizes, and compares saved darts and Match Summary statistics with highlighting on and off. It saves review screenshots beside its JSON report.
- **Practice** is opt-in. Add `'practice'` to the loop with its own fresh profile. It creates four synthetic players through the UI, completes Quick-only, Grid-only, Dartboard-only and mixed Around the Clock sessions, and checks the persisted attempts and displayed metrics against an independent ledger. It checks the 70% overall / 80% detailed / 50% coverage example, target selection, and a partial history fixture. It also exercises tutorial swipe, keyboard focus, reduced motion and storage isolation, plus Classic and Standard resume, preferences, pause, reload, Undo and abandonment. The report includes measurements and Expo Web screenshots for all four themes and viewports, plus enlarged-text captures.

The browser audit runs separately from `npm test`. A failed assertion returns a nonzero exit code and records the screen and test data in the mode's report when the audit has started. Keep generated reports and temporary browser profiles outside the repository.
