import { resultLinks } from "../../shared/agent/mcp-result-links.mjs";
import { canonicalJson } from "../mcp/room-storage";
import { digest as sha256 } from "../auth";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { check, HttpError } from "../http";
import { publicMcpUrl, privateRecord, webMcpOAuth } from "./web-mcp-auth.mjs";
import { waaoMcpId, waaoMcpUrl } from "../../shared/agent/waao-endpoint.mjs";
import { mcpReturnPath } from "../../shared/agent/oauth-callback.mjs";
import { waaoAccessIssue } from "../../shared/agent/waao-access.mjs";

const safeName = (v) =>
  typeof v === "string" && v.trim().length > 0 && v.length <= 128;
const safeToken = (v) =>
  typeof v === "string" && /^[\x21-\x7e]{1,16384}$/.test(v);
const parse = (s) => JSON.parse(s || "null");
const rejectAuth = (e) =>
  [401, 403].includes(e?.status) || [401, 403].includes(e?.code);
const missing = "此工具的连接或项目授权已变化，请重新选择。";
function bounded(response) {
  if (!response.body) return response;
  const limit = 2 * 1024 * 1024;
  if (Number(response.headers.get("content-length")) > limit) {
    void response.body.cancel().catch(() => {});
    throw new HttpError(413, "MCP 服务响应过大。");
  }
  let size = 0;
  const stream = response.body.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > limit) throw new HttpError(413, "MCP 服务响应过大。");
        controller.enqueue(chunk);
      },
    }),
  );
  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}
function toolResult(result) {
  const chunks = (result.content || []).flatMap((block) => {
    if (block.type === "text") return [block.text];
    if (block.type === "resource_link")
      return [JSON.stringify({ name: block.name, uri: block.uri })];
    return [];
  });
  const structured = JSON.stringify(result.structuredContent);
  if (structured && !chunks.includes(structured)) chunks.unshift(structured);
  return (chunks.join("\n") || "{}").slice(0, 20000);
}
export class WebMcp {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    this.work = Promise.resolve();
    this.sql
      .exec(`CREATE TABLE IF NOT EXISTS web_mcp_services(id TEXT PRIMARY KEY,name TEXT NOT NULL,url TEXT NOT NULL,kind TEXT,authMode TEXT NOT NULL,integrationKind TEXT NOT NULL,status TEXT NOT NULL,catalog TEXT NOT NULL,credential TEXT,verified TEXT,revision INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS web_mcp_project(binding TEXT NOT NULL,service TEXT NOT NULL,enabled INTEGER NOT NULL,selected TEXT NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(binding,service));
      CREATE TABLE IF NOT EXISTS web_mcp_calls(job TEXT NOT NULL,slot TEXT NOT NULL,message TEXT NOT NULL,binding TEXT NOT NULL,service TEXT NOT NULL,tool TEXT NOT NULL,status TEXT NOT NULL,summary TEXT NOT NULL,serverId TEXT NOT NULL,serviceRev INTEGER NOT NULL,policyRev INTEGER NOT NULL,result TEXT,requestHash TEXT NOT NULL,delivery TEXT NOT NULL,PRIMARY KEY(job,slot));
      CREATE INDEX IF NOT EXISTS web_mcp_calls_message ON web_mcp_calls(message,binding);`);
    this.sql.exec(
      "INSERT OR IGNORE INTO web_mcp_services VALUES(?,?,?,'waao','auto','tool','authorization','[]',NULL,NULL,1)",
      waaoMcpId,
      "WAAO",
      waaoMcpUrl,
    );
  }
  serial(fn) {
    const result = this.work.then(fn);
    this.work = result.catch(() => {});
    return result;
  }
  row(id) {
    const r = this.sql
      .exec("SELECT * FROM web_mcp_services WHERE id=?", id)
      .toArray()[0];
    check(r, "找不到此账号的 MCP 服务。", 404);
    return r;
  }
  policy(binding, id) {
    return (
      this.sql
        .exec(
          "SELECT * FROM web_mcp_project WHERE binding=? AND service=?",
          binding,
          id,
        )
        .toArray()[0] || { enabled: 0, selected: "[]", revision: 0 }
    );
  }
  list(binding) {
    return this.sql
      .exec(
        "SELECT id,name,url,kind,authMode,integrationKind,status,catalog,verified FROM web_mcp_services ORDER BY rowid",
      )
      .toArray()
      .map((r) => {
        const p = this.policy(binding, r.id);
        return {
          id: r.id,
          name: r.name,
          url: r.url,
          kind: r.kind,
          authMode: r.authMode,
          integrationKind: r.integrationKind,
          status: r.status,
          tools: parse(r.catalog).map(
            ({ name, label, description, readOnly }) => ({
              name,
              label,
              description,
              readOnly,
            }),
          ),
          selected: parse(p.selected),
          enabled: !!p.enabled,
          ...(r.kind === "waao"
            ? { connectionSource: "web", authorization: parse(r.verified) }
            : {}),
        };
      });
  }
  async secrets(r) {
    return r.credential
      ? privateRecord(
          this.env.WEB_MCP_CREDENTIAL_KEY,
          [String(this.ctx.id), r.id, r.url],
          parse(r.credential),
          true,
        )
      : {};
  }
  async saveSecrets(r, s) {
    const encrypted = await privateRecord(
      this.env.WEB_MCP_CREDENTIAL_KEY,
      [String(this.ctx.id), r.id, r.url],
      s,
    );
    this.sql.exec(
      "UPDATE web_mcp_services SET credential=? WHERE id=?",
      JSON.stringify(encrypted),
      r.id,
    );
  }
  async accessToken(r) {
    const s = await this.secrets(r);
    if (r.authMode === "token") return s.token;
    if (s.tokens?.access_token && s.expires <= Date.now() + 30000) {
      check(s.tokens.refresh_token, "请重新授权此 MCP 服务。", 401);
      await webMcpOAuth(r, s, s.origin, "refresh", {}, undefined);
      await this.saveSecrets(r, s);
    }
    return s.tokens?.access_token;
  }
  async client(r, token, signal, beforeDispatch) {
    publicMcpUrl(r.url);
    const client = new Client({ name: "qingdan-web", version: "1" });
    const transport = new StreamableHTTPClientTransport(new URL(r.url), {
      fetch: async (input, init) => {
        const req = new Request(input, init);
        check(req.url === r.url, "MCP 请求目标已变化。", 403);
        const headers = new Headers(req.headers);
        if (token) headers.set("Authorization", "Bearer " + token);
        if (beforeDispatch && req.method === "POST") {
          const packet = await req.clone().json();
          if (packet.method === "tools/call")
            await beforeDispatch(packet.params?.name);
        }
        const response = await fetch(req, {
          headers,
          redirect: "manual",
          signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(25000),
            req.signal,
          ]),
        });
        if (response.status === 401 || response.status === 403) {
          const challenge = response.headers.get("WWW-Authenticate") || "";
          const err = new HttpError(response.status, "此服务需要重新授权。");
          const metadata = /\bresource_metadata="([^"]+)"/i.exec(
            challenge,
          )?.[1];
          if (metadata) err.metadata = publicMcpUrl(metadata).href;
          await response.body?.cancel();
          throw err;
        }
        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel();
          throw new HttpError(502, "MCP 服务返回了未预期的跳转。");
        }
        return bounded(response);
      },
    });
    try {
      await client.connect(transport, { signal, timeout: 20000 });
      return client;
    } catch (e) {
      await client.close().catch(() => {});
      throw e;
    }
  }
  async test(r) {
    let client;
    try {
      const token = await this.accessToken(r);
      if (r.kind === "waao" || r.authMode === "token")
        check(token, "请先授权此服务。", 401);
      const signal = AbortSignal.timeout(38000);
      client = await this.client(r, token, signal);
      const tools = new Map(),
        cursors = new Set();
      let cursor,
        verified = null;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined, {
          signal,
          timeout: 15000,
        });
        for (const t of page.tools) {
          if (!safeName(t.name)) continue;
          tools.set(t.name, {
            name: t.name,
            label: (t.title || t.name).slice(0, 160),
            description: (t.description || t.name).slice(0, 3500),
            parameters: t.inputSchema,
            readOnly: t.annotations?.readOnlyHint === true,
          });
        }
        cursor = page.nextCursor;
        check(
          !cursor ||
            (!cursors.has(cursor) && cursors.size < 50 && tools.size < 2000),
          "工具目录过大或分页异常。",
          400,
        );
        cursors.add(cursor);
      } while (cursor);
      if (r.kind === "waao") {
        check(tools.has("account_get"), "WAAO 未提供账号核验工具。", 401);
        const result = await client.callTool(
          { name: "account_get", arguments: {} },
          { signal, timeout: 10000 },
        );
        const acct = result.structuredContent || parse(toolResult(result));
        const secret = await this.secrets(r);
        check(
          !result.isError &&
            acct?.user_id &&
            acct.client_id &&
            acct.client_id === secret.client?.client_id,
          "WAAO 账号或授权客户端不一致。",
          401,
        );
        verified = {
          verified: true,
          accountLabel: String(
            acct.display_name || acct.handle || "当前账号",
          ).slice(0, 120),
          userId: acct.user_id,
          clientId: acct.client_id,
        };
        const old = parse(r.verified);
        if (
          !old ||
          old.userId !== acct.user_id ||
          old.clientId !== acct.client_id
        )
          this.sql.exec(
            "UPDATE web_mcp_project SET enabled=0,revision=revision+1 WHERE service=?",
            r.id,
          );
      }
      const catalog = JSON.stringify([...tools.values()]);
      check(catalog.length <= 900000, "服务的工具目录超过容量。", 413);
      this.sql.exec(
        "UPDATE web_mcp_services SET status='ready',catalog=?,verified=?,revision=revision+1 WHERE id=?",
        catalog,
        JSON.stringify(verified),
        r.id,
      );
      return {};
    } catch (e) {
      if (e.metadata) {
        const s = await this.secrets(r);
        s.metadata = e.metadata;
        await this.saveSecrets(r, s);
      }
      this.sql.exec(
        "UPDATE web_mcp_services SET status=?,verified=NULL,revision=revision+1 WHERE id=?",
        rejectAuth(e) ? "authorization" : "offline",
        r.id,
      );
      return {
        error: rejectAuth(e)
          ? "此服务需要授权，请在连接设置中完成。"
          : "未能读取 MCP 工具目录，请检查地址和服务状态后重试。",
      };
    } finally {
      await client?.close().catch(() => {});
    }
  }
  async manage(binding, input, origin, recheck) {
    if (!input) return { servers: this.list(binding) };
    return this.serial(async () => {
      await recheck();
      let result = {},
        r;
      if (input.action === "add") {
        check(
          safeName(input.name) &&
            ["auto", "token"].includes(input.authMode) &&
            ["agent", "tool", undefined].includes(input.integrationKind),
          "请输入服务名称、HTTPS 地址和认证方式。",
        );
        const url = publicMcpUrl(input.url).href;
        check(url !== waaoMcpUrl, "请使用内置 WAAO 连接。");
        if (input.authMode === "token")
          check(safeToken(input.token), "请输入有效的 Bearer Token。");
        check(
          this.sql.exec("SELECT COUNT(*) AS n FROM web_mcp_services").one().n <
            65,
          "此账号的 MCP 服务数已达上限。",
          409,
        );
        const id = crypto.randomUUID();
        const secret =
          input.authMode === "token"
            ? JSON.stringify(
                await privateRecord(
                  this.env.WEB_MCP_CREDENTIAL_KEY,
                  [String(this.ctx.id), id, url],
                  { token: input.token },
                ),
              )
            : null;
        this.sql.exec(
          "INSERT INTO web_mcp_services VALUES(?,?,?,NULL,?,?,'offline','[]',?,NULL,1)",
          id,
          input.name.trim(),
          url,
          input.authMode,
          input.integrationKind || "tool",
          secret,
        );
        r = this.row(id);
        result = { id, ...(await this.test(r)) };
      } else {
        check(typeof input.id === "string", "请选择 MCP 服务。");
        r = this.row(input.id);
        if (input.action === "remove") {
          check(!r.kind, "内置服务不能移除。");
          this.ctx.storage.transactionSync(() => {
            this.sql.exec("DELETE FROM web_mcp_project WHERE service=?", r.id);
            this.sql.exec("DELETE FROM web_mcp_services WHERE id=?", r.id);
          });
        } else if (input.action === "test") result = await this.test(r);
        else if (input.action === "token") {
          check(
            r.authMode === "token" && safeToken(input.token),
            "请输入有效的 Bearer Token。",
          );
          await this.saveSecrets(r, { token: input.token });
          this.sql.exec(
            "UPDATE web_mcp_services SET revision=revision+1 WHERE id=?",
            r.id,
          );
          result = await this.test(this.row(r.id));
        } else if (input.action === "category") {
          check(
            !r.kind && ["tool", "agent"].includes(input.kind),
            "服务分类无效。",
          );
          this.sql.exec(
            "UPDATE web_mcp_services SET integrationKind=? WHERE id=?",
            input.kind,
            r.id,
          );
        } else if (input.action === "login") {
          check(r.authMode === "auto", "此服务使用 Bearer Token。");
          const s = await this.secrets(r);
          check(
            !s.origin || s.origin === origin,
            "请从上次授权的官网入口重新连接。",
            409,
          );
          try {
            result = await webMcpOAuth(
              r,
              s,
              origin,
              "login",
              {},
              mcpReturnPath(input.returnTo),
            );
          } catch (e) {
            throw new HttpError(
              502,
              e instanceof HttpError
                ? e.message
                : "无法启动服务的网页登录，请检查 OAuth 配置。",
            );
          }
          await this.saveSecrets(r, s);
          if (!result.url) result = await this.test(this.row(r.id));
        } else {
          const p = this.policy(binding, r.id);
          let selection = parse(p.selected),
            enabled = !!p.enabled;
          if (input.action === "service") {
            check(
              r.kind === "waao" &&
                typeof input.enabled === "boolean" &&
                (!input.enabled || r.status === "ready"),
              "请先验证 WAAO 连接。",
            );
            enabled = input.enabled;
          } else {
            check(
              !r.kind &&
                ["select", "enable"].includes(input.action) &&
                Array.isArray(input.tools) &&
                input.tools.length <= 2000,
              "工具选择无效。",
            );
            const names = new Set(parse(r.catalog).map((t) => t.name));
            check(
              input.tools.every((t) => names.has(t)) &&
                (!input.tools.length || r.status === "ready"),
              "工具目录已变化，请重新测试。",
              409,
            );
            selection = [
              ...new Set(
                input.action === "enable"
                  ? [...selection, ...input.tools]
                  : input.tools,
              ),
            ];
          }
          this.sql.exec(
            "INSERT OR REPLACE INTO web_mcp_project VALUES(?,?,?,?,?)",
            binding,
            r.id,
            Number(enabled),
            JSON.stringify(selection),
            p.revision + 1,
          );
        }
      }
      return { ...result, servers: this.list(binding) };
    });
  }
  callback(id, origin, query) {
    return this.serial(async () => {
      const r = this.row(id),
        s = await this.secrets(r);
      check(
        s.pending &&
          s.pending.state === query.state &&
          s.pending.origin === origin &&
          s.pending.until > Date.now(),
        "授权请求已过期，请重新连接。",
        409,
      );
      let result;
      try {
        result = await webMcpOAuth(r, s, origin, "callback", query);
      } catch {
        throw new HttpError(400, "本次 MCP 授权未完成，请返回工具设置重试。");
      } finally {
        delete s.pending;
        await this.saveSecrets(r, s);
      }
      const checked = await this.test(this.row(id));
      return { returnTo: result.returnTo, ready: !checked.error };
    });
  }
  enabled(binding) {
    const rows = this.sql
      .exec(
        `SELECT s.id,s.name,s.kind,s.catalog,s.revision,p.selected,p.enabled,p.revision AS policyRevision FROM web_mcp_services s JOIN web_mcp_project p ON s.id=p.service WHERE p.binding=? AND s.status='ready' AND (p.enabled=1 OR p.selected!='[]')`,
        binding,
      )
      .toArray();
    return rows.flatMap((row) => {
      const selection = new Set(parse(row.selected));
      return parse(row.catalog)
        .filter((t) =>
          row.kind === "waao" ? row.enabled : selection.has(t.name),
        )
        .map((tool) => ({
          id: row.id,
          rev: row.revision,
          policy: row.policyRevision,
          service: row.name,
          tool,
        }));
    });
  }
  receipts(message, binding) {
    return this.sql
      .exec(
        "SELECT serverId,service,tool,status,summary,json_extract(result,'$.accessIssue') AS issue,json_extract(result,'$.links') AS urls FROM web_mcp_calls WHERE message=? AND binding=? ORDER BY rowid",
        message,
        binding,
      )
      .toArray()
      .map(({ issue, urls, ...row }) => ({
        ...row,
        ...(issue ? { accessIssue: parse(issue) } : {}),
        ...(urls ? { links: parse(urls) } : {}),
      }));
  }
  guardEntry(binding, entry) {
    const row = this.row(entry.id),
      p = this.policy(binding, entry.id);
    check(
      row.status === "ready" &&
        row.revision === entry.rev &&
        p.revision === entry.policy &&
        (row.kind === "waao"
          ? p.enabled
          : parse(p.selected).includes(entry.tool.name)),
      missing,
      409,
    );
  }
  priorResults(job, allowed) {
    return this.sql
      .exec(
        "SELECT * FROM web_mcp_calls WHERE binding=? AND message=? AND delivery!='not_sent' ORDER BY rowid",
        job.bindingId,
        job.userMessageId,
      )
      .toArray()
      .map((row) => {
        check(
          row.result &&
            allowed.some(
              (e) =>
                e.id === row.serverId &&
                e.rev === row.serviceRev &&
                e.policy === row.policyRev &&
                e.tool.name === row.tool,
            ),
          "原工具调用结果或授权待核对，请在服务中确认后再发起新消息。",
          409,
        );
        return { service: row.service, tool: row.tool, ...parse(row.result) };
      });
  }
  async invoke(entry, args, turn, slot, signal, recheck) {
    const { job } = turn;
    const guard = async () => {
      signal.throwIfAborted();
      await recheck();
      signal.throwIfAborted();
      this.guardEntry(job.bindingId, entry);
    };
    await guard();
    const prior = this.sql
      .exec(
        "SELECT status FROM web_mcp_calls WHERE job=? AND slot=?",
        job.id,
        slot,
      )
      .toArray()[0];
    check(!prior, "此工具调用已有回执，请核对原记录。", 409);
    const digest = await sha256(canonicalJson(args));
    if (!entry.tool.readOnly) {
      const previous = this.sql
        .exec(
          "SELECT result FROM web_mcp_calls WHERE message=? AND binding=? AND serverId=? AND tool=? AND requestHash=? AND serviceRev=? AND policyRev=? AND delivery!='not_sent' LIMIT 1",
          job.userMessageId,
          job.bindingId,
          entry.id,
          entry.tool.name,
          digest,
          entry.rev,
          entry.policy,
        )
        .toArray()[0];
      if (previous) {
        check(previous.result, "此操作已发送，请先核对原回执。", 409);
        return parse(previous.result);
      }
    }
    this.sql.exec(
      "INSERT INTO web_mcp_calls VALUES(?,?,?,?,?,?,'pending','正在连接服务',?,?,?,NULL,?,'not_sent')",
      job.id,
      slot,
      job.userMessageId,
      job.bindingId,
      entry.service,
      entry.tool.name,
      entry.id,
      entry.rev,
      entry.policy,
      digest,
    );
    let client,
      sent = false;
    const record = (status, summary) =>
      this.sql.exec(
        "UPDATE web_mcp_calls SET status=?,summary=? WHERE job=? AND slot=?",
        status,
        summary,
        job.id,
        slot,
      );
    try {
      const row = this.row(entry.id);
      const token = await this.serial(() =>
        this.accessToken(this.row(entry.id)),
      );
      client = await this.client(row, token, signal, async (name) => {
        check(name === entry.tool.name && !sent, missing, 409);
        await guard();
        sent = true;
        this.sql.exec(
          "UPDATE web_mcp_calls SET delivery='sent',summary='已发送，正在等待回执。' WHERE job=? AND slot=?",
          job.id,
          slot,
        );
      });
      const result = await client.callTool(
        { name: entry.tool.name, arguments: args },
        { signal, timeout: 25000 },
      );
      const text = toolResult(result);
      const issue =
        entry.id === waaoMcpId && result.isError && waaoAccessIssue(result);
      const value = {
        isError: !!result.isError,
        content: issue ? issue.message : text,
        links: resultLinks(result, [{ type: "text", text }]),
        ...(issue ? { accessIssue: issue } : {}),
      };
      this.sql.exec(
        "UPDATE web_mcp_calls SET status=?,summary=?,result=?,delivery='received' WHERE job=? AND slot=?",
        result.isError ? "error" : "done",
        result.isError ? "服务返回错误。" : "已收到工具回执。",
        JSON.stringify(value),
        job.id,
        slot,
      );
      return value;
    } catch (e) {
      if (e.status === 401 || e.code === 401)
        this.sql.exec(
          "UPDATE web_mcp_services SET status='authorization',verified=NULL,revision=revision+1 WHERE id=? AND revision=?",
          entry.id,
          entry.rev,
        );
      record(
        sent ? "unknown" : "error",
        sent
          ? "请求已发送，未取得完整回执。请到服务中核对。"
          : "工具尚未发出，请检查连接和项目授权。",
      );
      throw new HttpError(
        409,
        sent
          ? "工具结果待核对，请先到服务中查看原操作。"
          : "工具调用未发出，请检查 MCP 连接和项目授权。",
      );
    } finally {
      await client?.close().catch(() => {});
    }
  }
}
