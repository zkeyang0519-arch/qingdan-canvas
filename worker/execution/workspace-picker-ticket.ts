import { digest, token } from "../auth";
import { check, json } from "../http";
import type { Env, Session } from "../types";

// A short-lived grant for one exact picker operation, independent of the
// runner-connect and executor credentials. Paths and names stay on the PC.
function audience(origin: string, hash: unknown) {
  check(
    typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash),
    "目录请求标识无效。",
  );
  return `workspace-picker/v2|${origin}|${hash}|`;
}
export async function issuePickerTicket(
  env: Env,
  origin: string,
  user: Session,
  input: Record<string, unknown>,
) {
  check(
    typeof input.runnerId === "string" &&
      /^[a-f0-9-]{36}$/i.test(input.runnerId),
    "请选择执行设备。",
  );
  const scope = audience(origin, input.digest),
    ticket = token(),
    now = Date.now();
  const result = await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM agent_connection_tokens WHERE expires_at<=?",
    ).bind(now),
    env.DB.prepare(
      `INSERT INTO agent_connection_tokens(token_hash,runner_id,audience,auth_epoch,expires_at)
      SELECT ?,runner_id,?,auth_epoch,? FROM agent_devices
      WHERE runner_id=? AND owner_id=? AND revoked_at IS NULL`,
    ).bind(
      await digest(ticket),
      scope + user.token_hash,
      Math.min(now + 60000, user.expires_at),
      input.runnerId,
      user.id,
    ),
  ]);
  check(result[1].meta.changes === 1, "当前账号没有此设备的授权。", 403);
  return json({ ticket });
}
export async function redeemPickerTicket(
  env: Env,
  origin: string,
  input: Record<string, unknown>,
) {
  check(
    typeof input.ticket === "string" &&
      /^[a-f0-9]{64}$/.test(input.ticket) &&
      typeof input.ownerId === "string" &&
      typeof input.runnerId === "string",
    "目录授权已失效。",
    403,
  );
  const now = Date.now(),
    scope = audience(origin, input.digest);
  const result = await env.DB.prepare(
    `DELETE FROM agent_connection_tokens
    WHERE token_hash=? AND runner_id=? AND expires_at>? AND EXISTS (
      SELECT 1 FROM agent_devices d JOIN account_sessions s ON s.account_id=d.owner_id
      WHERE d.runner_id=agent_connection_tokens.runner_id AND d.owner_id=?
        AND d.revoked_at IS NULL AND d.auth_epoch=agent_connection_tokens.auth_epoch
        AND s.expires_at>? AND agent_connection_tokens.audience=(? || s.token_hash))`,
  )
    .bind(
      await digest(input.ticket),
      input.runnerId,
      now,
      input.ownerId,
      now,
      scope,
    )
    .run();
  check(result.meta.changes === 1, "目录授权已失效，请重新操作。", 403);
  return json({ authorized: true });
}
