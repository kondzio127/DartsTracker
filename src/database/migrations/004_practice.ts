/** Immutable migration: change the schema through a new numbered migration. */
export const practiceSchema = `

CREATE TABLE classic_sessions (
    id TEXT PRIMARY KEY NOT NULL,
    workspace_id TEXT,
    max_target INTEGER NOT NULL CHECK (typeof(max_target) = 'integer' AND max_target >= 1),
    created_at TEXT NOT NULL,
    finished_at TEXT NOT NULL,
    winner_player_id TEXT,
    history_position INTEGER NOT NULL UNIQUE CHECK (typeof(history_position) = 'integer' AND history_position BETWEEN 1 AND 9007199254740991),
    UNIQUE (id, workspace_id),
    FOREIGN KEY (id, winner_player_id) REFERENCES classic_results(session_id, player_id) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE classic_results (
    session_id TEXT NOT NULL REFERENCES classic_sessions(id) ON DELETE CASCADE,
    player_id TEXT NOT NULL REFERENCES players(id) ON DELETE RESTRICT,
    position INTEGER NOT NULL CHECK (typeof(position) = 'integer' AND position BETWEEN 0 AND 3),
    completed INTEGER NOT NULL CHECK (completed IN (0, 1)),
    target_reached INTEGER NOT NULL CHECK (typeof(target_reached) = 'integer' AND target_reached >= 0),
    darts_thrown INTEGER NOT NULL CHECK (typeof(darts_thrown) = 'integer' AND darts_thrown >= 0),
    best_streak INTEGER NOT NULL CHECK (typeof(best_streak) = 'integer' AND best_streak >= 0),
    hits TEXT NOT NULL,
    PRIMARY KEY (session_id, player_id),
    UNIQUE (session_id, position)
);
CREATE TABLE classic_workspace (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    id TEXT NOT NULL UNIQUE,
    max_target INTEGER NOT NULL CHECK (typeof(max_target) = 'integer' AND max_target >= 1),
    created_at TEXT NOT NULL,
    player_index INTEGER NOT NULL CHECK (typeof(player_index) = 'integer' AND player_index BETWEEN 0 AND 3),
    dart_slot INTEGER NOT NULL CHECK (typeof(dart_slot) = 'integer' AND dart_slot BETWEEN 0 AND 2),
    input_revision INTEGER NOT NULL CHECK (typeof(input_revision) = 'integer' AND input_revision BETWEEN 1 AND 9007199254740991),
    completed_session_id TEXT,
    FOREIGN KEY (completed_session_id, id) REFERENCES classic_sessions(id, workspace_id)
);
CREATE TABLE classic_workspace_players (
    workspace_id TEXT NOT NULL REFERENCES classic_workspace(id) ON DELETE CASCADE,
    player_id TEXT NOT NULL REFERENCES players(id) ON DELETE RESTRICT,
    position INTEGER NOT NULL CHECK (typeof(position) = 'integer' AND position BETWEEN 0 AND 3),
    state TEXT NOT NULL,
    PRIMARY KEY (workspace_id, player_id),
    UNIQUE (workspace_id, position)
);
CREATE TABLE classic_undo (
    workspace_id TEXT NOT NULL,
    input_revision INTEGER NOT NULL CHECK (typeof(input_revision) = 'integer' AND input_revision BETWEEN 1 AND 9007199254740991),
    player_id TEXT NOT NULL,
    previous_state TEXT NOT NULL,
    player_index INTEGER NOT NULL CHECK (typeof(player_index) = 'integer' AND player_index BETWEEN 0 AND 3),
    dart_slot INTEGER NOT NULL CHECK (typeof(dart_slot) = 'integer' AND dart_slot BETWEEN 0 AND 2),
    PRIMARY KEY (workspace_id, input_revision),
    FOREIGN KEY (workspace_id, player_id) REFERENCES classic_workspace_players(workspace_id, player_id) ON DELETE CASCADE
);
CREATE TABLE practice_format (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    payload_version INTEGER NOT NULL CHECK (payload_version IN (1, 2))
);
INSERT INTO practice_format VALUES (1, 1);
CREATE TRIGGER practice_format_monotonic
BEFORE UPDATE OF payload_version ON practice_format WHEN NEW.payload_version < OLD.payload_version
BEGIN
    SELECT RAISE(ABORT, 'Practice payload version cannot decrease');
END;
CREATE TABLE practice_sessions (
    id TEXT PRIMARY KEY NOT NULL,
    mode TEXT NOT NULL CHECK (mode = 'around-the-clock'),
    rules_revision INTEGER NOT NULL CHECK (rules_revision = 1),
    created_at TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'abandoned', 'completed')),
    ended_at TEXT,
    winner_player_id TEXT,
    history_position INTEGER UNIQUE CHECK (history_position IS NULL OR
        (typeof(history_position) = 'integer' AND history_position BETWEEN 1 AND 9007199254740991)),
    next_ordinal INTEGER NOT NULL CHECK (typeof(next_ordinal) = 'integer' AND next_ordinal BETWEEN 1 AND 9007199254740991),
    evidence_revision INTEGER NOT NULL DEFAULT 0 CHECK (typeof(evidence_revision) = 'integer'
        AND evidence_revision BETWEEN 0 AND 9007199254740991),
    CHECK (
        (status IN ('active', 'paused') AND ended_at IS NULL AND winner_player_id IS NULL AND history_position IS NULL)
        OR (status = 'abandoned' AND ended_at IS NOT NULL AND winner_player_id IS NULL AND history_position IS NOT NULL)
        OR (status = 'completed' AND ended_at IS NOT NULL AND winner_player_id IS NOT NULL AND history_position IS NOT NULL)
    ),
    FOREIGN KEY (id, winner_player_id) REFERENCES practice_participants(session_id, player_id)
);
CREATE TABLE practice_participants (
    session_id TEXT NOT NULL REFERENCES practice_sessions(id) ON DELETE CASCADE,
    player_id TEXT NOT NULL REFERENCES players(id) ON DELETE RESTRICT,
    position INTEGER NOT NULL CHECK (typeof(position) = 'integer' AND position BETWEEN 0 AND 3),
    PRIMARY KEY (session_id, player_id),
    UNIQUE (session_id, position)
);
CREATE TABLE practice_attempts (
    session_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL CHECK (typeof(ordinal) = 'integer' AND ordinal BETWEEN 1 AND 9007199254740991),
    player_id TEXT NOT NULL,
    intended_target INTEGER NOT NULL CHECK (typeof(intended_target) = 'integer' AND intended_target BETWEEN 1 AND 20),
    kind TEXT NOT NULL CHECK (kind IN ('detailed', 'reported-outcome')),
    outcome TEXT,
    source TEXT,
    landing_kind TEXT,
    segment INTEGER,
    multiplier INTEGER,
    PRIMARY KEY (session_id, ordinal),
    FOREIGN KEY (session_id, player_id) REFERENCES practice_participants(session_id, player_id) ON DELETE CASCADE,
    CHECK (
        (kind = 'reported-outcome' AND outcome IS NOT NULL AND outcome IN ('hit', 'target-missed')
            AND source IS NULL AND landing_kind IS NULL AND segment IS NULL AND multiplier IS NULL)
        OR (kind = 'detailed' AND outcome IS NULL AND source IS NOT NULL AND source IN ('keypad', 'dartboard')
            AND landing_kind IS NOT NULL AND (
                (landing_kind = 'miss' AND segment IS NULL AND multiplier IS NULL)
                OR (landing_kind = 'bull' AND segment IS NULL AND multiplier IS NOT NULL AND multiplier IN (1, 2))
                OR (landing_kind = 'number' AND typeof(segment) = 'integer' AND segment BETWEEN 1 AND 20
                    AND multiplier IS NOT NULL AND multiplier IN (1, 2, 3))
            ))
    )
);
CREATE TRIGGER practice_attempt_insert AFTER INSERT ON practice_attempts BEGIN
    UPDATE practice_sessions SET evidence_revision = evidence_revision + 1 WHERE id = NEW.session_id;
END;
CREATE TRIGGER practice_attempt_update AFTER UPDATE ON practice_attempts BEGIN
    UPDATE practice_sessions SET evidence_revision = evidence_revision + 1 WHERE id IN (OLD.session_id, NEW.session_id);
END;
CREATE TRIGGER practice_attempt_delete AFTER DELETE ON practice_attempts BEGIN
    UPDATE practice_sessions SET evidence_revision = evidence_revision + 1 WHERE id = OLD.session_id;
END;
CREATE TRIGGER practice_participant_insert AFTER INSERT ON practice_participants BEGIN
    UPDATE practice_sessions SET evidence_revision = evidence_revision + 1 WHERE id = NEW.session_id;
END;
CREATE TRIGGER practice_participant_update AFTER UPDATE ON practice_participants BEGIN
    UPDATE practice_sessions SET evidence_revision = evidence_revision + 1 WHERE id IN (OLD.session_id, NEW.session_id);
END;
CREATE TRIGGER practice_participant_delete AFTER DELETE ON practice_participants BEGIN
    UPDATE practice_sessions SET evidence_revision = evidence_revision + 1 WHERE id = OLD.session_id;
END;
CREATE TABLE practice_workspace (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    session_id TEXT NOT NULL UNIQUE REFERENCES practice_sessions(id) ON DELETE RESTRICT,
    input_revision INTEGER NOT NULL CHECK (typeof(input_revision) = 'integer' AND input_revision BETWEEN 1 AND 9007199254740991)
);
`;
