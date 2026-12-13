# Independent historical reconciliation · Milestone 2.6a.4

## A. Status

**Complete for desktop verification steps 1–3.** The retained mixed candidate is eligible for independent certification review. Two additional synthetic inputs expose mapping-v2 errors and are refused. This checkpoint authorizes read-only verification. Certificate publication, prepared-pointer publication and activation require separate approval.

| Checkpoint | Identity |
| --- | --- |
| Approved and fetched baseline | `0fcaeded6cc069c1c3c26147d98adfb86520b199` |
| Local implementation | `2cad71434be770a0da23ceff616e1c4638c9e6da` |
| Branch | `feat/milestone-2.6a.4` |
| Persistent worktree | `C:/Users/konrad.trubecki/source/repos/kondzio127/DartsTracker/build/review-worktrees/milestone-2.6a.4` |

## B. Implementation

The harness reserves a quiescent private file and its sidecars, calls `createVerificationOwner(path, ownerEpoch)`, then calls `verifyHistoricalStage({owner, expected, report})`. The harness supplies the capture, source key, fence, authority epoch, reconciliation ID, versions and any trusted digests independently. The result is `eligible-for-review`, `verified-blocked` with anchored reasons, or `refused` with the first failed check. It carries review identities, counts, coverage, exclusions, statistics, bootstrap and digest evidence. Diagnostics omit the raw source.

Seven new modules live in `src/database/historicalReconciliation/`. `source.ts` reconstructs ordered occurrences and exact UTF-16 key/value spans, counts decoded duplicates and checks lexical integers before numeric conversion. `evidence.ts` represents expected facts, decisions, keys and witnesses. `x01.ts`, `classic.ts` and `practice.ts` reconstruct their respective histories, replay prefixes and correction obligations. `snapshot.ts` validates the schema, archive, seal and actual SQL rows. `verify.ts` compares facts in both directions, checks supported operational restores and compares the untrusted report. The two other additions are `tests/historicalReconciliation.test.cjs` and `tests/historicalReconciliation.bench.cjs`.

Runtime dependencies shared with the application are the immutable migration SQL for a scratch schema, the authoritative Classic dart transition and X01 Undo rules, and application reads for a secondary restore check. Repository, membership and owner type imports supply interfaces only. Node supplies SQLite transport, file identity, deep comparison and SHA-256. The verifier constructs its own source tree, row and field expectations, bootstrap and digest frames. Tests use the importer to manufacture candidates and use explicit fixture expectations, numerical ledgers, golden hashes and a separate test-side digest implementation to judge them.

Two read-only transactions on separately opened connections each verify the full candidate. A held descriptor pins desktop file identity. Path identity, size, modification time and a third connection's SQLite data-version witness are checked across reopen. Schema comparison includes the private table and three guard definitions. Both passes check integrity, foreign keys, an unpublished stage, exact archive chunks, seal and cursor. The digest scans 27 tables in schema and primary-key order, checking storage classes, safe integers and decoded TEXT against raw UTF-8. The archive and progress objects have separate checks outside the stage digest.

The capture limit is 16,777,216 UTF-16 units and the interpretation limit is 4,194,304. The grammar walk caps depth at 128 and nodes at 250,000. Typed tokens cap at 65,536 units, bindings at 65,536 bytes, decisions at 500,000 and replay at 250,000. A token excluded from typed mapping can still prove an identity collision. SQL rows stream through the comparison. The source tree and expected evidence remain in process memory. Importer write-batch budgets apply at staging.

## C. Candidate evidence

Both retained 2.6a.3 artifact sets were hashed before use and checked again after verification. SQL reads used a disposable copy of the reviewed candidate. Only the original file bytes and sidecars were read for hashing or copying. The two retained databases each measured 475,136 bytes. Each WAL was empty and each 32,768-byte SHM had SHA-256 `fd4c9fda9cd3f9ae7c962b0ddf37232294d55580e1aa165aa06129b8549389eb`. The reviewed copy retained its database hash after verification. Neither candidate required regeneration.

| Retained artifact | Original implementation (v1) | Independent staging review (v2) |
| --- | --- | --- |
| Capture | `ce7c485507cc9b23ef0a9a485f410532` | `5229838f18e18c1b1c1b21b84473a898` |
| Database SHA-256 | `4e25b40cc791ebee4d20b88bfd4523bcb6e2740010078195666d46f00c4c15ba` | `96ffe107081207e159262f7ea9b80d162757e987cea958ab625d3d8ef4113d7d` |
| Candidate JSON SHA-256 | `ac547ba36b92d81a3f720a6b3e14491f3444eaa6b44b0019410270e7728867a1` | `d9c2a915c98fea760d50361fb082cff181cf0d7697f61aed76489a4dd822eede` |

The reviewed fence was `b418331dca5657b63aa0ec63fe5c0546`. Independent reconstruction returned source SHA-256 `0aa8861b1e6ffff05c3330b6f3a22d1c5820058714b8921f2c48fb61f94f31c2` and stage SHA-256 `f322b8ea2612ceea97a8dd64b1ca9aafeb60edeac713267e83626e66a5253e00`. Codec 1, schema 005, mapping 2, importer 2 and digest framing 1 matched. The 7,167 source units yield 472 nodes, 451 classified and 20 excluded child occurrences, 514 decisions, 36 bindings and 41 items. Node 69 directly witnesses canonical match 16. Node 124 anchors the generated Classic workspace. The sealed cursor is 1,105.

| Mixed domain | Independently verified evidence |
| --- | --- |
| X01 | Two players, two matches. The open Manual checkout has zero committed visits. The separate completed match has 40 credited points, one known dart and a verified double-out. Three-dart average 120, one eligible first-nine dart and one winning leg with known count. |
| Classic | Winning result at original position 2. Frames 1–3 replay two misses and a winning hit. A recorded zero in a historical session summary stays session-scoped. |
| Standard | Completed v2 review at position 2, with 20 Quick hits. Another session preserves one of three attempts. Across both sessions there are 23 observed, 21 replayed, 21 hits, two excluded and zero detailed landings. Outcome accuracy is 100% on the accepted prefix. |
| Bootstrap | Both history allocators equal 2. All three workspace tokens and inclusive B/F equal 3. Historical receipts total zero and the first permissible future revision is 4. The empty fixture gives B/F = 1. The 500-frame test gives B/F = 500 and next revision 501. |

**All 44 approved fixtures** had their expected dispositions and explicit blocker lists. Compatibility can preserve historical observations while excluding them from modern denominators. For example, the padded v1 fixture credits 301 points and one historical permissive finish while establishing zero known darts or landings. A missing denominator yields an unavailable average.

| Outcome | Fixtures |
| --- | --- |
| Eligible, 14 | missing, v2, v3, v4, versionless, earlyZero, manualCheckout, manualBust, committedCheckout, classicWinningUndo, practiceV1, practiceV2, practiceReview, classic25 |
| Eligible with compatibility exclusions, 8 | v1, v1PaddedVisitTotals, duplicateIds, brokenReferences, partialX01, classicMissingAggregates, practicePartial, mixed |
| Verified blocked, syntax or interpretation limit | empty, whitespace, malformed, bom, oversized |
| Verified blocked, uninspectable envelope | jsonNull, emptyObject, nullState, flatState, futureEnvelope, numericLexemes, duplicateMembers |
| Verified blocked, unresolved X01 correction | conflictingCopies, committedMatchFinish. A historical match finish time cannot be established. |
| Verified blocked, Classic Undo | classicAmbiguousUndo (workspace and suffix), classicSuffix (suffix) |
| Verified blocked, editable Practice or unsupported payload | practiceReviewConflict, practiceInvalidV1, practiceFutureRules (editable), practiceFuture, malformedPrecision (payload) |
| Verified blocked, unresolved envelope and state members | unicodeAndUnknown |

## D. Adversarial results

Fifteen disposable candidates were altered, independently rehashed, resealed and given matching report digests. All failed semantic comparison. Examples include a falsely committed Manual checkout (`unexpected-row-x01_visits`), omitted winning linkage (`missing-row-classic_winning_undo`), incorrect Practice ordinal or evidence kind (`unexpected-row-practice_attempts`) and a shifted source range (`source-occurrence`). The remaining cases exercise landed darts, participant positions, player metadata, Classic streak and frame, field decisions, composite bindings, item classification, allocator and workspace token. A privileged fixture writer temporarily replaces the seal guard and restores its exact SQL definition. This models a tampered snapshot without altering the application owner or production guards.

Other checks exercise distorted archive chunks, invalid UTF-8, malformed schema and progress definitions, wrong identities, receipts, authority, cancellation and a WAL writer committing during a pinned read. The file replacement test requires the operating system to deny replacement or the verifier to report a changed identity. The authority test uses isolated synthetic projections. Desktop safety depends on retaining exclusive control of the private file and sidecars. A later owner cannot authenticate a byte-identical replacement or a rollback using database contents alone.

**Two importer findings for separate approval.** Both reproduce on additional synthetic inputs outside the 44-fixture corpus.

1. Starting at 40, a proven unpadded score-only sequence `[39,1]` reaches one remaining on its first dart. Mapping v2 credits 40 and reports a checkout. The verifier refuses at `report-compatibility`. Apply terminal-prefix checks to proven per-dart scores even when ring metadata is absent. Preserve the supported attempted evidence.
2. A player ID of 11,000 literal a’s and a second ID with 11,000 equivalent Unicode escapes decode identically. The escaped spelling exceeds the typed-token limit. Mapping v2 admits one player and the verifier refuses at `unexpected-row-players`. Count decoded competing identities and ordinals before typed-row admission, retaining the normal token and binding limits for storage.

Any importer change, mapping-version decision and affected restaging need their own review.

## E. Tests and measurements

| Command in the isolated worktree | Result |
| --- | --- |
| `npm.cmd test` with Node 22.17.0 | 487/487, 49.6 s test-runner duration |
| `node.exe "C:/Program Files/nodejs/node_modules/npm/bin/npm-cli.js" test` with Node 24.16.0 first on PATH | 487/487, 61.6 s test-runner duration |
| `node --test tests/historicalMigration.test.cjs tests/historicalReceiptVectors.test.cjs tests/historicalRecovery.test.cjs tests/historicalReview.test.cjs tests/historicalMembership.test.cjs tests/integratedRepositoryAudit.test.cjs tests/persistenceFaultMatrix.test.cjs` | 41/41 on Node 24 |
| `npx.cmd --no-install tsc --noEmit`, `git diff --check`, `git diff --cached --check` | Passed |
| `../../../node_modules/.bin/expo.cmd export --platform web --output-dir build/reconciliation/web` | Passed |
| `node tests/audit/x01-browser-audit.cjs <DevToolsActivePort> <mode.json> <mode>` | gameplay, fixtures, recommendations and practice each exited 0, with zero browser errors |

The full runs include all 415 baseline tests and 72 added tests. The four audits used a local server for the export and a fresh headless Chrome profile per mode. The exported JavaScript SHA-256 matches the reviewed baseline at `0da35b8cf7e4205a3e0fae977d478b239684c693b6a5f3c58de961276a98b5b5`. Production startup, hydration and gameplay still use AsyncStorage. The private importer and verifier have no production entry point, and the bundle inspection found no stage or Node SQLite implementation.

**Verifier benchmark.** Windows x64, Node 24.16.0, `node --expose-gc tests/historicalReconciliation.bench.cjs build/reconciliation/stages.json`. Each manifest entry supplies a dataset label, private file and report paths, expected identity and trusted owner epoch. The measurements use pre-staged synthetic databases. Timings are milliseconds. Parse includes archive reconstruction, and SQL includes row reconciliation and digesting. Those columns cover both verification passes. The separate digest probe scans once. Open/read/close is the mean of eight additional probes. RSS is the greatest observed process RSS at phase boundaries in the shared benchmark process.

| Dataset | Total | Archive + parse | Semantic model | SQL + digest | Digest probe | Open/read/close | Sampled RSS MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Mixed | 165.8 | 5.4 | 24.5 | 82.5 | 28.8 | 4.7 | 65.8 |
| 4,000 players | 6,386.6 | 67.2 | 441.5 | 5,342.8 | 1,758.5 | 7.2 | 250.2 |
| 2,400 X01 visits, 2,560 Practice attempts, 36 Classic results | 19,162.7 | 198.6 | 1,207.3 | 15,554.9 | 3,862.0 | 5.6 | 306.6 |
| 500 Classic frames, 1,201 history positions | 5,964.9 | 80.4 | 372.5 | 4,783.1 | 1,698.8 | 11.6 | 302.2 |

| Dataset | Source bytes | Nodes | Database bytes | 4 KiB pages | WAL bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Mixed | 14,334 | 472 | 475,136 | 116 | 0 |
| Players | 635,630 | 16,004 | 6,467,584 | 1,579 | 0 |
| Gameplay | 1,887,844 | 65,357 | 18,206,720 | 4,445 | 0 |
| 500 frames | 604,430 | 16,633 | 5,623,808 | 1,373 | 0 |

Each digest pass reads table metadata, counts rows and iterates primary-key-ordered SQL results. SQL comparison dominated the large runs. Player field decisions occupied 1,933,312 bytes and gameplay source nodes occupied 5,095,424 bytes. The earlier review measured staging at 267, 3,797 and 9,847 ms for mixed, players and gameplay respectively. Database/source ratios of 10.17× and 9.64× for players and gameplay, and sampled desktop memory, require evaluation on devices.

## F. Safety and review handoff

The primary checkout retained HEAD `618d3835219f21afa4c64035b7ab88a29e98d322` and its sole local change, `src/navigation/RootNavigator.tsx`, with SHA-256 `EC3B065D3808059398ED443E9393E8D627107D34AFA9A3235994CB811DE323DD`. Migrations 001–005, historical fixtures, importer code, prior tests and recovery worktrees were preserved. All inputs were synthetic. Generated artifacts remain local and ignored. This branch is local only. No push or merge, manifest, prepared pointer or active SQLite authority resulted from this checkpoint.

**Proposed certification transaction, subject to separate approval.** Carry the exclusive reservation, source fence, private connection ownership and trusted identities across handoff. After any reopen, repeat the full read-only verification against those inputs. Require an eligible result and check the same file/epoch, exact schema and guards, sealed capture and final cursor, both digests, revision B, derived F, workspace tokens, history positions, zero receipts and absence of a manifest and pointer. Hold out every other writer between verification and publication or repeat the checks under the write reservation.

Use the approved manifest SHA-256 frame: ASCII `DartsTracker/manifest/1` plus NUL, unsigned LE64 byte length, then compact UTF-16LE JSON for the ordered array [capture, source key, fence, codec, presence, code-unit length, source digest hex, authority epoch, schema, mapping, importer, verifier, B, F, reconciliation ID, stage digest hex]. The missing-source test pins manifest hash `3d6f9eac5276a3232a22d53356c44f31f370e0d62e5299382e19f10f4c6be854` for its fixed identities. The hash is review material held in memory.

In one guarded write transaction, check the reservation and expected singleton absence, verify every affected-row count, insert the immutable manifest and its prepared pointer, and transfer the private gate only for that exact stage. Preserve the guard through commit. Before commit, any failed condition rolls back. After interruption or ambiguous COMMIT, quarantine writes, reopen under exclusive control and verify the complete pair, digest, phase and owner gate. Only a proven coherent unpublished baseline permits retry. A partial or conflicting read-back requires escalation. Prepared state grants no gameplay authority.

Native installation identity, platform fencing, backup pairing, device memory, power-loss durability, signed Android/iOS builds and upgrades remain outstanding. Prioritize independent adversarial review of source-token collisions, terminal-prefix scoring, owner lifetime and semantic mutations before considering publication.

## G. Developer learning

- `source.ts` shows why two different spellings may identify the same player. Source spans preserve what the writer actually stored.
- `snapshot.ts` shows how a consistent read and a reopen check address different failures. A trusted owner must still control who can replace the file.
- `x01.ts` separates attempted points, credited points and evidence of a legal finish. A later dart cannot undo an earlier terminal condition.
- `tests/historicalReconciliation.test.cjs` demonstrates why the semantic checks matter. A tester can recompute a correct hash for the wrong rows, while the source-derived ledger still detects the change.
