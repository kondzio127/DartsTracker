# Independent review of Milestone 2.6a.3

The review started from implementation checkpoint `d5b70cd7b5142607a8ee6b35aa884e7b87f67800`, a direct descendant of approved checkpoint `18dc581d3358af9c6bd9cf05763bfb69c0399c25`. Review fixes are scoped to synthetic capture, mapping, the private writer and adversarial tests. The original stage and its report were hashed before review. SQL inspection used a separate copy.

## Findings

| Severity | Reproduced behavior at the implementation checkpoint | Resolution |
| --- | --- | --- |
| High | Deleting the private metadata table let the ordinary owner open the unpublished data. The original metadata row also accepted a direct rewind or removal of its completion digest. | The ordinary owner checks for an unpublished archive independently of the private table. The private resume path checks the table and trigger definitions, validates the reservation, and compares committed content. The new private triggers guard singleton insertion, immutable identity, monotonic progress and one-way sealing. |
| High | A record with both `id` and an escaped spelling of `id` hid the competing ID from the uniqueness count. An otherwise valid player or history row could be admitted against one interpretation of an ambiguous source. A rejected Practice row could likewise hide an earlier attempt ordinal. | Count each decoded candidate identity or ordinal before applying typed row validity. A collision blocks scoped normalization and any dependent editable restoration. |
| High | The X01 compatibility report credited 40 from a purported double-out with darts 39 and 1. The first dart had already busted at 1 remaining. | Credit first requires chronological score and outcome agreement. Detailed transitions must agree with the scoring engine, including the first terminal dart. Independently observed landings and attempted totals can still be evidence when credited points or checkout are unavailable. |
| Medium | A Classic checkpoint with two hits, zero misses and best streak one was restored successfully. A result lacking a maximum also reported all participant records as classified despite holding no verified result nodes. | Check whether dart, hit, best and trailing streak counts can describe the same sequence. Count only independently verified participant nodes in compatibility coverage. |
| Medium | One validly parsed identity whose composite key exceeded 65,536 bytes exhausted the whole mapping and lost unrelated normalized rows from the candidate. | Preflight canonical UTF-16LE tuple size per binding. Keep the affected record in compatibility and block editable state when one of its bindings is unrepresentable. |
| Medium | SQLite TEXT byte sequences that decode to the same JavaScript replacement character could compare equal after a lossy driver conversion. | Check read TEXT against its raw UTF-8 bytes before comparison and framing. The same storage-type and safe-integer checks still apply to the decoded row. |
| Low | Whole-stage read-back and hashing dominate runtime after batching. The retained exact decision rows take about 30% of the database in the player-heavy sample. | Measured B-tree allocation and retained the current provenance. The independent reconciliation design can assess which exact decisions are fully reconstructible from dictionary, spans and bindings. |

No Critical finding was identified. The High findings above are fixed. Five focused cases fail on a separate checkout of the original implementation. The reviewed implementation adds 11 adversarial tests and preserves all 404 initial tests. Mapping and importer versions advance to 2 so the new plan cannot resume against the old private reservation. Codec 1 and schema 005 retain the approved framing and numbered migrations. [Adversarial tests](../../../tests/historicalAdversarialReview.test.cjs)

## Private progress SQL and lifecycle

```sql
CREATE TABLE historical_stage_progress (
    id INTEGER PRIMARY KEY CHECK (id=1),
    archive_id TEXT NOT NULL,
    fence_epoch TEXT NOT NULL,
    source_digest BLOB NOT NULL CHECK(typeof(source_digest)='blob' AND length(source_digest)=32),
    codec INTEGER NOT NULL,
    mapping INTEGER NOT NULL,
    importer INTEGER NOT NULL,
    cursor INTEGER NOT NULL CHECK(typeof(cursor)='integer' AND cursor>=0),
    candidate_digest BLOB CHECK(candidate_digest IS NULL OR (typeof(candidate_digest)='blob' AND length(candidate_digest)=32))
)
```

```sql
CREATE TRIGGER historical_stage_reserve_once BEFORE INSERT ON historical_stage_progress
WHEN EXISTS (SELECT 1 FROM historical_stage_progress)
BEGIN SELECT RAISE(ABORT, 'Historical stage already reserved'); END

CREATE TRIGGER historical_stage_guard_progress BEFORE UPDATE ON historical_stage_progress
WHEN OLD.candidate_digest IS NOT NULL OR NEW.id IS NOT OLD.id OR NEW.archive_id IS NOT OLD.archive_id
    OR NEW.fence_epoch IS NOT OLD.fence_epoch OR NEW.source_digest IS NOT OLD.source_digest
    OR NEW.codec IS NOT OLD.codec OR NEW.mapping IS NOT OLD.mapping OR NEW.importer IS NOT OLD.importer
    OR NOT ((NEW.cursor > OLD.cursor AND NEW.candidate_digest IS NULL)
        OR (NEW.cursor = OLD.cursor AND NEW.candidate_digest IS NOT NULL))
BEGIN SELECT RAISE(ABORT, 'Invalid historical stage progress transition'); END

CREATE TRIGGER historical_stage_retain_progress BEFORE DELETE ON historical_stage_progress
BEGIN SELECT RAISE(ABORT, 'Historical stage reservation cannot be deleted'); END
```

The controlled private owner requires a new or unclaimed schema 005 file. It creates these objects and the reservation in one transaction conditioned on empty covered rows, default metadata and the absence of a manifest or authority pointer. The caller supplies and exclusively owns the destination file. The on-file reservation ties that destination to the capture, source fence, digest and code versions. It is separate from the future native file identity and writer lease.

Cursor zero precedes the archive header, followed by chunk batches and then the source index, provenance and normalized gameplay. Each batch advances the exact prior cursor in the same transaction as its dependent writes. The batch guards include the capture identity, fence, source digest and format versions, and require the stage to remain unpublished. The archive header has its own durable step. The final data transaction sets the allocators, Practice latch and bootstrap revision. The owner then closes and reopens, checks definitions and row classes, compares all committed content, verifies integrity and foreign keys, restores the bootstrap, and computes the agreed stage digest. A same-cursor compare-and-set seals the candidate digest. A repeated call verifies the sealed digest and staged data again through the private owner.

Schema mismatch, missing metadata over imported rows, wrong identity, mismatched row content and unsupported cursor/digest combinations fail closed. Confirmed rollback permits a retry. Ambiguous COMMIT requires reopening and comparing the reservation and all committed content. Failed rollback quarantines the connection. Administrative SQL that bypasses or replaces the whole file remains outside the exclusive owner contract. A consistent copy of the whole file and its reservation is indistinguishable from the original to this importer. Binding that file to a native identity and protecting against authenticated rollback belong to the later fence and restore design.

The fixed `DartsTracker/stage/1` framing excludes the private progress objects, archive header and chunks. The source digest covers the exact source-key, presence, length and payload. The future manifest digest additionally binds capture, fence, epochs, versions, horizon, reconciliation identity and stage digest. No manifest or pointer is written by the importer. [Private writer](../historicalImport/staging.ts) [Approved digest contract](historical-import-schema.md)

## Independent evidence

- Generated nested JSON and malformed mutations were checked against the runtime parser, and node spans were compared to independently decoded tokens. Escaped duplicate keys retained their occurrence indexes. Tests cover controls, surrogates, number spelling, signed zero, token, nesting and node limits and mapping counters. Budget refusals preserve staged source evidence.
- A Node byte oracle matched the codec golden vectors, reconstructed chunks as UTF-16LE, and distinguished missing, empty, corrupt, failed acquisition and alternate capture identity. The fidelity boundary is the JavaScript value returned by the source API.
- The accepted fixture outcomes and normalized counts remain those in the 44-row fixture matrix. SQL inspection checked parent keys, actual history positions, scoped aliases, draft versus committed visits, exact classic result link and the Practice payload and attempt variants. The independent proof on the mixed candidate checked the two misses followed by the winning hit from the original Classic snapshots. Node crypto independently derived the generated workspace and recovered-leg identities in the staging suite. [Fixture matrix](../../../tests/fixtures/historical-source/staging.cjs) [Independent SQL assertions](../../../tests/historicalStaging.test.cjs)
- The mixed file has two players and two X01 matches, a Manual pending checkout with zero committed visits for the open match, a Classic result at position 2 and a Standard v2 completed review at position 2. Both allocators are 2. SQL independently verified revision, all three workspace tokens and inclusive floor 3, Classic frames 1, 2 and 3, and zero receipts. The 500-frame synthetic importer test preserves all 500 tokens against history position 1,201. Missing capture exercises the empty bootstrap. Existing isolated authority tests cover exact-result Undo, suppression of removed history and Standard re-completion at a new position.
- On disposable stages, independent SQL mutations of a gameplay value, source span, decision, duplicate witness, binding, allocator, token and winning link changed the stage digest. A changed archive chunk left that digest unchanged and failed source read-back. Mutation also covered invalid TEXT, missing progress or progress triggers and malformed headers. The inherited transaction matrix covers statement faults, lost COMMIT and close/reopen at all material stages. The added case confirms quarantine when a staging write and rollback both fail.

## Desktop performance and storage

Node 24.16.0, Windows x64, file-backed SQLite. Times are milliseconds and sizes are bytes. Batch counts exclude initialization, read-only verification and sealing. WAL and RSS peaks are sampled between batches.

| Dataset | Source bytes | Nodes | Decisions | Bindings | Batches | Database | WAL | RSS increase |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Mixed | 14,334 | 472 | 514 | 36 | 5 | 475,136 | 836,392 | 11,350,016 |
| 4,000 players | 635,630 | 16,004 | 28,016 | 4,000 | 115 | 6,467,584 | 4,227,152 | 124,444,672 |
| 2,400 X01 visits, 2,560 Practice attempts, 36 Classic results | 1,887,844 | 65,357 | 68,106 | 5,063 | 306 | 18,206,720 | 4,268,352 | 163,934,208 |

| Dataset | Capture and source hash | Parse | Mapping and replay | Writes | Reopen and row verification | Stage digest | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Mixed | 2.8 | 2.0 | 17 | 38 | 107 | 33 | 267 |
| 4,000 players | 14 | 13 | 133 | 1,106 | 1,371 | 1,011 | 3,797 |
| Gameplay-heavy | 20 | 40 | 290 | 3,240 | 3,465 | 2,622 | 9,847 |

Allocated database pages account for 10.17× raw source bytes in the player run and 9.64× in the gameplay run. SQLite `dbstat` showed the largest player-case allocations in exact decisions (1,933,312 bytes), source nodes (1,216,512), the parent/sibling uniqueness index (819,200), archive chunks (647,168), and bindings with their uniqueness index (720,896). In the gameplay run those components occupied 4,767,744, 5,095,424, 3,448,832, 1,908,736 and 1,200,128 bytes respectively. The rest covers normalized tables, remaining indexes, private metadata and SQLite page overhead. Full per-object counts and timings are in the local `build/historical-stage-review/review-metrics.json`.

Original payload bytes occur in the chunk table. The span and decision tables store references and narrow codes. Repetition of the archive ID, exact decision rows and key columns in secondary indexes accounts for substantial overhead. The reviewer preserved the schema and evidence; unambiguous exact rows are an area for future measurement after the independent decoder can independently prove their coverage. The bounded parser uses indexed member lookup, and read-back uses keyset pagination. The fixtures exposed no quadratic traversal. Desktop timings do not cover native bridges, cancellation at the platform boundary, peak device memory, durability or power loss.

## Candidate identities and handoff

| Artifact | Value |
| --- | --- |
| Original capture ID | `ce7c485507cc9b23ef0a9a485f410532` |
| Original database SHA-256 | `4e25b40cc791ebee4d20b88bfd4523bcb6e2740010078195666d46f00c4c15ba` |
| Original report SHA-256 | `ac547ba36b92d81a3f720a6b3e14491f3444eaa6b44b0019410270e7728867a1` |
| Reviewed capture ID | `5229838f18e18c1b1c1b21b84473a898` |
| Reviewed stage digest | `f322b8ea2612ceea97a8dd64b1ca9aafeb60edeac713267e83626e66a5253e00` |
| Reviewed database SHA-256 | `96ffe107081207e159262f7ea9b80d162757e987cea958ab625d3d8ef4113d7d` |
| Reviewed report SHA-256 | `d9c2a915c98fea760d50361fb082cff181cf0d7697f61aed76489a4dd822eede` |

The original and reviewed captures share source digest `0aa8861b1e6ffff05c3330b6f3a22d1c5820058714b8921f2c48fb61f94f31c2`. The reviewed synthetic file and JSON report are under `build/historical-stage-review/`. The original files remain under `build/historical-stage-handoff/`. Both are private importer artifacts. The retained mixed fixture has no importer blockers. The broader corpus still includes a terminal X01 save without a proven historical finish time, incomplete Classic Undo, unresolved editable Practice, contradictory or unsupported field evidence and acquisition/interpretation failures. These cases require scoped disposition before any cutover.

### Proposed 2.6a.4 implementation

1. Define verifier inputs as an exclusively held, read-only snapshot of the staged file, an expected capture and source-fence identity supplied by the harness, expected codec/schema/mapping/importer versions, and the candidate report as comparison material. Independent tests supply fixture expectations and manifest golden frames.
2. Build a verifier-side grammar walk and evidence model independent of all importer interpretation and bootstrap-planning code. Read the actual archive and prove rows, key tuples, original ordering, exact and absent field evidence, duplicate witnesses, compatibility denominators, live restore state and rejection decisions. Independently replay Classic frames, X01 correction obligations and Practice attempts against the specified rules.
3. Independently recompute both digests with storage-class and schema validation and verify receipt horizon, workspace tokens and history positions. Emit either a structured reconciliation result carrying coverage, exclusions, findings, identities, approved versions, revision/floor and both digests, or a refusal identifying the first mismatch and all safety-relevant limitations.
4. With separate approval and a successful independent result, define the manifest and prepared-pointer compare-and-set and prove it can transfer the private owner gate safely. Exercise interruption, corruption and read-back before any authority transition. Native file identity, fence and activation remain separate.

## Verification record

Both Node 22.17.0 and 24.16.0 passed all 415 tests. The TypeScript program included the importer and maintained TypeScript test source and excluded generated builds. The four browser modes and web export exercised the unchanged production AsyncStorage entry point. The exported bundle hash matched the implementation checkpoint and the bundle contained no importer or SQLite gameplay code. The primary checkout stayed at `618d383`, with navigator SHA-256 `EC3B065D3808059398ED443E9393E8D627107D34AFA9A3235994CB811DE323DD`.
