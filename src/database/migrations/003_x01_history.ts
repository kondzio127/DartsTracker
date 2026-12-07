/** Immutable migration: change the schema through a new numbered migration. */
export const x01Schema = `

ALTER TABLE x01_matches ADD COLUMN visit_completion_policy TEXT
    CHECK (visit_completion_policy IN ('automatic', 'manual'));
CREATE INDEX x01_matches_created_id ON x01_matches(created_at DESC, id);

CREATE TABLE x01_legs (
    match_id TEXT NOT NULL REFERENCES x01_matches(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    sequence INTEGER NOT NULL CHECK (typeof(sequence) = 'integer' AND sequence > 0),
    starting_player_id TEXT NOT NULL,
    winner_player_id TEXT,
    PRIMARY KEY (match_id, id),
    UNIQUE (match_id, sequence),
    FOREIGN KEY (match_id, starting_player_id) REFERENCES x01_match_players(match_id, player_id),
    FOREIGN KEY (match_id, winner_player_id) REFERENCES x01_match_players(match_id, player_id)
);
CREATE UNIQUE INDEX x01_one_open_leg ON x01_legs(match_id) WHERE winner_player_id IS NULL;

CREATE TABLE x01_visits (
    match_id TEXT NOT NULL,
    leg_id TEXT NOT NULL,
    id TEXT NOT NULL,
    sequence INTEGER NOT NULL CHECK (typeof(sequence) = 'integer' AND sequence > 0),
    player_id TEXT NOT NULL,
    credited_total INTEGER NOT NULL CHECK (typeof(credited_total) = 'integer' AND credited_total BETWEEN 0 AND 180),
    remaining_before INTEGER NOT NULL CHECK (typeof(remaining_before) = 'integer' AND remaining_before >= 0),
    remaining_after INTEGER NOT NULL CHECK (typeof(remaining_after) = 'integer' AND remaining_after >= 0),
    is_bust INTEGER NOT NULL CHECK (is_bust IN (0, 1)),
    is_checkout INTEGER NOT NULL CHECK (is_checkout IN (0, 1)),
    darts_used INTEGER CHECK (darts_used IS NULL OR (typeof(darts_used) = 'integer' AND darts_used BETWEEN 1 AND 3)),
    created_at TEXT NOT NULL,
    PRIMARY KEY (match_id, leg_id, id),
    UNIQUE (match_id, leg_id, sequence),
    FOREIGN KEY (match_id, leg_id) REFERENCES x01_legs(match_id, id) ON DELETE CASCADE,
    FOREIGN KEY (match_id, player_id) REFERENCES x01_match_players(match_id, player_id)
);

CREATE INDEX x01_visits_player_sequence ON x01_visits(match_id, leg_id, player_id, sequence);

CREATE TABLE x01_visit_darts (
    match_id TEXT NOT NULL,
    leg_id TEXT NOT NULL,
    visit_id TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (typeof(position) = 'integer' AND position BETWEEN 1 AND 3),
    score INTEGER CHECK (score IS NULL OR (typeof(score) = 'integer' AND score BETWEEN 0 AND 60)),
    segment INTEGER CHECK (segment IS NULL OR (typeof(segment) = 'integer' AND (segment BETWEEN 0 AND 20 OR segment = 25))),
    multiplier INTEGER CHECK (multiplier IN (1, 2, 3)),
    source TEXT CHECK (source IN ('keypad', 'dartboard')),
    intention TEXT,
    PRIMARY KEY (match_id, leg_id, visit_id, position),
    FOREIGN KEY (match_id, leg_id, visit_id) REFERENCES x01_visits(match_id, leg_id, id) ON DELETE CASCADE,
    CHECK (score IS NOT NULL OR segment IS NOT NULL OR multiplier IS NOT NULL OR source IS NOT NULL OR intention IS NOT NULL)
);

CREATE TABLE x01_workspace (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    match_id TEXT NOT NULL,
    leg_id TEXT NOT NULL,
    player_id TEXT NOT NULL,
    turn_start_remaining INTEGER NOT NULL CHECK (typeof(turn_start_remaining) = 'integer' AND turn_start_remaining > 0),
    turn_status TEXT NOT NULL CHECK (turn_status IN ('IN_PROGRESS', 'BUST', 'CHECKOUT')),
    input_revision INTEGER NOT NULL CHECK (typeof(input_revision) = 'integer' AND input_revision BETWEEN 1 AND 9007199254740991),
    UNIQUE (id, match_id),
    FOREIGN KEY (match_id, leg_id) REFERENCES x01_legs(match_id, id) ON DELETE CASCADE,
    FOREIGN KEY (match_id, player_id) REFERENCES x01_match_players(match_id, player_id)
);
CREATE TABLE x01_workspace_scores (
    workspace_id INTEGER NOT NULL,
    match_id TEXT NOT NULL,
    player_id TEXT NOT NULL,
    remaining INTEGER NOT NULL CHECK (typeof(remaining) = 'integer' AND remaining >= 0),
    PRIMARY KEY (workspace_id, player_id),
    FOREIGN KEY (workspace_id, match_id) REFERENCES x01_workspace(id, match_id) ON DELETE CASCADE,
    FOREIGN KEY (match_id, player_id) REFERENCES x01_match_players(match_id, player_id)
);
CREATE TABLE x01_workspace_darts (
    workspace_id INTEGER NOT NULL REFERENCES x01_workspace(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (typeof(position) = 'integer' AND position BETWEEN 1 AND 3),
    score INTEGER NOT NULL CHECK (typeof(score) = 'integer' AND score BETWEEN 0 AND 60),
    segment INTEGER NOT NULL,
    multiplier INTEGER NOT NULL,
    source TEXT CHECK (source IN ('keypad', 'dartboard')),
    intention TEXT,
    PRIMARY KEY (workspace_id, position),
    CHECK (
        (segment = 0 AND multiplier = 1 AND score = 0)
        OR (segment = 25 AND multiplier IN (1, 2) AND score = segment * multiplier)
        OR (typeof(segment) = 'integer' AND segment BETWEEN 1 AND 20 AND multiplier IN (1, 2, 3) AND score = segment * multiplier)
    )
);
`;
