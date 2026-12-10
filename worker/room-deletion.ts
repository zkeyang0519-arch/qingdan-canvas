// The first statement authorizes the entire transaction. A blocked request
// inserts no receipt, so every subsequent delete matches zero rows.
export async function deleteOwnedRoom(
  db: D1Database,
  room: string,
  owner: string,
) {
  const authorizedRoom =
    "(SELECT room_id FROM deleted_rooms WHERE room_id=?1 AND owner_id=?2)";
  const bindings = `(SELECT binding_id FROM agent_bindings WHERE canvas_id=${authorizedRoom})`;
  const statements = [
    `INSERT OR IGNORE INTO deleted_rooms(room_id,owner_id)
     SELECT r.id,r.owner_id FROM rooms r JOIN members m ON m.room_id=r.id AND m.user_id=r.owner_id
     WHERE r.id=?1 AND r.owner_id=?2 AND m.role='owner'
       AND NOT EXISTS(SELECT 1 FROM agent_bindings b JOIN agent_workspace_leases l
         ON l.runner_id=b.runner_id AND l.workspace_id=b.workspace_id WHERE b.canvas_id=r.id)`,
    `DELETE FROM mcp_request_bindings WHERE canvas_id=${authorizedRoom}`,
    `DELETE FROM mcp_grant_rooms WHERE room_id=${authorizedRoom}`,
    `DELETE FROM agent_execution_tokens WHERE binding_id IN ${bindings}`,
    `DELETE FROM agent_execution_requests WHERE binding_id IN ${bindings}`,
    `DELETE FROM agent_bindings WHERE canvas_id=${authorizedRoom}`,
    `DELETE FROM assets WHERE room_id=${authorizedRoom}`,
    `DELETE FROM members WHERE room_id=${authorizedRoom}`,
    `DELETE FROM rooms WHERE id=${authorizedRoom}`,
    "SELECT room_id FROM deleted_rooms WHERE room_id=?1 AND owner_id=?2",
  ];
  const result = await db.batch(
    statements.map((sql) => db.prepare(sql).bind(room, owner)),
  );
  return result[result.length - 1].results.length > 0;
}
