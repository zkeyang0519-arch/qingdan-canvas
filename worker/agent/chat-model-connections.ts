import { z } from "zod";
import type { Env } from "../types";
import { check } from "../http";
import { chatModelStatus } from "./chat-model";

const connectionId = z.string().min(1).max(256);
const fields = {
  service: z.string().trim().min(1).max(60),
  model: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9._:/@+-]{0,159}$/i),
  baseUrl: z.string().trim().min(1).max(2048),
  apiFormat: z.enum(["responses", "chat_completions"]).default("responses"),
};
export const modelSettingsSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("default"), id: connectionId }),
  z.strictObject({
    action: z.literal("assistant"),
    id: connectionId.nullable(),
  }),
  z.strictObject({ action: z.literal("delete"), id: connectionId }),
  z.strictObject({
    action: z.literal("update"),
    id: connectionId,
    ...fields,
    apiKey: z
      .string()
      .trim()
      .regex(/^[!-~]{0,4096}$/)
      .optional(),
    reuseApiKey: z.boolean().optional(),
  }),
  z.strictObject({
    action: z.literal("add"),
    ...fields,
    useForAssistant: z.literal(true).optional(),
    apiKey: z
      .string()
      .trim()
      .regex(/^[!-~]{1,4096}$/),
  }),
]);
type Connection = {
  id: string;
  service: string;
  model: string;
  baseUrl: string;
  apiFormat: "responses" | "chat_completions";
  apiKey: string;
};

function connectionUrl(value: string) {
  let url: URL | undefined;
  try {
    url = new URL(value);
  } catch {
    /* Report a public, credential-free error. */
  }
  check(
    url &&
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      (!url.port || url.port === "443"),
    "请输入不含账号或查询参数的 HTTPS API 地址。",
  );
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  check(
    !host.startsWith("[") &&
      !/^[\d.]+$/.test(host) &&
      host.includes(".") &&
      !/(^|\.)(localhost|local|internal|test|invalid)$/.test(host),
    "请使用模型服务商的公开 HTTPS 域名。",
  );
  return url.href
    .replace(/\/+$/, "")
    .replace(/\/(responses|chat\/completions)$/, "");
}

// This store lives inside the authenticated account's private Chat DO. Keys are
// never copied into chat messages, request receipts, provider metadata or logs.
export class ChatModelConnections {
  constructor(
    private sql: SqlStorage,
    private env: Env,
  ) {
    sql.exec(`CREATE TABLE IF NOT EXISTS agent_model_connections (
      id TEXT PRIMARY KEY, service TEXT NOT NULL, model TEXT NOT NULL,
      base_url TEXT NOT NULL, api_format TEXT NOT NULL, api_key TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_model_preferences (name TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_model_versions(id TEXT PRIMARY KEY,root_id TEXT NOT NULL,status TEXT NOT NULL,replacement TEXT);`);
  }
  private preference(name: "default" | "assistant") {
    return this.sql
      .exec<{ value: string }>(
        "SELECT value FROM agent_model_preferences WHERE name=?",
        name,
      )
      .toArray()[0]?.value;
  }
  get defaultId() {
    return this.preference("default") ?? "xingchi";
  }
  get assistantId() {
    // An absent preference preserves the original per-project selection.
    return this.preference("assistant") ?? null;
  }
  private setPreference(name: "default" | "assistant", id: string | null) {
    if (id === null) {
      this.sql.exec("DELETE FROM agent_model_preferences WHERE name=?", name);
      return;
    }
    this.sql.exec(
      "INSERT OR REPLACE INTO agent_model_preferences(name,value) VALUES(?,?)",
      name,
      id,
    );
  }
  list() {
    const legacy = chatModelStatus(this.env);
    const profiles = this.sql
      .exec<Omit<Connection, "apiKey">>(
        "SELECT m.id,m.service,m.model,m.base_url AS baseUrl,m.api_format AS apiFormat FROM agent_model_connections m LEFT JOIN agent_model_versions v ON v.id=m.id WHERE COALESCE(v.status,'active')='active' ORDER BY m.rowid",
      )
      .toArray()
      .map((profile) => ({
        ...profile,
        configured: true,
        editable: true,
        removable: true,
      }));
    return {
      defaultId: this.defaultId,
      assistantId: this.assistantId,
      modelsEndpoint: "/api/agent/chat/models",
      apiFormats: ["responses", "chat_completions"],
      profiles: [
        {
          id: "xingchi",
          service: "现有连接",
          model: legacy.model || "尚未配置",
          configured: legacy.configured,
          baseUrl: legacy.host
            ? `https://${legacy.host}`
            : "https://api.openai.com/v1",
          apiFormat: legacy.format,
          editable: false,
          removable: false,
        },
        ...profiles,
      ],
    };
  }
  status(id = this.defaultId) {
    const catalog = this.list();
    const profile = catalog.profiles.find((item) => item.id === id);
    return {
      ...catalog,
      configured: !!profile?.configured,
      model: profile?.model ?? null,
      format: profile?.apiFormat ?? "responses",
      host: profile ? new URL(profile.baseUrl).host : null,
    };
  }
  configuration(id = "xingchi") {
    if (id === "xingchi") return this.env;
    const row = this.sql
      .exec<Connection>(
        "SELECT m.id,m.service,m.model,m.base_url AS baseUrl,m.api_format AS apiFormat,m.api_key AS apiKey FROM agent_model_connections m LEFT JOIN agent_model_versions v ON v.id=m.id WHERE m.id=? AND COALESCE(v.status,'active')!='deleted'",
        id,
      )
      .toArray()[0];
    check(row, "找不到当前账号的模型连接，请在设置中重新选择。", 404);
    return {
      ROUTER_MODEL: row.model,
      ROUTER_BASE_URL: row.baseUrl,
      ROUTER_API_KEY: row.apiKey,
      ROUTER_API_FORMAT: row.apiFormat,
    };
  }
  requireConfigured(id: string) {
    const profile = this.list().profiles.find((p) => p.id === id);
    check(profile, "找不到当前账号的模型连接，请在设置中重新选择。", 404);
    check(profile.configured, "请先在设置中新建模型连接并填写 API 密钥。", 409);
  }
  change(input: z.infer<typeof modelSettingsSchema>) {
    if (input.action === "list") return this.list();
    if (input.action === "default" || input.action === "assistant") {
      if (input.id !== null) this.requireConfigured(input.id);
      this.setPreference(input.action, input.id);
      return this.list();
    }
    if (input.action === "delete" || input.action === "update") {
      check(input.id !== "xingchi", "环境连接由本机配置管理。", 400);
      const version = this.sql
        .exec<{ status: string; replacement: string }>(
          "SELECT status,replacement FROM agent_model_versions WHERE id=?",
          input.id,
        )
        .toArray()[0];
      if (input.action === "delete" && version?.status === "deleted")
        return { ...this.list(), deleted: input.id };
      if (
        input.action === "update" &&
        version?.status === "retired" &&
        version.replacement
      ) {
        const previous = this.sql
          .exec<Connection>(
            "SELECT id,service,model,base_url AS baseUrl,api_format AS apiFormat,api_key AS apiKey FROM agent_model_connections WHERE id=?",
            input.id,
          )
          .toArray()[0];
        const active = this.list().profiles.find(
          (p) => p.id === version.replacement,
        );
        if (
          previous &&
          active &&
          active.service === input.service &&
          active.model === input.model &&
          active.baseUrl === connectionUrl(input.baseUrl) &&
          active.apiFormat === input.apiFormat
        ) {
          const key = this.configuration(active.id).ROUTER_API_KEY;
          if (key && key === (input.apiKey || previous.apiKey))
            return { ...this.list(), updated: active.id, replaced: input.id };
        }
      }
      this.requireConfigured(input.id);
      const old = this.sql
        .exec<Connection>(
          "SELECT id,service,model,base_url AS baseUrl,api_format AS apiFormat,api_key AS apiKey FROM agent_model_connections WHERE id=?",
          input.id,
        )
        .one();
      const rootId =
        this.sql
          .exec<{ root_id: string }>(
            "SELECT root_id FROM agent_model_versions WHERE id=?",
            input.id,
          )
          .toArray()[0]?.root_id || input.id;
      if (input.action === "delete") {
        const busy = this.sql
          .exec(
            "SELECT 1 FROM agent_chat_jobs j LEFT JOIN agent_model_versions v ON v.id=j.model_profile_id WHERE COALESCE(v.root_id,j.model_profile_id)=? AND j.status IN ('queued','running') LIMIT 1",
            rootId,
          )
          .toArray().length;
        check(
          !busy,
          "这个连接还有任务正在运行，请先停止任务或等待结束后再删除。",
          409,
        );
        this.sql.exec(
          "INSERT OR REPLACE INTO agent_model_versions VALUES(?,?,?,NULL)",
          input.id,
          rootId,
          "deleted",
        );
        this.sql.exec(
          "UPDATE agent_model_versions SET status='deleted' WHERE root_id=?",
          rootId,
        );
        this.sql.exec(
          "UPDATE agent_model_connections SET api_key='' WHERE id IN (SELECT id FROM agent_model_versions WHERE root_id=?)",
          rootId,
        );
        // Deleting a selected connection must not silently send notes to another provider.
        this.sql.exec(
          "UPDATE agent_model_preferences SET value='unselected' WHERE name IN ('default','assistant') AND value=?",
          input.id,
        );
        return { ...this.list(), deleted: input.id };
      }
      const baseUrl = connectionUrl(input.baseUrl);
      check(
        !!input.apiKey ||
          new URL(baseUrl).origin === new URL(old.baseUrl).origin ||
          input.reuseApiKey === true,
        "接口地址已更换，请填写新密钥或明确选择将现有密钥用于新地址。",
        400,
      );
      const updated = crypto.randomUUID();
      this.sql.exec(
        "INSERT INTO agent_model_connections VALUES(?,?,?,?,?,?)",
        updated,
        input.service,
        input.model,
        baseUrl,
        input.apiFormat,
        input.apiKey || old.apiKey,
      );
      this.sql.exec(
        "INSERT INTO agent_model_versions VALUES(?,?,?,NULL)",
        updated,
        rootId,
        "active",
      );
      this.sql.exec(
        "INSERT OR REPLACE INTO agent_model_versions VALUES(?,?,?,?)",
        input.id,
        rootId,
        "retired",
        updated,
      );
      this.sql.exec(
        "UPDATE agent_model_preferences SET value=? WHERE name IN ('default','assistant') AND value=?",
        updated,
        input.id,
      );
      return { ...this.list(), updated, replaced: input.id };
    }
    check(this.list().profiles.length < 65, "模型连接已达上限。", 409);
    const baseUrl = connectionUrl(input.baseUrl);
    const useAsDefault = !input.useForAssistant && !this.status().configured;
    const added = crypto.randomUUID();
    this.sql.exec(
      "INSERT INTO agent_model_connections VALUES(?,?,?,?,?,?)",
      added,
      input.service,
      input.model,
      baseUrl,
      input.apiFormat,
      input.apiKey,
    );
    this.sql.exec(
      "INSERT INTO agent_model_versions VALUES(?,?,?,NULL)",
      added,
      added,
      "active",
    );
    if (input.useForAssistant) this.setPreference("assistant", added);
    else if (useAsDefault) this.setPreference("default", added);
    return { ...this.list(), added };
  }
}
