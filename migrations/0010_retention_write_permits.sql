CREATE TABLE agent_retention_write_permits (
  owner_id TEXT PRIMARY KEY REFERENCES accounts(id),
  token TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
