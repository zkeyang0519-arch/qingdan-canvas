import { auth } from "@modelcontextprotocol/client";
import { check, HttpError } from "../http";
import {
  waaoIssuer,
  waaoMcpUrl,
  waaoScopes,
} from "../../shared/agent/waao-endpoint.mjs";

export function publicMcpUrl(value) {
  let u;
  try {
    u = new URL(value);
  } catch {}
  check(
    u &&
      u.protocol === "https:" &&
      !u.username &&
      !u.password &&
      !u.hash &&
      u.hostname.includes(".") &&
      !/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname) &&
      !u.hostname.includes(":") &&
      !/(^|\.)(localhost|local|internal|test-local)\.?$/i.test(u.hostname),
    "请输入可从公网访问的 HTTPS MCP 地址。",
  );
  return u;
}
export const hexNonce = () => crypto.randomUUID() + crypto.randomUUID();
const encode = new TextEncoder();
const to64 = (b) =>
  btoa(Array.from(new Uint8Array(b), (v) => String.fromCharCode(v)).join(""));
const from64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export async function privateRecord(secret, scope, value, decrypt = false) {
  check(
    typeof secret === "string" && secret.length === 44,
    "官网 MCP 凭据存储尚未配置。",
    503,
  );
  const key = await crypto.subtle.importKey(
    "raw",
    from64(secret),
    "AES-GCM",
    false,
    [decrypt ? "decrypt" : "encrypt"],
  );
  const iv = decrypt
    ? from64(value.iv)
    : crypto.getRandomValues(new Uint8Array(12));
  const params = {
    name: "AES-GCM",
    iv,
    additionalData: encode.encode(JSON.stringify(scope)),
  };
  if (decrypt)
    return JSON.parse(
      new TextDecoder().decode(
        await crypto.subtle.decrypt(params, key, from64(value.data)),
      ),
    );
  return {
    iv: to64(iv),
    data: to64(
      await crypto.subtle.encrypt(
        params,
        key,
        encode.encode(JSON.stringify(value)),
      ),
    ),
  };
}

// All provider state, including the PKCE verifier and DCR identity, survives
// eviction in the account's encrypted service record. It is never UI state.
export async function webMcpOAuth(
  row,
  secret,
  origin,
  action,
  query,
  returnTo,
  http = fetch,
) {
  const waao = row.kind === "waao";
  const callback =
    origin + (waao ? "/local/waao/callback" : "/local/mcp/callback/" + row.id);
  const now = Date.now();
  if (action === "login") {
    if (
      secret.pending?.until > now &&
      secret.pending.origin === origin &&
      secret.pending.url
    )
      return { url: secret.pending.url };
    secret.pending = {
      state: hexNonce(),
      until: now + 600000,
      origin,
      returnTo,
    };
  }
  if (action === "callback") {
    check(
      secret.pending &&
        secret.pending.origin === origin &&
        secret.pending.until > now &&
        secret.pending.state === query.state,
      "授权请求已过期，请重新连接。",
      409,
    );
    check(
      !query.error && typeof query.code === "string" && query.code.length > 0,
      "服务授权已取消。",
      400,
    );
  }
  const provider = {
    redirectUrl: callback,
    clientMetadata: {
      client_name: "轻单官网 Agent",
      redirect_uris: [callback],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      ...(waao ? { scope: waaoScopes } : {}),
    },
    state: () => secret.pending?.state,
    clientInformation: () => secret.client,
    saveClientInformation: (v) => {
      secret.client = v;
    },
    tokens: () => secret.tokens,
    saveTokens: (v) => {
      secret.tokens = v;
      secret.expires = now + 1000 * (v.expires_in ?? 3600);
    },
    discoveryState: () => secret.discovery,
    saveDiscoveryState: (v) => {
      secret.discovery = v;
    },
    authorizationServerUrl: () => secret.issuer,
    saveAuthorizationServerUrl: (v) => {
      secret.issuer = v;
    },
    resourceUrl: () => secret.resource,
    saveResourceUrl: (v) => {
      secret.resource = v;
    },
    codeVerifier: () => {
      check(secret.pending?.verifier, "请重新开始授权。", 409);
      return secret.pending.verifier;
    },
    saveCodeVerifier: (v) => {
      check(secret.pending, "请在设置中连接服务。", 409);
      secret.pending.verifier = v;
    },
    redirectToAuthorization: (url) => {
      const dest = publicMcpUrl(url);
      check(
        secret.pending && (!waao || dest.origin === waaoIssuer),
        "授权服务地址无效。",
        400,
      );
      secret.pending.url = dest.href;
    },
    invalidateCredentials: (what) => {
      if (what === "tokens" || what === "all") {
        delete secret.tokens;
        delete secret.expires;
      }
      if (what === "client" || what === "all") delete secret.client;
      if (what === "discovery" || what === "all") {
        delete secret.discovery;
        delete secret.issuer;
        delete secret.resource;
      }
      if (what === "verifier" && secret.pending) delete secret.pending.verifier;
    },
  };
  const result = await auth(provider, {
    serverUrl: row.url,
    ...(waao
      ? {
          scope: waaoScopes,
          resourceMetadataUrl: new URL(
            "/.well-known/oauth-protected-resource/api/mcp",
            waaoMcpUrl,
          ),
        }
      : secret.metadata
        ? { resourceMetadataUrl: new URL(secret.metadata) }
        : {}),
    ...(action === "login"
      ? { forceReauthorization: true }
      : action === "callback"
        ? { authorizationCode: query.code, iss: query.iss }
        : {}),
    fetchFn: async (input, init) => {
      const url = publicMcpUrl(input instanceof Request ? input.url : input);
      if (waao)
        check(
          [waaoIssuer, new URL(waaoMcpUrl).origin].includes(url.origin),
          "WAAO 授权地址与官网不符。",
          403,
        );
      const response = await http(input, {
        ...init,
        redirect: "manual",
        signal: AbortSignal.timeout(15000),
      });
      if (response.status >= 300 && response.status < 400)
        throw new HttpError(502, "授权服务返回了未预期的跳转。");
      return response;
    },
  });
  if (result === "REDIRECT") {
    check(
      action === "login" && secret.pending?.url,
      "请在工具设置中重新授权。",
      401,
    );
    return { url: secret.pending.url };
  }
  const target = secret.pending?.returnTo;
  delete secret.pending;
  secret.origin = origin;
  return { returnTo: target };
}
