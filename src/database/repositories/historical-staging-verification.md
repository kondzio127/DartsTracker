# Milestone 2.6a.3 synthetic staging and verification

The importer accepts an injected synthetic reader and a separately reserved capture and fence identity. It stores the exact JavaScript string code units as codec 1 UTF-16LE BLOBs in schema 005. The source hash includes the source key, presence and length. The SHA-256 and random-byte providers are injected, with Node crypto used for the synthetic runs. The app starts and plays on AsyncStorage. This milestone exercises the JavaScript interface representation only.

## Mapping and evidence

Codec 1 implements the approved source and generated-identity framing. The source index walks the grammar iteratively, uses decoded-name occurrence indexes, retains numeric lexemes and emits a reproducible code-unit offset on failure. Malformed, present-empty and oversized documents retain their archive. Acquisition above the capture limit fails before staging. Parser node, nesting, token and interpretation limits follow the reviewed specification. Mapping additionally budgets 500,000 decisions and 250,000 replay units. [Codec](../historicalImport/sourceCapture.ts) [Source index](../historicalImport/sourceIndex.ts)

Mapping version 1 fixes numeric field and rule codes. Each domain reader specifies permitted fields at its source location and validates their types. Source scope, disposition, evidence state, stable occurrence and an optional direct witness identify each decision. Exact or derived values, compatibility evidence, duplicate representations, blockers and unsupported occurrences use the existing schema. Opaque envelopes use their indexed root and decisions for provenance. Every indexed child has a coverage decision, including unknown descendants. A candidate reports classified and excluded child occurrences along with source node, item, binding and decision counts. [Mapping dictionary](../historicalImport/mappingEvidence.ts)

- **Players** preserve order through source siblings, retain exact IDs and bindable authored text, and separately record a visible default when the flag is absent. Equal display names remain distinct. Ambiguous or unbindable player records stay in compatibility.
- **X01** compares the active and matches-array records before forming direct aliases. It replays archived and open legs, distinguishes Manual pending checkout and bust, and keeps an unconfirmed draft off the committed visits table. A verified unfinished stranded checkout reserves the next leg from its source anchor. A match-terminal checkpoint with an unknown finish timestamp remains blocked. Compatibility exposes credited and attempted totals, independently known dart counts, recorded landings and eligible checkout evidence. Padded visit totals withhold the dart count.
- **Classic** keeps aggregate counters at session scope. Eligible modern results preserve participant order and per-player evidence. Workspace counters, cursor, custom maxima and the contiguous Undo suffix are checked against scoring transitions. A winning frame requires the precise original history occurrence, matching roster, winner, timestamps and result counters, and an explicit winning link. An unproven earlier frame remains in the archive and blocks cutover.
- **Standard Practice** checks payload v1 or v2, rules revision 1, participants, chronology, lifecycle and each attempt against the replay engine. Quick and detailed modalities remain distinct. The latch preserves validated v2, and a completed editable review points to its history row. A partial replay retains coverage and observations for its verified prefix. Unsupported or conflicting editable state blocks cutover.

The fixture matrix declares the expected dispositions, normalized rows and workspaces before import. The verification suite uses a separate SQLite connection and independent Node byte framing to inspect results. It covers all 38 original sources and six new sources. The mixed case has two players and two X01 matches, one Classic result at position 2, and one Standard result at position 2. Three workspace tokens and the bootstrap revision equal 3. Classic frame keys are 1 through 3 and its winning link targets the final frame. Both allocators reserve position 1 for compatibility. The SQL stage contains zero historical receipts. [Fixture matrix](../../../tests/fixtures/historical-source/staging.cjs) [Verification suite](../../../tests/historicalStaging.test.cjs)

## Private staging and restart

The controlled stage owner takes a dedicated file factory and an exclusive ownership contract. A single private progress table is the addition outside the numbered migrations. It reserves the capture, fence, source digest and format versions in the same transaction that checks the initial empty domain tables and default metadata. A guarded transaction advances the committed group cursor together with that group's writes. The archive header is durable before chunk batches. On retry the owner rebuilds the same plan and compares every committed row and storage class with the expected prefix. Explicit batches are capped at 500 rows including the guard, at 900 binds per SQL statement and at an estimated 1 MiB of bound data. Multi-row inserts retain foreign-key and trigger behavior. The disk preflight is a host hook because the owner has a file adapter and the caller knows its staging volume. [Staging owner](../historicalImport/staging.ts)

The final data transaction sets the history lanes, Practice latch and baseline revision. The owner closes, reopens and reads back the SQL rows. It runs schema 005, foreign-key, integrity and shared bootstrap validation. The stage digest uses the reviewed table and column order and SQLite primary key order, and confirms actual storage classes. A separate guarded commit stores the candidate digest in the private progress row. This seal records importer completion. The standard database owner rejects the private progress table at open. Pending and completed candidates remain under the dedicated owner. [Stage digest](../historicalImport/stageDigest.ts)

Fault checks cover statement rollback and actual COMMIT with a lost acknowledgement for reservation, archive header and chunks, index, decisions, generated binding, gameplay, winning link, allocator and baseline. They also cover digest, close, reopen and seal, as well as source changes, fence changes, tampered BLOBs and bindings, unexpected rows, unsafe storage, older schema, volume refusal and cancellation. A retry leaves the original source archive in the same stage and verifies the existing revision and evidence before proceeding.

## Desktop performance

These are synthetic Windows x64 measurements through the production database owner and Node's file-backed SQLite adapter. Metrics vary with concurrent test activity. File size is sampled after owner close. WAL size records the largest sampled size during batches for the large run. The mixed fixture's WAL was absent after close.

| Dataset | Payload bytes | Source nodes | Decisions | Bindings | SQL batches | Database bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Mixed | 14,334 | 472 | 514 | 36 | 5 | 475,136 |
| 4,000 players | 635,630 | 16,004 | 28,016 | 4,000 | 115 | 6,467,584 |

| Node and dataset | Capture and source digest | Parser | Mapping and replay | Stage writes | Reopen and SQL checks | Stage digest |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 22.17.0 mixed | 0.4 ms | 1.1 ms | 5.4 ms | 25.7 ms | 47.7 ms | 38.5 ms |
| 24.16.0 mixed | 0.4 ms | 23.3 ms | 11.3 ms | 27.1 ms | 50.1 ms | 31.4 ms |
| 22.17.0 large | 12.4 ms | 6.8 ms | 55.3 ms | 969 ms | 1,294 ms | 1,113 ms |
| 24.16.0 large | 9.7 ms | 6.7 ms | 45.4 ms | 954 ms | 1,267 ms | 1,348 ms |

The large run sampled a 4,227,152-byte WAL and an RSS increase of about 31–39 MiB. Read-back and hashing dominate after insert batching. Verification retains a bounded source index and a row plan, then scans SQLite pages with keyset pagination. The largest costs still need measurement on native mobile hardware, including the Expo bridge and device storage.

The prior isolated review recorded TypeScript's roughly 4 GiB heap exhaustion. The Expo base config includes JavaScript and left the generated build directory in the default traversal. The checker's file list also showed that the Node test harnesses pulled compiled JavaScript back into the program through their imports. The milestone TypeScript config excludes `build`, preserves the inherited exclusions and sets `allowJs` to false. All maintained application source is TypeScript and the Node test command still runs the JavaScript harnesses. Verification reports and headless profiles are outside the source tree. The generated test output and local SQLite handoff are under the excluded build directory.

## Independent verifier handoff

The local mixed candidate is in `build/historical-stage-handoff/mixed.sqlite` with `mixed-candidate.json` in the same directory. Both files are generated from the mixed synthetic fixture. The checkpoint tracks the importer, fixtures, tests and this handoff contract.

Use the private file and its candidate report together. Verify the reserved capture identity and fence, recover the original string from the ordered BLOBs, and independently walk and classify that string. Reconcile each occurrence, item, direct duplicate witness, binding and generated identity with independent field and SQL evidence. Check X01 workspace continuity, the exact Classic winning link and playable suffix, the Practice replay and all source positions. Recompute source and staging digests from reopened SQL, verify both consistency pragmas and confirm the baseline and zero receipt count. Reconcile per-projection eligibility and blockers before using the separate certificate protocol in 2.6a.4.

Milestone 2.6a.3 hands off a sealed private candidate and importer evidence. Independent reconciliation, native bridge and writer-fence validation and disposition of unresolved editing are subsequent gates. Reviewed migrations 001–005 and application dependencies are preserved.
