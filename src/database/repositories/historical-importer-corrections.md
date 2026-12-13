# Historical importer corrections and synthetic restaging

**Complete for the synthetic v3 staging checkpoint.** The mixed candidate is eligible for independent certification review. Publication and activation remain separately gated.

| Checkpoint | Identity |
| --- | --- |
| Approved remote baseline | `0fcaeded6cc069c1c3c26147d98adfb86520b199` |
| Independent review parent | `f77ec635a21fa6fd7c4874d2b40d38b57c268b56` |
| Corrective implementation | `a4478886a4884a2001676dacc7c446c1d7b70a79` |
| Local branch | `feat/milestone-2.6a.4-importer-fixes` |
| Persistent worktree | `build/review-worktrees/milestone-2.6a.4-importer-fixes` |

## Corrections and adversarial results

- **X01 chronology.** Mapping v2 used the visit total without proving that every earlier dart left the turn live. The unchanged v2 review reproduced 40 credited points and a reported checkout for `[39,1]` from 40, then refused the projection at `report-compatibility`. V3 checks every pre-final score when the archive proves individual darts, including score-only records. The corrected stage verified as eligible with 40 attempted points, two observed darts, zero credited points, no landings or checkout, and unavailable average. Reinstating the old credit in its comparison report still causes refusal. From 40, `[38,2]` retains a legacy-reported checkout and `[40,0]` loses checkout credit because zero was reached before the last dart. Aggregate padding retains its historical permissive semantics and unknown dart count. Detailed double-out and Manual correction rules retain their existing checks. [X01 projection](../historicalImport/mapX01.ts#L127)
- **Identity and ordinal collisions.** V2 counted only typed lexemes. The unchanged v2 review reproduced one wrongly admitted player for equivalent 11,000-character literal and escaped IDs, and one wrongly replayed Standard attempt when an overlong exponent spelling concealed ordinal 1. The verifier refused at `unexpected-row-players` and `unexpected-row-historical_item`, respectively. V3 counts every competing decoded identity or exact safe-integer ordinal before typed validity. The player pair now remains compatibility-only, and the Standard example is verified-blocked with zero replayed attempts. A dependent Manual workspace was blocked on both sides of the 65,536-code-unit boundary while its unrelated participant was admitted. The shared count covers X01 matches, legs and visits, Classic sessions, and Standard sessions and attempt ordinals. Collision decoding uses the existing grammar and source bounds, with a tighter size bound for strings that could equal a typed ID. Typed token, binding, capture, interpretation and replay limits stay in force. [Collision decoder](../historicalImport/sourceIndex.ts#L198) [Boundary regressions](../../../tests/historicalReconciliation.test.cjs#L404)
- **Versions and recovery.** Mapping and importer advance together to 3. Schema 005, codec 1 and digest framing 1 are unchanged. The independent semantic rules and verifier version 1 remain in place. Its read-only validation now accepts matching 2/2 or 3/3 pairs, binds the trusted pair to the seal and report, and frames that pair in the manifest material. A mixed version pair is refused. The v3 writer rejected a disposable copy of the retained sealed v2 reservation and left its database hash intact. The new regression also checks that version mismatch cannot alter reservation or stage bytes. The retained v2 mixed copy still verifies for historical comparison. Fresh v3 staging is required for a v3 review. The missing-source golden retains its source and stage hashes, with separate v2 and v3 manifest hashes. [Reservation checks](../historicalImport/staging.ts#L204) [Version regression](../../../tests/historicalReconciliation.test.cjs#L434)

## All 44 approved fixtures

Every fixture was staged with v3 and independently reconciled. Dispositions, blocker lists, row counts and workspace expectations matched the review checkpoint.

| Disposition | Fixtures |
| --- | --- |
| Eligible, 14 | missing, v2, v3, v4, versionless, earlyZero, manualCheckout, manualBust, committedCheckout, classicWinningUndo, practiceV1, practiceV2, practiceReview, classic25 |
| Eligible with compatibility exclusions, 8 | v1, v1PaddedVisitTotals, duplicateIds, brokenReferences, partialX01, classicMissingAggregates, practicePartial, mixed |
| Verified-blocked, 22 | empty, whitespace, malformed, bom, oversized, jsonNull, emptyObject, nullState, flatState, futureEnvelope, numericLexemes, duplicateMembers, conflictingCopies, committedMatchFinish, classicAmbiguousUndo, classicSuffix, practiceReviewConflict, practiceInvalidV1, practiceFutureRules, practiceFuture, malformedPrecision, unicodeAndUnknown |

Fixture names `v1` through `v4` describe the legacy source envelope. They all use mapping and importer 3 in this run.

## Retained mixed v3 candidate

Artifacts and the restaging harness are local and ignored under `build/restaging/`. The candidate is in `mixed-v3-Su5Ui0/` relative to that directory. The harness takes the checked-in mixed synthetic payload, reserves fresh capture and fence identities, hashes the source independently, and uses a separate SQL implementation of the approved 27-table digest framing.

| Evidence | Value |
| --- | --- |
| Capture and fence | `ea803a4e83c9514ca4a2efac148b11f6` and `dc6cd3ed093b365ca18422d8e4a91817` |
| Harness authority epoch and reconciliation ID | `a96ab9508d9e3badf83bfd893d1b1a7a` and `1fb5f7ee7399abdfd054be0e29582e40` |
| Source | `darts-tracker-store-v1`, present, 7,167 UTF-16 units. SHA-256 `0aa8861b1e6ffff05c3330b6f3a22d1c5820058714b8921f2c48fb61f94f31c2`, equal to the retained source digest. |
| Independent stage digest and seal | `dc4540731097c90cb798712ad1788ef153cd55340bb60452b6cb4332b2b1884f`, sealed cursor 1,105. The new capture identity appears in covered provenance rows and generates a new Classic workspace ID. Reservation version fields reside outside the stage digest. |
| Database and report SHA-256 | `400431a733b38ef92832480d3cb2465082dbd8b8a9251bea44715d55614a62cb` (475,136 bytes) and `73220b63038b23d77feee274961d788a1fd3ded9f5672fe11b46d48ae88cd3f7` (3,971 bytes). |
| Sidecar SHA-256 | WAL `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` (empty), SHM `fd4c9fda9cd3f9ae7c962b0ddf37232294d55580e1aa165aa06129b8549389eb` (32,768 bytes). |
| Independent review result | `eligible-for-review` after both read-only passes. 472 nodes, 451 classified children, 20 exclusions, 514 decisions and 36 bindings. B and inclusive F equal 3, all three tokens equal 3, both history allocators equal 2 and historical receipt count is zero. First future revision is 4. |
| Gameplay evidence | The pending Manual checkout remains uncommitted. The separate archived X01 win credits 40 with one known dart and a verified double-out. Classic has one winning hit and two misses in its playable Undo suffix. Standard has 23 source attempts, 21 accepted Quick hits, two exclusions and zero detailed landings. |
| Review material | Independent reconciliation JSON SHA-256 `358a3d277a64bc228a6ec1646328bf785e1e2baba5c51c888fa65a5af51c5589`. In-memory manifest digest `25e282f3df35d2da03b71d2ad77c009bf8ca7abe0cae0a0de16cdfa6a6302e84`. The stage has zero manifest and authority rows. |

Both retained artifact sets were hashed before and after restaging. All eight hashes match the [independent review](historical-reconciliation-independent-review.md#evidence-at-the-review-checkpoint). The original database and report hashes begin `4e25b40c` and `ac547ba3`. The reviewed v2 hashes begin `96ffe107` and `d9c2a915`. Only disposable copies were opened by SQLite.

## Checkpoint verification

| Gate | Result |
| --- | --- |
| Full suite, Node 22.17.0 | 496/496 passed, 37.255 s test-runner duration. |
| Full suite, Node 24.16.0 | 496/496 passed, 38.979 s test-runner duration. |
| Test coverage | Both runs retain all 493 baseline test cases and add three. The version-specific tests retain v2 refusal evidence from the unchanged review checkpoint and verify the corrected v3 outcomes. The focused run initially failed only the old empty manifest golden. The updated golden was independently framed and both full suites passed. |
| TypeScript, Git and ancestry | `tsc --noEmit` and whitespace checks passed. The fetched ref and GitHub both matched the approved baseline, which is an ancestor of the clean review checkpoint. |
| Web export and isolation | Expo export passed. JavaScript SHA-256 `0da35b8cf7e4205a3e0fae977d478b239684c693b6a5f3c58de961276a98b5b5` matches the independent review bundle byte-for-byte. It contains the AsyncStorage game key and no stage, manifest or SQLite implementation markers. |
| Browser audits | Gameplay, fixtures, recommendations and Practice each exited 0 on the first checkpoint run and recorded zero browser errors. The previous precision-preview timeout did not recur. Practice completed four sessions, the weighted 70/80/50 example and 16 viewport/theme combinations. |

Migrations 001–005 and production entry points are byte-identical to the approved baseline. Production startup, hydration and gameplay use AsyncStorage exclusively. The primary checkout remains at `618d3835219f21afa4c64035b7ab88a29e98d322` with its sole unrelated `RootNavigator.tsx` change at SHA-256 `EC3B065D3808059398ED443E9393E8D627107D34AFA9A3235994CB811DE323DD`. Existing worktrees and recovery branches were preserved. The task used synthetic inputs and produced no certificate, prepared pointer, authority transition, push or merge.

Under a separate approval, the next scope is the guarded certification transaction for the exact sealed v3 stage, with exclusive reservation, independent reopen verification, and interruption and ambiguous-commit read-back. Native installation identity, fencing, backup pairing, device memory and power-loss durability, and signed mobile upgrades remain open.

For a code walkthrough, start with the terminal-prefix guard, the distinction between typed and collision-only decoding, and the independent boundary and reservation tests. [X01 projection](../historicalImport/mapX01.ts#L127) [Source index](../historicalImport/sourceIndex.ts#L198) [Reconciliation regressions](../../../tests/historicalReconciliation.test.cjs#L404)
