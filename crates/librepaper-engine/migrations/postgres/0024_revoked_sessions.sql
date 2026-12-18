-- A signed cookie or device token remains otherwise usable until its deadline.
CREATE TABLE revoked_sessions (
    digest bytea PRIMARY KEY CHECK (octet_length(digest) = 32),
    expires_at bigint NOT NULL
);
CREATE INDEX revoked_sessions_expiry ON revoked_sessions (expires_at);
