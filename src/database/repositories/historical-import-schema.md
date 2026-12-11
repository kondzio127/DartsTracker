# Historical migration architecture decision packet

Milestone 2.6a.1 independent review. This packet recommends an isolated schema stage after architectural approval. The [source inventory](historical-source-inventory.md) and [acceptance specification](historical-import-acceptance.md) provide field-by-field and recovery details. Production gameplay remains on AsyncStorage and the SQLite registry remains at version 4.

## Findings and review changes

| Severity | Finding against a049993 | Review resolution |
| --- | --- | --- |
| High | v1 was described as score-only. The 73537b3 Scoreboard submits padded visit totals, and its engine stores attempted bust totals and accepts zero remaining without double-out. cf156e8 uses different semantics under the same envelope version. Feeding the earlier array to the current calculator can count imaginary darts or classify a modern checkout. | Corrected the inventory, compatibility projection and denominator rules. Added an early writer-shaped fixture and a regression that demonstrates the current calculator's result on those bytes. |
| High | Schema 4 cannot recognize an imported authority or receipt horizon, and a nonempty unrecognized operation name can qualify as a conflicting slot occupant. The coordinator clears generic stale/rejected/conflict results. | Specified a v2 epoch-bound receipt, explicit quarantine, typed canonical validation and ordered recovery checks shared by reads, writes and the receipt-only probe. Tested the current insufficiency and independent decision cases. These are proposed changes. |
| High | The original Classic winning-link FKs accepted an existing frame and another session with the same workspace ID. They did not structurally tie the row to the workspace's exact completed context. | Added a deferred FK to that triple in the SQL proposal and removed duplicated source pointers. The semantic winning proof remains a verifier precondition. Tests reject mismatched frame/result pairs and check targeted Undo. |
| High | An active pointer could be regressed, retargeted or deleted in the original DDL. Baseline, floor and authority identity were split between metadata rows. | Proposed a sticky prepared-to-active pointer over one immutable manifest. Store the epoch and baseline once and derive the initial inclusive floor. Exercised delete, replace and regression guards in disposable SQLite. Application fencing and activation are still separate gates. |
| Medium | The lowest source node could be an active alias with no history membership. An imported binding alone cannot describe later history membership, particularly after winning Undo or deletion. | Canonical X01 history follows the actual matches-array entry. Classic and Standard normalized history follows live membership/position and holds origin separately. Reserve imported history IDs and use compatibility source positions only for records that never had normalized membership. |
| Medium | Numeric version/tally tokens can round or underflow under JSON.parse. Early shape checks and digest typing also needed explicit boundaries. | Specified exact lexical numeric checks, full-document readiness and disjoint manifest values for text and BLOBs. Added a raw rounding/underflow fixture. Archive bytes remain the sole raw source. |
| Medium | A recoverable terminal X01 checkpoint can require a deterministic new open-leg identity. An interrupted private stage can already have the bootstrap revision without a marker. | Defined the generated open-leg reservation and same-capture reopen after the baseline commit. Activation still requires independent verification and the native fence. |
| Medium | Immutable shared archives, canonical receipts and restored backups can retain data after an ordinary delete. | Spelled out exact ordinary history membership changes and made archive/receipt retirement, data erasure and restore controls distinct cutover decisions. |
| Low | Writer-shaped fixtures used offset-form times even though the observed writers use toISOString(). | Corrected the representative timestamps. Retained an exact offset string in a fixture explicitly marked synthetic. |

No Critical defect was found in the currently shipped AsyncStorage path. The High findings govern the proposed SQLite authority. The review decisions that need approval are the epoch-bound receipt format, derived floor, pointer lifecycle, explicit Classic result link, authoritative ordering rules, and treatment of early visit totals as compatibility evidence. None changes the production implementation.

## Exact source capture

Call AsyncStorage.getItem for the literal key darts-tracker-store-v1 under a future exclusive writer fence, before any hydration adapter or migration. A successful null return is missing. A thrown/rejected read is an acquisition failure and cannot produce a missing capture. Present values include the zero-length string, JSON null, whitespace and malformed input. Assign a random 128-bit capture identity (32 lowercase hex characters) once and durably reserve it under the fence. A retry of the same reserved attempt must prove the same key, fence epoch, presence, length and digest. An independent capture has its own ID even for identical content. Keep source writer fence and database authority epochs separately.

**Codec 1.** Each JS code unit is written as an unsigned 16-bit little-endian value via charCodeAt, without BOM insertion/removal, string normalization, UTF-8 transcoding or surrogate validation. Store the length in code units. The payload is exactly 2 × length bytes, split on even boundaries in ordered BLOB chunks, with the empty byte sequence represented by zero chunks. A missing value has presence 0 and length 0. A present empty value has presence 1 and length 0. This is the value the JS API exposes. Native storage may already have changed the representation before returning the string.

**Digest.** SHA-256 of the concatenation of ASCII DartsTracker/source/1 followed by byte 00, then the source key length as unsigned little-endian 64-bit code-unit count, the UTF-16LE key, one presence byte (00 or 01), unsigned little-endian 64-bit source length in code units, and all payload bytes in chunk order. Store 32 raw digest bytes. Identity is bound separately in the manifest. On write and reopened read, verify storage types, contiguous chunk indexes from zero, 65,536-byte chunks except the final even chunk, exact total length, digest, and decode with bounded fromCharCode batches. Re-encode and compare every byte. At capture also verify all original JS code units against the read-back. This preserves BOM-as-data, whitespace including CRLF, key order, duplicate keys, escape spelling, and raw/escaped lone surrogates. Native Android and iOS must demonstrate the bound BLOB round trip and retrieved JS strings in a synthetic upgrade before real capture.

### Parsing and resource limits

Use a streaming lexer over UTF-16 code units and an iterative JSON grammar walk with per-object member order. Track a zero-based sibling index including every member/array entry, a zero-based occurrence count among equal **decoded** member names, and half-open ranges [start, end) in code units for each value and quoted member key. A path consists of an array index or an object step identified by decoded name and occurrence, rooted at the document node. Store parent/index/ranges instead of copying path strings and decoded names into SQL. For example, the second state.players member and escaped name aliases each have their own path step. Keep properties in ordered lists and compare key code units, including keys like __proto__. There is no object assignment or last-value parsing at this stage. When a shape rule encounters a duplicate of a known member, index all copies and block any inference that depends on choosing one. Ordinary JSON.parse is useful only as a parity oracle on a separate copy.

Require a single JSON value followed solely by JSON whitespace. BOM is preserved as a code unit and is a syntax error outside a string. The lexer keeps every numeric token. For integral fields, compare the decimal significand and scale after removing trailing significand zeroes. Reject a nonzero fractional residue or unsafe magnitude before binding, including 4.0000000000000001 as a version, 1e-400 as zero and 9007199254740993 as a safe integer. Bound exponent inspection by the token and allowed integer digit length, without expanding powers of ten. Preserve the signed-zero lexeme even where exact numeric zero is appropriate for a projection. Unknown numbers need only the grammar and an original span. A malformed document is opaque for automatic decisions. Report the first failing code-unit offset in diagnostics, reproducible from the archive. Do not publish a partial source index or manifest for malformed or over-budget input. A complete grammatical document may still have invalid typed fields or duplicate members, which are classified by dependency scope. Null elements and shortened arrays are evidence of their shape. Mark an uninspectable field separately from verified absence.

Synthetic review limits are 16,777,216 code units for capture (32 MiB of payload), 4,194,304 to interpret, nesting 128, 250,000 nodes, 65,536 code units per typed token and at most 500 rows per write batch. Also apply the driver's bind count and byte limit to each batch and bound total decisions and replay work. These starting limits need native validation, including heap for the whole string returned by getItem and the per-object duplicate-name index. A bounded oversize capture stays intact while preparation stops. If AsyncStorage cannot return it or the capture limit is exceeded, preserve the source in place and report an acquisition or capacity failure. Preflight disk for the archive, indexes, projections, transaction/WAL amplification and reopen verification. Yield and allow cancellation between batches while preserving the reserved capture's integrity. Use one bounded lexical index plus typed views over its spans. A JSON DOM, native byte extractor and separate database engine would add work without preserving additional source evidence.

## Proposed migration 005

The following SQL extends 001–004 without changing their definitions. It installs archive, provenance, ordering allocators, Classic finish linkage and publication metadata. It performs no import, automatically chooses no authority and includes no production journal. All text IDs generated here are intentionally ASCII; originally supplied IDs normalized into domain tables must remain exact. Receipt compaction and archive retirement need separately approved schemas and operations.

~~~sql
CREATE TABLE historical_archive (
    archive_id TEXT PRIMARY KEY NOT NULL
        CHECK (length(archive_id) = 32 AND instr(archive_id, char(0)) = 0 AND archive_id NOT GLOB '*[^0-9a-f]*'),
    source_key TEXT NOT NULL CHECK (source_key = 'darts-tracker-store-v1'),
    source_fence_epoch TEXT NOT NULL UNIQUE
        CHECK (length(source_fence_epoch) = 32 AND instr(source_fence_epoch, char(0)) = 0
            AND source_fence_epoch NOT GLOB '*[^0-9a-f]*'),
    codec_version INTEGER NOT NULL CHECK (codec_version = 1),
    present INTEGER NOT NULL CHECK (typeof(present) = 'integer' AND present IN (0, 1)),
    code_units INTEGER NOT NULL CHECK (
        typeof(code_units) = 'integer' AND code_units BETWEEN 0 AND 16777216
        AND (present = 1 OR code_units = 0)
    ),
    source_digest BLOB NOT NULL CHECK (typeof(source_digest) = 'blob' AND length(source_digest) = 32)
);

CREATE TABLE historical_archive_chunk (
    archive_id TEXT NOT NULL REFERENCES historical_archive(archive_id) ON DELETE CASCADE,
    chunk_index INTEGER NOT NULL CHECK (typeof(chunk_index) = 'integer' AND chunk_index BETWEEN 0 AND 511),
    payload BLOB NOT NULL CHECK (
        typeof(payload) = 'blob' AND length(payload) BETWEEN 2 AND 65536 AND length(payload) % 2 = 0
    ),
    PRIMARY KEY (archive_id, chunk_index)
) WITHOUT ROWID;

CREATE TABLE historical_source_node (
    archive_id TEXT NOT NULL REFERENCES historical_archive(archive_id) ON DELETE CASCADE,
    node_id INTEGER NOT NULL CHECK (typeof(node_id) = 'integer' AND node_id BETWEEN 0 AND 249999),
    parent_node INTEGER,
    sibling_index INTEGER NOT NULL CHECK (typeof(sibling_index) = 'integer' AND sibling_index BETWEEN 0 AND 249999),
    name_occurrence INTEGER,
    key_start INTEGER,
    key_end INTEGER,
    value_start INTEGER NOT NULL CHECK (typeof(value_start) = 'integer' AND value_start >= 0),
    value_end INTEGER NOT NULL CHECK (
        typeof(value_end) = 'integer' AND value_end > value_start AND value_end <= 4194304
    ),
    value_kind TEXT NOT NULL CHECK (value_kind IN ('object','array','string','number','boolean','null')),
    PRIMARY KEY (archive_id, node_id),
    UNIQUE (archive_id, parent_node, sibling_index),
    FOREIGN KEY (archive_id, parent_node) REFERENCES historical_source_node(archive_id, node_id) ON DELETE CASCADE,
    CHECK ((parent_node IS NULL AND node_id = 0 AND sibling_index = 0 AND key_start IS NULL)
        OR (parent_node IS NOT NULL AND typeof(parent_node) = 'integer' AND parent_node BETWEEN 0 AND node_id - 1)),
    CHECK ((key_start IS NULL AND key_end IS NULL AND name_occurrence IS NULL)
        OR (typeof(key_start) = 'integer' AND typeof(key_end) = 'integer'
            AND typeof(name_occurrence) = 'integer' AND name_occurrence BETWEEN 0 AND sibling_index
            AND key_start >= 0 AND key_end >= key_start + 2 AND key_end <= value_start))
) WITHOUT ROWID;

CREATE TABLE historical_item (
    archive_id TEXT NOT NULL,
    node_id INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN (
        'player','x01-match','x01-leg','x01-visit','x01-workspace',
        'classic-session','classic-workspace','classic-frame','practice-payload','practice-session','practice-attempt'
    )),
    disposition TEXT NOT NULL CHECK (disposition IN ('normalized','compatibility','duplicate','unsupported','blocker')),
    duplicate_of INTEGER,
    PRIMARY KEY (archive_id, node_id),
    FOREIGN KEY (archive_id, node_id) REFERENCES historical_source_node(archive_id, node_id) ON DELETE CASCADE,
    FOREIGN KEY (archive_id, duplicate_of) REFERENCES historical_item(archive_id, node_id)
        DEFERRABLE INITIALLY DEFERRED,
    CHECK ((disposition = 'duplicate' AND duplicate_of IS NOT NULL AND duplicate_of <> node_id)
        OR (disposition <> 'duplicate' AND duplicate_of IS NULL))
) WITHOUT ROWID;

CREATE TABLE historical_binding (
    archive_id TEXT NOT NULL,
    node_id INTEGER NOT NULL,
    target TEXT NOT NULL CHECK (target IN (
        'players','x01_matches','x01_legs','x01_visits','x01_workspace',
        'classic_sessions','classic_workspace','classic_undo','practice_format','practice_sessions',
        'practice_attempts','practice_workspace'
    )),
    target_key BLOB NOT NULL CHECK (
        typeof(target_key) = 'blob' AND length(target_key) BETWEEN 2 AND 65536 AND length(target_key) % 2 = 0
    ),
    generated INTEGER NOT NULL CHECK (typeof(generated) = 'integer' AND generated IN (0, 1)),
    PRIMARY KEY (archive_id, node_id, target),
    UNIQUE (archive_id, target, target_key),
    FOREIGN KEY (archive_id, node_id) REFERENCES historical_item(archive_id, node_id) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE TABLE historical_field_decision (
    archive_id TEXT NOT NULL,
    item_node INTEGER NOT NULL,
    field_code INTEGER NOT NULL CHECK (typeof(field_code) = 'integer' AND field_code BETWEEN 1 AND 65535),
    evidence_index INTEGER NOT NULL CHECK (typeof(evidence_index) = 'integer' AND evidence_index BETWEEN 0 AND 250000),
    value_node INTEGER,
    disposition TEXT NOT NULL CHECK (disposition IN (
        'exact','compatibility','derived','duplicate','unsupported','blocker'
    )),
    evidence_state TEXT NOT NULL CHECK (evidence_state IN (
        'absent','null','zero','empty','value','malformed','contradictory','uninspectable'
    )),
    rule_code INTEGER NOT NULL CHECK (typeof(rule_code) = 'integer' AND rule_code BETWEEN 1 AND 65535),
    witness_node INTEGER,
    PRIMARY KEY (archive_id, item_node, field_code, evidence_index),
    FOREIGN KEY (archive_id, item_node) REFERENCES historical_source_node(archive_id, node_id) ON DELETE CASCADE,
    FOREIGN KEY (archive_id, value_node) REFERENCES historical_source_node(archive_id, node_id),
    FOREIGN KEY (archive_id, witness_node) REFERENCES historical_source_node(archive_id, node_id),
    CHECK ((evidence_state IN ('absent','uninspectable') AND value_node IS NULL)
        OR (evidence_state NOT IN ('absent','uninspectable') AND value_node IS NOT NULL)),
    CHECK (disposition <> 'duplicate' OR witness_node IS NOT NULL)
) WITHOUT ROWID;

CREATE INDEX historical_items_by_kind ON historical_item(archive_id, kind, node_id);

CREATE TABLE game_history_order (
    domain TEXT PRIMARY KEY NOT NULL CHECK (domain IN ('classic','standard')),
    last_position INTEGER NOT NULL CHECK (
        typeof(last_position) = 'integer' AND last_position BETWEEN 0 AND 9007199254740991
    )
) WITHOUT ROWID;

INSERT INTO game_history_order SELECT 'classic', COALESCE(MAX(history_position), 0) FROM classic_sessions;
INSERT INTO game_history_order SELECT 'standard', COALESCE(MAX(history_position), 0) FROM practice_sessions;

CREATE UNIQUE INDEX classic_workspace_winning_context ON classic_workspace(id, input_revision, completed_session_id);

CREATE TABLE classic_winning_undo (
    workspace_id TEXT PRIMARY KEY NOT NULL,
    undo_revision INTEGER NOT NULL,
    session_id TEXT NOT NULL UNIQUE,
    FOREIGN KEY (workspace_id, undo_revision) REFERENCES classic_undo(workspace_id, input_revision) ON DELETE CASCADE,
    FOREIGN KEY (session_id, workspace_id) REFERENCES classic_sessions(id, workspace_id) ON DELETE RESTRICT,
    FOREIGN KEY (workspace_id, undo_revision, session_id)
        REFERENCES classic_workspace(id, input_revision, completed_session_id)
        DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE historical_import_manifest (
    archive_id TEXT PRIMARY KEY NOT NULL REFERENCES historical_archive(archive_id) ON DELETE RESTRICT,
    authority_epoch TEXT NOT NULL UNIQUE
        CHECK (length(authority_epoch) = 32 AND instr(authority_epoch, char(0)) = 0
            AND authority_epoch NOT GLOB '*[^0-9a-f]*'),
    mapping_version INTEGER NOT NULL CHECK (typeof(mapping_version) = 'integer' AND mapping_version > 0),
    importer_version INTEGER NOT NULL CHECK (typeof(importer_version) = 'integer' AND importer_version > 0),
    verifier_version INTEGER NOT NULL CHECK (typeof(verifier_version) = 'integer' AND verifier_version > 0),
    schema_version INTEGER NOT NULL CHECK (schema_version = 5),
    baseline_revision INTEGER NOT NULL CHECK (
        typeof(baseline_revision) = 'integer' AND baseline_revision BETWEEN 1 AND 9007199254740990
    ),
    reconciliation_id TEXT NOT NULL UNIQUE
        CHECK (length(reconciliation_id) = 32 AND instr(reconciliation_id, char(0)) = 0
            AND reconciliation_id NOT GLOB '*[^0-9a-f]*'),
    staging_digest BLOB NOT NULL CHECK (typeof(staging_digest) = 'blob' AND length(staging_digest) = 32),
    manifest_digest BLOB NOT NULL CHECK (typeof(manifest_digest) = 'blob' AND length(manifest_digest) = 32)
);

CREATE TABLE historical_authority (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    phase TEXT NOT NULL CHECK (phase IN ('prepared','active')),
    archive_id TEXT NOT NULL REFERENCES historical_import_manifest(archive_id) ON DELETE RESTRICT
);

CREATE TRIGGER historical_manifest_insert_once BEFORE INSERT ON historical_import_manifest
WHEN EXISTS (
    SELECT 1 FROM historical_import_manifest
    WHERE archive_id = NEW.archive_id OR authority_epoch = NEW.authority_epoch
        OR reconciliation_id = NEW.reconciliation_id
)
BEGIN
    SELECT RAISE(ABORT, 'Historical manifest identity is reserved');
END;

CREATE TRIGGER historical_manifest_immutable BEFORE UPDATE ON historical_import_manifest
BEGIN
    SELECT RAISE(ABORT, 'Historical manifest is immutable');
END;

CREATE TRIGGER historical_authority_insert_prepared BEFORE INSERT ON historical_authority
WHEN NEW.phase <> 'prepared' OR EXISTS (SELECT 1 FROM historical_authority)
BEGIN
    SELECT RAISE(ABORT, 'Historical authority must be prepared once');
END;

CREATE TRIGGER historical_authority_update_active BEFORE UPDATE ON historical_authority
WHEN OLD.phase <> 'prepared' OR NEW.phase <> 'active' OR NEW.archive_id <> OLD.archive_id
BEGIN
    SELECT RAISE(ABORT, 'Invalid historical authority transition');
END;

CREATE TRIGGER historical_authority_delete_prepared BEFORE DELETE ON historical_authority
WHEN OLD.phase = 'active'
BEGIN
    SELECT RAISE(ABORT, 'Active historical authority cannot be deleted');
END;
~~~

### What each table owns

| Table | Purpose and material columns |
| --- | --- |
| historical_archive | Capture identity and unique source fence epoch bind the attempt to the specific storage key. Codec version, presence, code-unit length and SHA-256 distinguish absent, empty and all present inputs. |
| historical_archive_chunk | Capture FK and chunk index address the only verbatim payload copy. Composite PK and BLOB limits bound transport. Contiguity, exact length and hash are verified over the whole archive. |
| historical_source_node | Capture and pre-order node ID provide a stable occurrence handle. Parent and sibling index locate ordered children. Name occurrence distinguishes decoded aliases. Key/value ranges address the original string and value kind determines typed inspection. Parent/index uniqueness and the parent FK support ordered traversal. |
| historical_item | An existing node gains a bounded domain kind, disposition and optional direct canonical-alias link. The kind index pages each domain in node order. Compatibility reads use these nodes and typed decisions. |
| historical_binding | One immutable origin-to-target mapping per node and target, with a canonical primary-key tuple and generated flag. Uniqueness prevents two canonical records claiming one target in the same archive. Live entities may later change or disappear. |
| historical_field_decision | A versioned field code and occurrence index identify a decision under an owner node. Value/witness FKs trace observed and duplicate evidence. Disposition, evidence state and rule code control provenance, safe projection and coverage. Ordinary unambiguous fields use the versioned mapping dictionary. |
| game_history_order | One high-water position per Classic or Standard lane. Equal positions across lanes or versus revisions are harmless. CAS advancement shares the gameplay transaction and rollback. |
| classic_winning_undo | One exact workspace, top Undo token and session triple, referencing the frame, session and current workspace context. The new unique workspace index backs the deferred context FK. Source provenance lives in the corresponding verified bindings. |
| historical_import_manifest | One certificate per capture. Unique authority epoch identifies the SQLite incarnation and reconciliation ID identifies its certificate. Schema, mapping, importer and verifier versions describe the format and rules. Baseline provides the only stored floor source in 005. Stage and manifest hashes certify accepted state and metadata. |
| historical_authority | Singleton pointer to the manifest and phase prepared/active. Triggers guard initial insertion, activation direction and deletion. A prepared abort requires proof of no active authority; switching writers also needs the independent fence and a guarded application transaction. |

### Constraints enforced by the staged writer and verifier

- Insert archive and reserved chunks, source nodes parent-first in pre-order, canonical items before linked duplicates (both can be inserted in one transaction), then bindings and field decisions. Verify every duplicate link points directly to an independently proven canonical item of the same kind. Reject chains, cycles and semantic mismatches, including unresolved duplicate known fields and unknown members that can affect interpretation. Prefer the actual matches-array occurrence for a proven X01 alias even if currentMatch has the lower node ID. Match collection membership and position come from that array. Verify each node's kind, parent containment, sibling/member occurrence and source bounds by independent traversal. Map the active copy's distinct open leg separately.
- Binding keys are bare UTF-16LE of a canonical JSON array of primary-key parts in schema order. Use target-specific key schemas with exact strings and safe integers, including composite match/leg/visit IDs, workspace singleton integer 1 and Classic frame workspace ID plus token. Keys over 65,536 encoded bytes stay compatibility-only or block an editable workspace. An imported Classic workspace ID is the lowercase hex of SHA-256(domain separator ASCII DartsTracker/classic-workspace/1 + 00, raw 16-byte capture ID, LE64 roster node ID), prefixed classic-import-. Reserve that roster-node binding before staging. If recovery of an already-committed X01 checkout is approved and requires a new open leg, bind the generated leg to the currentLegId member as its recovery anchor. Use ASCII DartsTracker/x01-recovered-leg/1 + 00, the same capture-ID and LE64-node framing, and prefix x01-recovered-. Bind the original committed leg from its own occurrence and prove they are distinct. An ID collision stops staging. Retries reuse the reservations. Bindings record immutable import origin and can outlive operational Undo/deletion. Before preparation verify every binding against its source and destination; the verifier also validates all target-table/role combinations. Use the binding to trace both the Classic winning frame and session without copying source pointers to the live link.
- A reviewed mapping-version dictionary fixes field codes, location shapes, type/optionality, domain rights and rule codes. Evidence index 0 denotes the first field decision, then indexes increment in source order for duplicate occurrences or children of a collection (location is always available from value_node). Field coverage is counted from this dictionary and reconciled against source member inventory. Persist exceptions, scoped derivations, normalized values whose provenance would otherwise be lost, duplicate witnesses, and all typed compatibility facts needed for a view. Unambiguous exact mappings can be accounted for by the dictionary and binding. Root metadata and collection fields may attach directly to source nodes. Distinguish false from zero through kind. An unresolved outcome/date/identity remains excluded even when a neighbouring value is usable. No free-form field name/value store is required.
- Read-only compatibility records are the historical_item rows with their approved decision set and bounded, versioned decoders over the referenced source spans. Serve typed X01 historical, Classic aggregate or Standard replay-prefix views. No default-filled live entity and no copied raw JSON are required. Resolve names via a unique verified source player or sanitized source rendering. The verifier checks dictionary coverage, duplicate and landing evidence, source membership, excluded denominators, exact spans and source/foreign-key joins. Orphan occurrences and conflicting identities remain independently accessible by capture and node.
- The manifest covers the exact capture plus a certified stage. For codec 1 digest framing, use ordered JSON arrays, minimal integer decimal form, no whitespace, ECMAScript JSON string escaping and a tagged array ["blob", lowercaseHex] for BLOB values. Text stays a JSON string, so an unexpected BLOB could never hash as equivalent text. Encode as raw UTF-16LE. Stage SHA-256 streams ASCII DartsTracker/stage/1 plus 00, then frames with unsigned LE64 byte length followed by encoded item. For each covered table, encode a header array of table name, an array of columns in migration order, and row count, followed by one array per row in primary key order. Use the final schema's column declarations, including added columns at the end. Sort integer keys numerically and UTF-8 text keys with SQLite BINARY on UTF-8 databases. BLOB keys use unsigned byte order. Require each column's declared storage class or permitted SQL NULL, and validate safe integer and transport constraints before framing and represent SQL NULL explicitly. Cover the following tables in this fixed order: players, x01_matches, x01_match_players, game_revision, command_receipts, x01_legs, x01_visits, x01_visit_darts, x01_workspace, x01_workspace_scores, x01_workspace_darts, classic_sessions, classic_results, classic_workspace, classic_workspace_players, classic_undo, practice_format, practice_sessions, practice_participants, practice_attempts, practice_workspace, historical_source_node, historical_item, historical_binding, historical_field_decision, game_history_order, classic_winning_undo. The receipts header has zero rows at the baseline. The archive header and byte payload are covered by source digest plus manifest. Manifest SHA-256 uses ASCII DartsTracker/manifest/1 plus 00 followed by one length-framed array of capture ID, source key, fence epoch, codec version, presence, length in code units, source digest hex, authority epoch, schema/mapping/importer/verifier versions, B, F, reconciliation ID and staging digest hex. F is derived from B in 005. Independently reproduce the digest after reopening. After activation that digest certifies the original baseline; the live state will advance.
- 005 can upgrade an existing schema-4 isolated SQLite dataset in verification. Keep history positions and seed the allocators from those positions. Backfill a completed Classic workspace link only after proving the former equality, exact top winning frame, workspace/session keys and coherent winner. Insert one validated workspace/token/session tuple in the 005 migration transaction before enabling the new reader. Roll back on an invalid editable result. Skip the backfill when there is no completed workspace. An existing SQLite dataset can continue in the schema-4 receipt protocol only under explicit isolated, never-imported ownership. Pre-existing live SQLite authority, history or receipts prohibit adoption of the imported baseline.
- Keep the staging database private and unpublished, with a reserved staging identity matched to the capture and fence. First entry needs revision 0, default Practice format, empty game and command tables, zero history counters and no authority. A resumed stage verifies its private reservation, fence, source digest and all previously committed ranges. If the baseline write committed before certification, reopen that same stage, verify B and the still-empty receipts, and re-run independent verification; do not reset revision to zero or run the baseline compare-and-set twice. Commit the baseline, freeze staging under exclusive ownership, then independently reopen it and verify every byte and projection. Guard and publish the manifest plus prepared pointer in a single transaction. The owner treats certified manifests and archives as immutable and the pointer is the only SQL authority selector. SQLite lifecycle triggers guard direct insertion, retargeting, replacement and downgrade of the pointer. Semantic fence, digest and manifest checks precede the later activation CAS under the same ownership. Prepared state grants no gameplay authority. A mismatch or ambiguous commit requires reopen and read-back, with writes locked while state remains uncertain.

### Live schema impact and ordered reads

No existing 001–004 table requires a physical rebuild in this proposal. Keep strict required X01 summaries, Classic result fields and Practice discriminators for eligible imports and use compatibility projections for the rest. Classic proof and independent order need reader and writer changes even though the old columns remain:

- For Classic and Standard, seed history_position from the original history index plus one. Use the original occupied positions for compatibility-only entries and reserve the full count as last_position. When a live command adds one history entry, allocate last_position + 1 by compare-and-set in its gameplay/receipt transaction and bind it into history_position. Use the live table as the sole source of membership and current position for a normalized record, including Standard winning Undo (NULL) and re-finish (a newly allocated position). An imported binding supplies origin and cannot republish an absent normalized row. Compatibility-only rows use their original positions. Include separate mixed-order and deletion acceptance tests at 2.6a.2.
- For archived X01 and players use source node siblings and the kind index for import order, with source array entries authoritative even when a proven alias was serialized first. Preserve raw leg and visit sequence independently of display sort. A newly created X01 match with no source binding uses the existing live query order. A normalized root that is removed suppresses its origin, aliases and any diagnostic compatibility children in normal history. Read-only records that never had a normalized root remain accessible by source occurrence, subject to the later deletion policy. Reserve mapped history-root IDs for the epoch so a new record cannot accidentally inherit an old binding after deletion. A continued Standard session keeps its same ID and is not a new allocation. Missing required summaries use read-only projections. An incomplete editable match is a blocker until a safe correction path is approved.
- Classic workspace restoration joins classic_winning_undo and verifies the currently linked completed_session_id, exact top winning frame and session workspace. Remove the old comparison between session history_position and workspace input_revision. Insert the link for new wins atomically with session and workspace completion. Undo must require the guarded exact link and verify the frame and winner, clear the workspace result pointer, delete the link/frame and delete that one session by ID plus workspace ID. If the Classic workspace is reset or replaced, frame cascade drops the link and the result stays in history. A result may never be chosen by its array suffix or timestamp alone.
- Standard practice_format is raised to the exact validated supported source payload version. A v1 source remains v1 even if all v1 sessions are read-only until the first qualifying live upgrade. An absent supported payload uses the existing v1 operational default with recorded source absence. For an approved unsupported historical-only payload, initialization of writable Standard requires a separate user/architectural decision with that original payload preserved read-only. practice_sessions.evidence_revision is a cache guard; preserve trigger increments during import, verify safe bounds, and never interpret it as observed history.

## Bootstrap and command recovery decision

Start with an empty, isolated database paired with the reserved capture. Let D be the length of the independently validated playable suffix of the Classic Undo stack, with 0 ≤ D ≤ 500. Verify each reverse transition's exact actor, cursor, hit/miss, changed state and unchanged players. A winning frame must reproduce the terminal state and result, with the original history index sessionsLength pointing at exactly one appended summary for that workspace. Verify identity, roster, order, counters, maximum and time. An ambiguous result stays in history and its unsafe Undo is withheld. If loss of an editable frame or result would change the user's recovery options, block automatic cutover.

Set B = max(1, D). In the guarded private stage, CAS game_revision from 0 to B, with zero receipts. Initialize every admitted workspace token to B. Classic playable frames get consecutive keys B−D+1 through B from bottom to top. A Standard completed review points at its existing session, with token B and one existing history position. Each token is scoped by epoch and domain identity. Multi-mode workspaces legitimately share B. Set each history allocator to the length of its trusted original collection, reflecting source order even for compatibility-only entries. Receipt floor F = B is inclusive and derived from the single manifest value. When D = 0 and history is empty, B = F = 1 and the first possible receipt is 2.

At recovery read authority, installation binding, revision R, pending entry and both receipt lookups coherently. Validate pending identity and version, then require active same-epoch authority with 1 ≤ B = F ≤ R and an exact expected revision E in [B, MAX_SAFE_INTEGER−1]. Wrong, absent or stale epochs and pre-baseline commands stay quarantined without dispatch or cleanup. An expected revision above R is uncertain. For admitted E compute S = E + 1. The v2 receipt in command_content is an exact canonical JSON array [2, authorityEpoch, repository, kind, E, normalizedMutation] with command_id stored separately. Validate the repository-specific argument tuple and serialization, the epoch, and the actual row's slot. Exact retry reuses the original durable command, whose encoding also preserves application-level details such as an explicit undefined clear.

| Admissible lookup after scope checks | Classification |
| --- | --- |
| Both lookups agree on an exact same-ID canonical receipt at S and F < S ≤ R | Original commit. Reconcile its acknowledgement once. Keep gameplay writes locked if an independent readiness check fails. |
| S ≤ R with no valid S occupant, or any directly queried malformed or contradictory receipt | Receipt gap or corruption. Keep mutations and unresolved pending work locked, including when an unrelated ID lookup returned a conflict. |
| A valid but different same-ID receipt and a coherent expected slot | Conflict for an unsealed, unacknowledged command only. If sealed or claimed committed, keep the mismatch quarantined. |
| F < S ≤ R and a valid different receipt occupies S, with no matching ID | Stale for unsealed, unacknowledged work. Clear only that settled slot and refresh. |
| E = R, both lookups empty, unsealed and unacknowledged, domain and interval verified | Eligible for an explicit retry of the same bytes under guarded epoch, lease and revision. If the domain input is definitively invalid, reject without retry. |
| Any sealed or acknowledged claim without an exact matching receipt, or unverified relevant storage evidence | Uncertain. Preserve and lock. |

The comparisons E = R and E < R make vacancy-at-current and advanced-gap branches disjoint. Verified exact, competing and vacant occupancy are mutually exclusive. Any observed missing slot above F remains detectable. Establish a coherent streaming occupancy and canonical validation of all rows in (F, R] when taking ownership and after ambiguous storage. Unique revision plus R − F valid rows proves continuity. A receipt at or below F or above R is corruption under 005. An unrelated detected defect keeps writes locked even if a separately verified exact commit can settle its own acknowledgement. The current repository verifier, receipt-only probe and coordinator require changes for these rules. A future compaction policy may extend the floor only after separate approval.

Revisions and other integral counters must remain within JS safe integers. At R = MAX_SAFE_INTEGER, deny mutations and still allow reconciliation of a valid final receipt where E = R−1. Guard individual history, ordinal, evidence and tally increments before writes. A failed limit or CAS rolls back the whole transaction, including its revision and receipt. An exhausted history lane only blocks commands that need an allocation in that lane. The proposed bootstrap itself never exceeds 500.

### Example with the first three commands

Import 44 X01 matches, a Manual pending checkout, eight Classic positions (two compatibility-only) with three usable Undo frames, and a Standard review at original history position 120,000. Set B = F = 3, Classic frames 1–3, and all workspace tokens 3. Classic and Standard high-water positions are 8 and 120,000. There are no receipts.

| New command | Preconditions | Outcome |
| --- | --- | --- |
| Hide an existing player | E = 3 and stable player identity | Receipt 4. Existing workspace tokens stay 3. |
| Undo the reviewed Standard result | E = 4, session review token 3, proven last winning attempt | Receipt 5. The same session becomes active with token 5, its original terminal membership is removed, and nextOrdinal is unchanged. The allocator stays 120,000. A later finish takes 120,001. |
| Record a winning Classic dart | E = 5, Classic token 3, valid actor and cursor | Receipt 6. The new frame and workspace token are 6, history position is 9, and the link identifies that exact result. A later Undo removes only that result and leaves the high-water position at 9. |

An X01 draft can keep gameplay token 3 through all three commands, with a fresh current global expected revision for a new command. Missing slot 5 when R = 6 is a fault. Absence of slot 3 says nothing about eligibility for a pre-baseline command. A pending command from another database incarnation cannot retry even if both its expected revision and workspace token happen to match.

## Compatibility, blockers and retention decisions

| Evidence | Preservation, stats and admission |
| --- | --- |
| X01 visit with missing summary or a disputed dart, such as score 20 paired with D20 | Retain original positions and both values. A read-only projection can use a proven individual score independently of its disputed landing. Withhold invented summary, double-out and counts from ambiguous slots. The full source denominator includes excluded visits. A score-only reachable Undo with no validated before-state or safe visit-level correction blocks editable cutover. |
| Earliest X01 padded visit total, bust attempted total 80 or checkout from 81 | Keep the source tokens and supported aggregate and legacy outcome. Zero padding does not contribute darts or misses. A verified unchanged balance can support derived zero credit on bust. Checkout under the permissive rule gives no modern finishing double, conversion or fastest-leg evidence. |
| Unknown player reference, duplicate IDs or ambiguous archive/current X01 copies | Keep each occurrence and usable isolated facts. Never merge by name or assign an actor. An ambiguity affecting live participants, scores, archive identity or correction blocks cutover. |
| Manual pending checkout/bust or stranded committed checkout | Preserve the editable draft only if the noncommit boundary and state replay are exact. A committed checkout requires uniquely verified terminal evidence and an exact archive link before staged progression. Generated next-leg identity is operational. A missing historical finish time stays unavailable. An unapproved repair or conflict blocks cutover. |
| Older Classic aggregate or v4 migrated one-player shape with empty hit map | Show proved session-wide totals as such. Winner, zero default, missing hits and missing original roster are separate evidence states. A modern per-player result requires per-player evidence. A winning frame with ambiguous suffix remains read-only. |
| Standard unsupported rules or a partial replay | Preserve opaque payload or classify a verified prefix under known rules, then stop. Report classified/total raw attempts and detailed/eligible coverage with the quarantined suffix. Show no verified terminal result from an incomplete replay. Opaque or contradictory current/review state blocks cutover. |
| Unknown fields, malformed source and capacity failures | Preserve bytes and original positions. Fields with unambiguous impact can be kept outside typed views. A document that cannot be fully parsed, an unverified acquisition, or an unknown member that may contain an editable domain blocks preparation pending review. |

Before production, resolve native BLOB/bind portability, signed in-place upgrade, exclusive source-writer fencing, old binary downgrade/restore behavior, staged/reopened verifier agreement and disposition of every blocked live state. A legacy queue cannot fence another process or unaware version. An active authority remains selected across interruptions and failures. An uncertain fence or restore locks both writer paths. The following policy choices also need approval.

| Decision | Required outcome before cutover |
| --- | --- |
| Ordinary history deletion | X01 matches and legs, and future Classic/Standard results, have exact scoped deletion semantics. Respect any live link or review. Suppress normalized origins in current history after deletion. Give compatibility-only records an addressable source-occurrence deletion operation. Raw archive bytes and command history can remain during ordinary deletion under the approved policy. |
| Archive retirement and selective erasure | Set the retention, access and export window. A shared full-envelope archive requires authenticated retirement of the original and its copies to erase one of its records. Preserve unrelated evidence as separately verified sanitized derivatives and keep the authority distinguishable from corruption. Current active schema pins the original. |
| Pending commands and receipts | Keep the exact unresolved slot and both acknowledgement and successor-occupancy proof. Retain all receipts above the floor until a reviewed checkpoint or epoch transition can preserve recovery. Approve exact boundaries for redaction and deletion of linkable receipt content. |
| Whole-data erasure, backups and restores | Retire source, archives, original/derived tables, receipts, journal, paired installations and retained backups/exports within the approved boundary. Restore with an explicitly paired fresh authority epoch and detect superseded copies, including interrupted erasure. Approve guarantees for SQLite pages, freelist, WAL, SHM and device backups after testing cleanup and crash behavior. |

## Recommended sequence

| Stage | Approval and exit gate |
| --- | --- |
| 2.6a.2 | Approve this packet, then implement only isolated 005 schema, backfill proof, history allocators and authority-aware receipt/recovery contract tests. Add compatibility membership and final-result linking cases. Preserve the production AsyncStorage path. |
| 2.6a.3 | Build the bounded archival/indexing and fixture-driven staging path, including idempotent reservation, exact typed mappings and compatibility projections. Rehearse over-budget and interrupted stages with synthetic sources. |
| 2.6a.4 | Independently verify source spans, mapping coverage, calculator denominators, keys, replay, interval receipts and persisted manifests. Exercise crash, corruption and restart with synthetic stores. Implement any approved same-database journal as a separately verified component. |
| 2.6a.5 | Rehearse synthetic signed mobile upgrades, fence/activate, low capacity, performance, cleanup and restore. Obtain explicit approval of retention and erasure guarantees and a separate production cutover decision. |

## Verification and checkpoint

| Check | Review result |
| --- | --- |
| Starting commit and tree | Reviewed a0499934e1409cb4877746deb873658c00881902, whose parent is b9d62e3d7a5092b21bd2a306cc0811d206a27302, in build/review-worktrees/milestone-2.6a.1 on feat/milestone-2.6a.1. |
| Tests | 304/304 on Node 22.17.0 and Node 24.16.0. This preserves the 295 previous tests and adds nine checks. The catalogue contains 38 synthetic inputs. Focused repository, coordinator, startup, schema and fixture verification passed 108 tests. |
| TypeScript and whitespace | npx tsc --noEmit and git diff --check passed. |
| Existing historical browser audit | Passed against the isolated production Web export in a fresh Chrome profile. It reproduced 3/2/1 match counts in time windows, one inner bull and six partial recorded darts, with zero uncaught browser errors. |
| Schema and authority safety | The proposed SQL runs only inside disposable in-memory SQLite tests. The registered migrations and 001–004 files are unchanged. Startup hydration and the Web bundle use AsyncStorage, with no SQLite repository wired into game startup. All saved-game inputs were synthetic. |
| Primary checkout and reviewed commit | Primary checkout remains at 618d3835219f21afa4c64035b7ab88a29e98d322. RootNavigator.tsx SHA-256 before and after review is EC3B065D3808059398ED443E9393E8D627107D34AFA9A3235994CB811DE323DD. The reviewed checkpoint is the local commit containing this packet on feat/milestone-2.6a.1. Its exact ID accompanies the packet and can be recovered with git log -1 -- src/database/repositories/historical-import-schema.md. No push was performed. |

The automated run proves fixture parity, SQL constraints and selected recovery decision cases. It leaves native behavior, full normalizer verification and production cutover for the approved later stages.
