-- Keep only the identifiers needed to acknowledge a retried owner request.
CREATE TABLE deleted_rooms (
  room_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL
);
