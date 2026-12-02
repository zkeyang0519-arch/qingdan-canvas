const sourceKey = ({ bindingId, chatId, messageId }) =>
  JSON.stringify([bindingId, chatId, messageId]);
const searchKey = ({ query, bindingId, chatId, dateFrom, dateTo }) =>
  JSON.stringify([query, bindingId, chatId, dateFrom, dateTo]);
const hasText = (s) => typeof s === "string" && !!s.trim();
function validDate(value) {
  if (!hasText(value) || !Number.isFinite(Date.parse(value))) return false;
  if (/^\d{4}-\d{2}-\d{2}$/u.test(value))
    return new Date(value).toISOString().slice(0, 10) === value;
  return /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/iu.test(value);
}

// Keep only identifiers and opaque cursor bindings in memory for this turn.
// The Worker independently authorizes every lookup and owns the transcripts.
export class ChatHistoryTurn {
  lookups = 0;
  readOriginal = false;
  sources = new Set();
  bindings = new Set();
  chats = new Set();
  cursors = new Map();
  invalidCalls = 0;
  retriedAnswer = false;

  get hasHits() {
    return this.sources.size > 0;
  }
  get needsTool() {
    return !this.lookups || (this.hasHits && !this.readOriginal);
  }
  policy() {
    return {
      first: !this.lookups,
      hasHits: this.hasHits,
      needsTool: this.needsTool,
    };
  }
  boundary() {
    if (!this.needsTool) return { continue: false };
    if (this.retriedAnswer)
      throw Error("本轮未取得可核对的聊天原文，请调整关键词后重试。");
    this.retriedAnswer = true;
    return {
      continue: true,
      message: this.hasHits
        ? "以上草稿尚未核实。请 read_chat_history 读取实际命中原文，再给结论；候选不相关时可换关键词继续检索。"
        : "请先用 search_chat_history 传入简短关键词 query，根据真实查证结果再回答。",
    };
  }
  invalid(message) {
    if (++this.invalidCalls > 2)
      throw Error("历史查证参数多次无效，请在选择来源项目后重新查询。");
    return { status: "invalid_arguments", message };
  }
  parametersError(action, args) {
    if (
      !this.lookups &&
      (action !== "search" || Object.keys(args).some((k) => k !== "query"))
    )
      return '首轮搜索只传 query，例如 {"query":"上线"}。项目范围已固定，暂不传任何编号、日期或游标。';
    if (args.bindingId !== undefined && !this.bindings.has(args.bindingId))
      return "bindingId 须复制本轮返回的项目编号；不填写会在用户已选择的范围中搜索。";
    if (args.chatId !== undefined && !this.chats.has(args.chatId))
      return "chatId 须复制本轮返回的聊天编号；项目或聊天标题不能作为编号。";
    if (action === "read") {
      if (!this.sources.has(sourceKey(args)))
        return "请从本轮返回的同一条来源原样复制 bindingId、chatId、messageId。";
      if (
        args.offset !== undefined &&
        (!Number.isInteger(args.offset) ||
          args.offset < 0 ||
          args.offset > 64000)
      )
        return "offset 使用目标消息返回的 nextOffset。";
      return;
    }
    if (!hasText(args.query) || args.query.length > 160)
      return "query 须为 1 至 160 字符的主题关键词。";
    if (
      [args.dateFrom, args.dateTo].some((v) => v !== undefined && !validDate(v))
    )
      return "只在已知日期时传 YYYY-MM-DD 或带时区的 ISO 时间；否则省略日期。";
    if (
      args.cursor !== undefined &&
      this.cursors.get(args.cursor) !== searchKey(args)
    )
      return "游标须使用同一查询条件返回的 nextCursor；改变查询条件请省略 cursor。";
  }
  async call(action, raw, lookup) {
    const args = Object.fromEntries(
      Object.entries(raw).filter(([, v]) => v !== null && v !== undefined),
    );
    const problem = this.parametersError(action, args);
    if (problem) return this.invalid(problem);
    let result;
    try {
      result = await lookup(action, args);
    } catch (error) {
      if (error.code === "HISTORY_QUERY_INVALID")
        return this.invalid(
          "请核对关键词、实际项目和聊天编号、日期区间或游标后重试。",
        );
      throw error;
    }
    const rows = action === "search" ? result.items : result.messages;
    if (!Array.isArray(rows)) throw Error("历史查证服务未返回有效结果。");
    if (action === "read") {
      if (
        !rows.some((m) => sourceKey(m) === sourceKey(args) && hasText(m.text))
      )
        throw Error("历史来源未返回所请求的原文。");
      this.readOriginal = true;
    }
    for (const row of rows) {
      if (
        !hasText(row.bindingId) ||
        !hasText(row.chatId) ||
        !hasText(row.messageId)
      )
        throw Error("历史查证服务未返回有效来源。");
      this.sources.add(sourceKey(row));
      this.bindings.add(row.bindingId);
      this.chats.add(row.chatId);
    }
    if (action === "search" && result.nextCursor)
      this.cursors.set(result.nextCursor, searchKey(args));
    this.lookups++;
    if (action === "search" && result.verifiedOriginals !== undefined) {
      const originals = result.verifiedOriginals;
      // A preview only counts as a read when the Worker supplies the complete
      // page of authorized originals. Keep ordinary snippet-only searches usable.
      if (
        !args.cursor &&
        !result.nextCursor &&
        rows.length > 0 &&
        Array.isArray(originals) &&
        originals.length === rows.length &&
        originals.every(
          (o, i) =>
            o?.source &&
            sourceKey(o.source) === sourceKey(rows[i]) &&
            o.source.bindingRevision === rows[i].bindingRevision &&
            !o.truncated &&
            hasText(o.text),
        )
      ) {
        this.readOriginal = true;
        return { verifiedOriginals: originals, nextCursor: null };
      }
      return { items: rows, nextCursor: result.nextCursor ?? null };
    }
    return result;
  }
}
