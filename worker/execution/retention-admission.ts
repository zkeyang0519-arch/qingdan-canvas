// SQLite serializes these admission statements. Even an expired workspace lease
// occupies the workspace until the Runner confirms it stopped (migration 0007).
export async function reserveRetentionWrite(
  db: D1Database,
  owner: string,
  token: string,
  expires: number,
) {
  const r = await db
    .prepare(
      `INSERT INTO agent_retention_write_permits(owner_id,token,expires_at)
    SELECT ?,?,? WHERE NOT EXISTS(SELECT 1 FROM agent_workspace_leases l JOIN agent_devices d
      ON d.runner_id=l.runner_id WHERE d.owner_id=?)
    ON CONFLICT(owner_id) DO UPDATE SET token=excluded.token,expires_at=excluded.expires_at
    WHERE agent_retention_write_permits.expires_at<=?`,
    )
    .bind(owner, token, expires, owner, Date.now())
    .run();
  return r.meta.changes === 1;
}

export function releaseRetentionWrite(
  db: D1Database,
  owner: string,
  token: string,
) {
  return db
    .prepare(
      "DELETE FROM agent_retention_write_permits WHERE owner_id=? AND token=?",
    )
    .bind(owner, token)
    .run();
}

export async function reserveWorkspace(
  db: D1Database,
  owner: string,
  runner: string,
  workspace: string,
  run: string,
  epoch: number,
  expires: number,
) {
  const insert =
    "INSERT INTO agent_workspace_leases(runner_id,workspace_id,run_id,lease_epoch,expires_at)";
  try {
    const r = await db
      .prepare(
        insert +
          ` SELECT ?,?,?,?,? WHERE NOT EXISTS(
      SELECT 1 FROM agent_retention_write_permits WHERE owner_id=? AND expires_at>?)`,
      )
      .bind(runner, workspace, run, epoch, expires, owner, Date.now())
      .run();
    return r.meta.changes === 1;
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !/no such table:\s*(?:main\.)?agent_retention_write_permits/i.test(
        error.message,
      )
    )
      throw error;
    // Prior to migration 0010 a retention writer cannot acquire a permit.
    const legacy = await db
      .prepare(
        insert +
          " SELECT ?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='agent_retention_write_permits')",
      )
      .bind(runner, workspace, run, epoch, expires)
      .run();
    return legacy.meta.changes === 1;
  }
}
