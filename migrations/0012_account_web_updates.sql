-- An announcement is independent of the desktop package version and the room.
CREATE TABLE account_web_updates (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  update_id TEXT NOT NULL,
  shown_at INTEGER,
  read_at INTEGER,
  PRIMARY KEY (account_id, update_id)
);
