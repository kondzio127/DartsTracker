/** Fresh installation identity and same-file command recovery. */
export const freshGameStoreSchema = `
CREATE TABLE game_store_identity (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    authority_epoch TEXT NOT NULL UNIQUE CHECK (typeof(authority_epoch) = 'text'
        AND length(authority_epoch) = 32 AND authority_epoch NOT GLOB '*[^0-9a-f]*')
);

CREATE TRIGGER game_store_identity_no_update BEFORE UPDATE ON game_store_identity
BEGIN SELECT RAISE(ABORT, 'Game store identity is immutable'); END;
CREATE TRIGGER game_store_identity_no_delete BEFORE DELETE ON game_store_identity
BEGIN SELECT RAISE(ABORT, 'Game store identity is immutable'); END;
CREATE TRIGGER game_store_identity_no_replace BEFORE INSERT ON game_store_identity
WHEN EXISTS (SELECT 1 FROM game_store_identity)
BEGIN SELECT RAISE(ABORT, 'Game store identity is immutable'); END;

ALTER TABLE command_receipts ADD COLUMN acknowledged INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(acknowledged) = 'integer' AND acknowledged IN (0, 1));

CREATE TABLE pending_game_command (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    authority_epoch TEXT NOT NULL REFERENCES game_store_identity(authority_epoch)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
    command_id TEXT NOT NULL CHECK (length(command_id) > 0),
    repository TEXT NOT NULL CHECK (repository IN ('player', 'x01', 'classic', 'standard-practice')),
    expected_revision INTEGER NOT NULL CHECK (
        typeof(expected_revision) = 'integer' AND expected_revision BETWEEN 0 AND 9007199254740990
    ),
    format INTEGER NOT NULL CHECK (format = 1),
    command_bytes BLOB NOT NULL CHECK (typeof(command_bytes) = 'blob' AND length(command_bytes) > 0),
    sealed_receipt_id TEXT REFERENCES command_receipts(command_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CHECK (sealed_receipt_id IS NULL OR sealed_receipt_id = command_id)
);

CREATE TRIGGER pending_game_command_pins_receipt BEFORE DELETE ON command_receipts
WHEN EXISTS (
    SELECT 1 FROM pending_game_command p
    WHERE p.command_id = OLD.command_id OR p.expected_revision + 1 = OLD.committed_revision
)
BEGIN SELECT RAISE(ABORT, 'Receipt is needed by a pending command'); END;

CREATE TRIGGER command_receipt_identity_is_immutable
BEFORE UPDATE OF command_id, command_content, committed_revision ON command_receipts
BEGIN SELECT RAISE(ABORT, 'Receipt identity is immutable'); END;

CREATE TRIGGER command_receipt_acknowledgement_no_rewind BEFORE UPDATE OF acknowledged ON command_receipts
WHEN OLD.acknowledged = 1 AND NEW.acknowledged <> 1
BEGIN SELECT RAISE(ABORT, 'Receipt acknowledgement is durable'); END;
`;
