// The server resolves the same account preference and project fallback as capture.
// Only the scope is needed to check access, even when retrying a failed note.
export async function checkAssistantConnection(request, target, options = {}) {
  const { model, host, source, status, listed, editable } = await request(
    "/api/agent/chat/arranged-connection",
    { ...options, method: "POST", body: target },
  );
  const name = model + " · " + host + (source ? "（" + source + "）" : "");
  if (status === 401) {
    const help = editable
      ? "请在「管理连接」中更新对应的 API 密钥，或新建助手连接。"
      : "请更新本机配置，或为排列助手选择其他连接。";
    return {
      ok: false,
      message: name + " 的密钥验证失败（HTTP 401）。" + help,
    };
  }
  if (status === 403)
    return {
      ok: false,
      message: name + " 拒绝访问模型列表（HTTP 403），请检查服务商的访问权限。",
    };
  if (listed === true)
    return {
      ok: true,
      message: name + " 已通过连接检查，服务商列出了该模型。",
    };
  if (listed === false)
    return { ok: false, message: name + " 已连接，但可用列表里没有这个模型。" };
  return {
    ok: false,
    message: name + " 未返回可用的模型列表（HTTP " + status + "）。",
  };
}
