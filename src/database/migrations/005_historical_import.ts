// These rows are static evidence for the certificate even after gameplay has advanced.
const certifiedEvidenceGuards = [
    'historical_archive', 'historical_archive_chunk', 'historical_source_node',
    'historical_item', 'historical_binding', 'historical_field_decision',
].flatMap(table => {
    const guard = (reference: 'OLD' | 'NEW') => `EXISTS (
        SELECT 1 FROM historical_import_manifest m
        WHERE m.archive_id = ${reference}.archive_id${table === 'historical_archive' ? `
            OR m.archive_id = (SELECT archive_id FROM historical_archive WHERE source_fence_epoch = ${reference}.source_fence_epoch)` : ''}
    )`;
    return (['INSERT', 'UPDATE', 'DELETE'] as const).map(event => {
        const condition = event === 'INSERT' ? guard('NEW') : event === 'DELETE' ? guard('OLD') : guard('OLD') + ' OR ' + guard('NEW');
        return `CREATE TRIGGER ${table}_certified_no_${event.toLowerCase()} BEFORE ${event} ON ${table}
WHEN ${condition}
BEGIN
    SELECT RAISE(ABORT, 'Certified historical evidence is immutable');
END;`;
    });
}).join('\n');

/** Immutable migration. Historical evidence is certified outside SQL. */
export const historicalImportSchema = `
CREATE TABLE historical_archive (
    archive_id TEXT PRIMARY KEY NOT NULL
        CHECK (typeof(archive_id) = 'text' AND length(archive_id) = 32 AND instr(archive_id, char(0)) = 0 AND archive_id NOT GLOB '*[^0-9a-f]*'),
    source_key TEXT NOT NULL CHECK (source_key = 'darts-tracker-store-v1'),
    source_fence_epoch TEXT NOT NULL UNIQUE
        CHECK (typeof(source_fence_epoch) = 'text' AND length(source_fence_epoch) = 32 AND instr(source_fence_epoch, char(0)) = 0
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
    undo_revision INTEGER NOT NULL CHECK (typeof(undo_revision) = 'integer' AND undo_revision BETWEEN 1 AND 9007199254740991),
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
        CHECK (typeof(authority_epoch) = 'text' AND length(authority_epoch) = 32 AND instr(authority_epoch, char(0)) = 0
            AND authority_epoch NOT GLOB '*[^0-9a-f]*'),
    mapping_version INTEGER NOT NULL CHECK (typeof(mapping_version) = 'integer' AND mapping_version BETWEEN 1 AND 9007199254740991),
    importer_version INTEGER NOT NULL CHECK (typeof(importer_version) = 'integer' AND importer_version BETWEEN 1 AND 9007199254740991),
    verifier_version INTEGER NOT NULL CHECK (typeof(verifier_version) = 'integer' AND verifier_version BETWEEN 1 AND 9007199254740991),
    schema_version INTEGER NOT NULL CHECK (schema_version = 5),
    baseline_revision INTEGER NOT NULL CHECK (
        typeof(baseline_revision) = 'integer' AND baseline_revision BETWEEN 1 AND 9007199254740990
    ),
    reconciliation_id TEXT NOT NULL UNIQUE
        CHECK (typeof(reconciliation_id) = 'text' AND length(reconciliation_id) = 32 AND instr(reconciliation_id, char(0)) = 0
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
WHEN OLD.phase <> 'prepared' OR NEW.phase <> 'active' OR NEW.archive_id IS NOT OLD.archive_id OR NEW.singleton IS NOT OLD.singleton
BEGIN
    SELECT RAISE(ABORT, 'Invalid historical authority transition');
END;

CREATE TRIGGER historical_authority_delete_prepared BEFORE DELETE ON historical_authority
WHEN OLD.phase = 'active'
BEGIN
    SELECT RAISE(ABORT, 'Active historical authority cannot be deleted');
END;

CREATE TRIGGER historical_manifest_no_delete BEFORE DELETE ON historical_import_manifest
BEGIN
    SELECT RAISE(ABORT, 'Historical manifest is immutable');
END;

CREATE TRIGGER game_history_order_no_rewind BEFORE UPDATE ON game_history_order
WHEN NEW.domain IS NOT OLD.domain OR NEW.last_position < OLD.last_position
BEGIN
    SELECT RAISE(ABORT, 'History allocator cannot rewind');
END;

CREATE TRIGGER game_history_order_no_replace BEFORE INSERT ON game_history_order
WHEN EXISTS (SELECT 1 FROM game_history_order WHERE domain = NEW.domain)
BEGIN
    SELECT RAISE(ABORT, 'History allocator already exists');
END;

CREATE TRIGGER game_history_order_no_delete BEFORE DELETE ON game_history_order
BEGIN
    SELECT RAISE(ABORT, 'History allocator cannot be deleted');
END;

${certifiedEvidenceGuards}
`;
