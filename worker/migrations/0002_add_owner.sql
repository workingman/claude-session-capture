ALTER TABLE sessions ADD COLUMN owner TEXT NOT NULL DEFAULT 'unknown';
CREATE INDEX idx_sessions_owner ON sessions(owner);
