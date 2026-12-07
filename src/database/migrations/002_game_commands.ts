/** Immutable migration: change the schema through a new numbered migration. */
export const commandSchema = `
CREATE TABLE game_revision (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision BETWEEN 0 AND 9007199254740991)
);
INSERT INTO game_revision (id, revision) VALUES (1, 0);

CREATE TABLE command_receipts (
    command_id TEXT PRIMARY KEY NOT NULL CHECK (length(command_id) > 0),
    command_content TEXT NOT NULL CHECK (length(command_content) > 0),
    committed_revision INTEGER NOT NULL UNIQUE
        CHECK (typeof(committed_revision) = 'integer' AND committed_revision BETWEEN 1 AND 9007199254740991)
);
`;
