# Proposed historical import schema and recovery contract

Milestone 2.6a.1 review draft. The [source inventory](historical-source-inventory.md) defines eligible evidence. The [acceptance plan](historical-import-acceptance.md) defines production gates.

## Exact source capture

Call AsyncStorage.getItem for the literal key darts-tracker-store-v1 under a future exclusive writer fence, before any hydration adapter or migration. A successful null return is missing. A thrown/rejected read is an acquisition failure and cannot produce a missing capture. Present values include the zero-length string, JSON null, whitespace and malformed input. Assign a random 128-bit capture identity (32 lowercase hex characters) once and durably reserve it under the fence. A retry of the same reserved attempt must prove the same key, fence epoch, presence, length and digest. An independent capture has its own ID even for identical content. Keep source writer fence and database authority epochs separately.

**Codec 1.** Each JS code unit is written as an unsigned 16-bit little-endian value via charCodeAt, without BOM insertion/removal, string normalization, UTF-8 transcoding or surrogate validation. Store the length in code units. The payload is exactly 2 × length bytes, split on even boundaries in ordered BLOB chunks, with the empty byte sequence represented by zero chunks. A missing value has presence 0 and length 0. A present empty value has presence 1 and length 0. This is the value the JS API exposes. Native storage may already have changed the representation before returning the string.

**Digest.** SHA-256 of the concatenation of ASCII DartsTracker/source/1 followed by byte 00, then the source key length as unsigned little-endian 64-bit code-unit count, the UTF-16LE key, one presence byte (00 or 01), unsigned little-endian 64-bit source length in code units, and all payload bytes in chunk order. Store 32 raw digest bytes. Identity is bound separately in the manifest. On write and reopened read, verify storage types, contiguous chunk indexes from zero, 65,536-byte chunks except the final even chunk, exact total length, digest, and decode with bounded fromCharCode batches. Re-encode and compare every byte. At capture also verify all original JS code units against the read-back. This preserves BOM-as-data, whitespace including CRLF, key order, duplicate keys, escape spelling, and raw/escaped lone surrogates. Native Android and iOS must demonstrate the bound BLOB round trip and retrieved JS strings in a synthetic upgrade before real capture.

### Parsing and resource limits

Use a streaming lexer over UTF-16 code units and an iterative JSON grammar walk with per-object member order. Track a zero-based sibling index including every member/array entry, a zero-based occurrence count among equal **decoded** member names, and half-open ranges [start, end) in code units for each value and quoted member key. A path consists of an array index or an object step identified by decoded name and occurrence, rooted at the document node. Store parent/index/ranges instead of copying path strings and decoded names into SQL. For example, the second state.players member and escaped name aliases each have their own path step. Keep properties in ordered lists and compare key code units, including keys like __proto__. There is no object assignment or last-value parsing at this stage. When a shape rule encounters a duplicate of a known member, index all copies and block any inference that depends on choosing one. Ordinary JSON.parse is useful only as a parity oracle on a separate copy.

Require a single JSON value followed solely by JSON whitespace. Preserve lexical form for strings and numbers; validate ranges against their tokens before JS binary64 conversion, including -0, exponent overflow and integer rounding. Record syntax error offsets. A malformed document is opaque for automatic decisions, even if a lexer can show a valid fragment. Duplicate members in an otherwise grammatical document are indexed and evaluated by dependency scope. Null elements and shortened arrays are evidence of their shape, never imputed darts. A skipped known field is accounted for via its absence rule and the full member inventory. For malformed branches a field may be uninspectable rather than absent.

Proposed initial resource ceilings for synthetic proof: archive up to 16,777,216 code units (32 MiB payload), interpret automatically up to 4,194,304 code units, nesting 128, 250,000 nodes, up to 65,536-code-unit individual tokens for typed interpretation, batches of up to 500 index or projection rows. These are explicit versioned safety budgets for native review. Archive bounded oversize cases intact and fail closed before preparation; no truncated archive can have a valid digest. If AsyncStorage itself cannot return the value or a value exceeds the capture budget, preserve the source in place and stop with an acquisition or capacity result. Never clear the key to free space. Preflight disk for archive, indexes, projections, transaction/WAL amplification and reopen verification. Bound peak memory, wall time and cancellation and yield between durable batches. Final verification must inspect every byte of a prepared capture. Bounds protect processing and do not classify a source as empty gameplay.

## Proposed migration 005

The following SQL extends 001–004 without changing their definitions. It installs archive, provenance, ordering allocators, Classic finish linkage and publication metadata. It performs no import, automatically chooses no authority and includes no production journal. All text IDs generated here are intentionally ASCII; originally supplied IDs normalized into domain tables must remain exact. Receipt compaction and archive retirement need separately approved schemas and operations.

~~~sql
CREATE TABLE historical_archive (
    archive_id TEXT PRIMARY KEY NOT NULL CHECK (length(archive_id) = 32 AND archive_id NOT GLOB '*[^0-9a-f]*'),
    source_key TEXT NOT NULL CHECK (source_key = 'darts-tracker-store-v1'),
    source_fence_epoch TEXT NOT NULL UNIQUE
        CHECK (length(source_fence_epoch) = 32 AND source_fence_epoch NOT GLOB '*[^0-9a-f]*'),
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
    value_end INTEGER NOT NULL CHECK (typeof(value_end) = 'integer' AND value_end > value_start),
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
    FOREIGN KEY (archive_id, duplicate_of) REFERENCES historical_item(archive_id, node_id),
    CHECK ((disposition = 'duplicate' AND duplicate_of IS NOT NULL AND duplicate_of < node_id)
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
    target_key BLOB NOT NULL CHECK (typeof(target_key) = 'blob' AND length(target_key) BETWEEN 1 AND 65536),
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

CREATE INDEX historical_items_by_kind
    ON historical_item(archive_id, kind, disposition, node_id);

CREATE TABLE game_history_order (
    domain TEXT PRIMARY KEY NOT NULL CHECK (domain IN ('classic','standard')),
    last_position INTEGER NOT NULL CHECK (
        typeof(last_position) = 'integer' AND last_position BETWEEN 0 AND 9007199254740991
    )
) WITHOUT ROWID;

INSERT INTO game_history_order SELECT 'classic', COALESCE(MAX(history_position), 0) FROM classic_sessions;
INSERT INTO game_history_order SELECT 'standard', COALESCE(MAX(history_position), 0) FROM practice_sessions;

CREATE TABLE classic_winning_undo (
    workspace_id TEXT PRIMARY KEY NOT NULL,
    undo_revision INTEGER NOT NULL,
    session_id TEXT NOT NULL UNIQUE,
    source_archive_id TEXT,
    source_session_node INTEGER,
    FOREIGN KEY (workspace_id, undo_revision) REFERENCES classic_undo(workspace_id, input_revision) ON DELETE CASCADE,
    FOREIGN KEY (session_id, workspace_id) REFERENCES classic_sessions(id, workspace_id) ON DELETE RESTRICT,
    FOREIGN KEY (source_archive_id, source_session_node) REFERENCES historical_item(archive_id, node_id),
    CHECK ((source_archive_id IS NULL AND source_session_node IS NULL)
        OR (source_archive_id IS NOT NULL AND source_session_node IS NOT NULL))
);

CREATE TABLE historical_import_manifest (
    archive_id TEXT PRIMARY KEY NOT NULL REFERENCES historical_archive(archive_id) ON DELETE RESTRICT,
    mapping_version INTEGER NOT NULL CHECK (typeof(mapping_version) = 'integer' AND mapping_version > 0),
    importer_version INTEGER NOT NULL CHECK (typeof(importer_version) = 'integer' AND importer_version > 0),
    verifier_version INTEGER NOT NULL CHECK (typeof(verifier_version) = 'integer' AND verifier_version > 0),
    schema_version INTEGER NOT NULL CHECK (schema_version = 5),
    baseline_revision INTEGER NOT NULL CHECK (
        typeof(baseline_revision) = 'integer' AND baseline_revision BETWEEN 1 AND 9007199254740990
    ),
    reconciliation_id TEXT NOT NULL UNIQUE
        CHECK (length(reconciliation_id) = 32 AND reconciliation_id NOT GLOB '*[^0-9a-f]*'),
    staging_digest BLOB NOT NULL CHECK (typeof(staging_digest) = 'blob' AND length(staging_digest) = 32),
    manifest_digest BLOB NOT NULL CHECK (typeof(manifest_digest) = 'blob' AND length(manifest_digest) = 32),
    UNIQUE (archive_id, baseline_revision)
);

CREATE TABLE historical_authority (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    phase TEXT NOT NULL CHECK (phase IN ('prepared','active')),
    archive_id TEXT NOT NULL,
    authority_epoch TEXT NOT NULL UNIQUE
        CHECK (length(authority_epoch) = 32 AND authority_epoch NOT GLOB '*[^0-9a-f]*'),
    baseline_revision INTEGER NOT NULL,
    receipt_floor INTEGER NOT NULL,
    FOREIGN KEY (archive_id, baseline_revision)
        REFERENCES historical_import_manifest(archive_id, baseline_revision) ON DELETE RESTRICT,
    CHECK (typeof(receipt_floor) = 'integer' AND receipt_floor = baseline_revision)
);
~~~

### Constraints enforced by the staged writer and verifier

- Insert archive and reserved chunks, source nodes parent-first in pre-order, canonical items before linked duplicates, then bindings and field decisions. Lower node ID is the stable canonical occurrence when copies are independently equivalent; semantic validation checks all links. Each node's kind, parent containment, sibling/member occurrence and source bounds are verified against independent traversal. Duplicate items share the canonical binding through their link. Where a matching active copy has a separate open leg, map that subtree independently.
- Binding keys are the payload of codec 1 (bare UTF-16LE) applied to a canonical JSON array of primary-key parts in schema order, with exact strings and safe integers. Use target-specific key schemas, including composite match/leg/visit IDs, workspace singleton integer 1 and Classic frame workspace ID plus token. An imported opaque Classic workspace ID is the lowercase hex of SHA-256(domain separator ASCII DartsTracker/classic-workspace/1 + 00, raw 16-byte capture ID, unsigned 64-bit little-endian source node ID), prefixed classic-import-. Use the workspace roster node as the anchor and reserve its binding before staging domain rows. An ID collision stops staging; retries reuse the binding. Bindings describe immutable import origin. They may outlive later operational Undo/deletion, so they deliberately have no generic SQL FK to mutable domain rows. Verify every binding against both source and destination before preparation. If a source maps to a session and its workspace pointer, both bindings refer to that one session.
- A reviewed mapping-version dictionary fixes field codes, location shapes, type/optionality, domain rights and rule codes. Evidence index 0 denotes the first field decision, then indexes increment in source order for duplicate occurrences or children of a collection (location is always available from value_node). Field coverage is counted from this dictionary and reconciled against source member inventory. Persist exceptions, scoped derivations, normalized values whose provenance would otherwise be lost, duplicate witnesses, and all typed compatibility facts needed for a view. Unambiguous exact mappings can be accounted for by the dictionary and binding. Root metadata and collection fields may attach directly to source nodes. Distinguish false from zero through kind. An unresolved outcome/date/identity remains excluded even when a neighbouring value is usable. No free-form field name/value store is required.
- Read-only compatibility records are the historical_item rows with their approved decision set and bounded, versioned decoders over the referenced source spans. Serve typed X01 historical, Classic aggregate or Standard replay-prefix views. No default-filled live entity and no copied raw JSON are required. Resolve names via a unique verified source player or sanitized source rendering. The verifier checks dictionary coverage, duplicate and landing evidence, source membership, excluded denominators, exact spans and source/foreign-key joins. Orphan occurrences and conflicting identities remain independently accessible by capture and node.
- The manifest covers the exact capture plus a certified stage. For v1 digest framing, encode canonical JSON arrays with fixed field orders and positional schema (no unordered objects), minimal integer decimal form, no whitespace, ECMAScript JSON string escaping, and BLOBs represented by lowercase hex. Encode as codec 1 raw UTF-16LE. Stage SHA-256 streams a fixed ASCII DartsTracker/stage/1 plus 00; each encoded item is framed with its byte length as unsigned LE64. Items are a fixed table-name header then projected rows with columns in migration/dictionary order, sorted by primary key (integers numerically, text lexicographically by UTF-16 code units, BLOBs by bytes). Cover all source nodes/items/bindings/decisions, all game and workspace tables including Classic finish linkage/order allocators, game_revision and the empty receipts set; represent SQL NULL explicitly. Manifest SHA-256 uses ASCII DartsTracker/manifest/1 plus 00 followed by the same framing for one array containing capture ID, source key, source epoch, codec version, presence, code-unit length, source digest hex, authority epoch, schema/mapping/importer/verifier versions, baseline, floor, reconciliation ID and staging digest hex in that order. A fresh independent read after reopen must reproduce these values. After activation, the stage digest certifies that historical baseline, while authorized live commands can change the gameplay tables.
- 005 may preserve an existing schema-4 **isolated** SQLite dataset in verification. Keep existing history positions/counters. A completed Classic workspace from 004 may get a link with no source archive only after proving the former equality and validating the exact top winning frame, workspace/session foreign keys and coherent winner. Do that data backfill in the 005 migration transaction before enabling the new reader; fail and roll back on a bad editable result. Require one matched query result for a linked workspace; migrate none when no completed workspace exists. This is separate from importing AsyncStorage. A pre-existing live SQLite authority/history/receipt prevents adopting the import baseline using this plan.
- Keep the staging database private and unpublished. The first stage requires a logically empty game database with revision 0, default format, zero history counters and no command rows, workspaces or prior authority. A resumed stage requires the same reserved attempt, source fence and digest. After preliminary batches, commit the guarded baseline writes and freeze staging under exclusive ownership. At this point there is no authority marker. Independently reopen the staged database and verify every byte and projection. In a guarded SQLite transaction revalidate the certified stage and write its manifest and the matching prepared marker together. If that transaction's outcome is ambiguous, reopen and compare the full evidence before proceeding. Before later activation recheck that same prepared marker and CAS it to active while holding the still-valid source fence. An active marker sticks for that epoch. Compare and guard the archive, manifest and reconciliation identities in the same batch. A mismatch or lost return requires reopen and read-back with both writer paths locked while authority is uncertain.

### Live schema impact and ordered reads

No existing 001–004 table requires a physical rebuild in this proposal. Keep strict required X01 summaries, Classic result fields and Practice discriminators for eligible imports and use compatibility projections for the rest. Classic proof and independent order need reader and writer changes even though the old columns remain:

- For Classic and Standard, seed history_position from the original history index plus one, leaving gaps where a row is compatibility-only. Keep those rows in the same ordered view by source position. At bootstrap initialize each game_history_order.last_position to the full count of original archive items in that domain, including quarantined positions when trustworthy. When a live command adds one history entry, allocate last_position + 1 by compare-and-set in its gameplay and receipt transaction, and bind that number into history_position. Undo removes membership without reallocating the number. A reopened Standard review that finishes again obtains a new position. Existing positive SQL checks and unique indexes work without coupling order and revisions.
- For archived X01 matches and players use source node siblings and the existing kind index for import-order views. Preserve raw leg and visit sequence independently of any projection sort. Any later live item has no historical binding and uses its existing live order/query, or a separately labelled current sort view. Archived/active copies in the import view share their single proven archive origin. Scores, starts and terminal data with missing required values stay in the compatibility projection for the affected archived match. An incomplete editable match is a blocker until a safe correction path is approved.
- Classic workspace restoration joins classic_winning_undo and verifies the currently linked completed_session_id, exact top winning frame and session workspace. Remove the old comparison between session history_position and workspace input_revision. Insert the link for new wins atomically with session and workspace completion. Undo must require the guarded exact link and verify the frame and winner, clear the workspace result pointer, delete the link/frame and delete that one session by ID plus workspace ID. If the Classic workspace is reset or replaced, frame cascade drops the link and the result stays in history. A result may never be chosen by its array suffix or timestamp alone.
- Standard practice_format is raised to the exact validated supported source payload version. A v1 source remains v1 even if all v1 sessions are read-only until the first qualifying live upgrade. An absent supported payload uses the existing v1 operational default with recorded source absence. For an approved unsupported historical-only payload, initialization of writable Standard requires a separate user/architectural decision with that original payload preserved read-only. practice_sessions.evidence_revision is a cache guard; preserve trigger increments during import, verify safe bounds, and never interpret it as observed history.
