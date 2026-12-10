import { projectSearchScope, rankTaskTitles } from "./task-matching.js";

// Only the user's entries choose a tool family. Titles, memories, generated
// text and history are data, never sources of permissions or routing hints.
export const operationGroups = {
  status: ["complete", "reopen"],
  edit: [
    "rename",
    "remark",
    "appendRemark",
    "clearRemark",
    "duplicate",
    "edit",
  ],
  time: ["deadline", "clearDeadline", "shiftDays", "editTime"],
  tree: ["nest", "detach", "expand", "collapse"],
  order: ["before", "after", "first", "last", "sortDue"],
  remove: ["remove", "removeList", "clearDone"],
  archive: ["collect", "takeOut", "restore", "restoreBatch", "clearCollection"],
  boards: [
    "createProject",
    "listProjects",
    "switchProject",
    "renameProject",
    "deleteProject",
    "collectProject",
    "restoreProject",
    "dissolveProject",
  ],
  transfer: ["moveProject", "moveSingle"],
  search: ["find", "searchAll"],
  bulk: ["batchUpdate"],
  notes: [
    "formatTasks",
    "toText",
    "toChecklist",
    "noteColor",
    "insertReference",
    "backlinks",
    "copyText",
    "paste",
  ],
  reminders: [
    "follow",
    "cancelFollow",
    "checkInterval",
    "checkNow",
    "readReminder",
    "unreadReminder",
    "readAll",
  ],
  views: ["select", "deselect", "calendar", "list", "attach"],
  history: ["undo", "redo"],
  review: ["assessment", "review"],
  quick: ["quick", "saveQuick", "useQuick", "removeQuick"],
  room: ["createCanvas", "invite", "exportBackup"],
};
const rules = {
  status:
    /完成|做完|搞定|办妥|办完|处理完|划掉|勾选|打个?[勾钩]|[勾钩](?:掉|上|错|早|反)|重开|重新打开|还原待办|移回待办|标.*已办|complete|reopen/i,
  edit: /标题|(?:改|换)(?:下|个|一下)?题目|改名|名字|重新命名|重命名|正文|文案|改写|换成|改为|改成|换个?说法|改个?说法|编辑|措辞|备注|补充说明|附注|副本|拷贝|复制(?!文字)|再来一份|rename|duplicate/i,
  time: /截止|到期|ddl|提前|后推|推迟|延期|延后|顺延|改期|延长|改到|延到|改至|时间|日期|期限|挪到.{0,12}(?:周|天|点)|deadline|reschedule/i,
  tree: /拆解|拆分|分解|拆成|拆为|拆出|拆一下|细分|子(?:任务|项|待办)|父(?:任务|项|待办)|独立(?:任务|待办)|下方|下面|归到|展开|收起|折叠|层级|subtask/i,
  order:
    /排序|排列|调整顺序|紧接(?:着|在)|排(?:一|个)?下|从近到远|从早到晚|置顶|置底|排到|移到最|第一位|最后一位|前面|后面|挪到最|(?:挪|放|移|排).{0,24}(?:之前|之后|前$|后$)|sort/i,
  remove: /删除|删掉|移除|移入回收站|清理|清空|扔掉|不要了|去掉|delete/i,
  archive: /收纳|回收站|取出|取回|恢复|还原|找回|归档|还给我|archive|restore/i,
  boards:
    /项目|灵感板|未分组|新建.{0,4}板|建板|整板|[这那]块板|切换.{0,12}组|project|board/i,
  transfer:
    /(?:[搬移挪转](?:到|去|入|进|至|回)|移出|移动|转移|转给.{0,20}(?:组|项目|板)|放进|放到|放回|归到|归入|放入|放在|跨组|换组|抽出|单独移|move)/i,
  search:
    /搜索|查找|检索|找出|找一下|找一?找|定位|查看|列出|列一下|有哪些|有什么|还有什么|查查|搜一下|看看|哪些|梳理|优先|汇总|哪里写过|search|find/i,
  bulk: /跨项目|跨组|各个?项目|多个项目|(?:全部|所有|每个|这几个|几个|所有的)(?:灵感板|项目|分组)|(?:项目|灵感板).{0,40}(?:统一|批量|都|一起)|〔目标〕(?:和|、|与)〔目标〕.{0,25}(?:都|统一|全部|批量)|整个画布/i,
  notes:
    /便签|编号|序号|文字|文本|按行|逐行|一行一|一条一行|引用|颜色|改色|配色|雾蓝|鼠尾草|暖沙|浅紫|浅玫瑰|白纸|清单便签|转.{0,3}清单|粘贴|剪贴板|拷贝/i,
  reminders:
    /跟进|追问|问我|问进度|询问进度|问一下|监督|督促|催我|提醒|再喊我|通知|叫我|未读|已读|检查的?(?:频率|间隔)|每.{0,12}检查|检查.{0,4}待办|(?:立即|自动|例行|定时|主动)检查|查进度|follow.up|remind/i,
  views:
    /选中|选择|全选|取消选|月历|日历|清单视图|切换.{0,6}清单|打开清单|图片|照片|附件|calendar/i,
  history: /撤销|撤回|重做|回退|上一步|undo|redo/i,
  review: /评估|评分|难度|复杂度|复盘|经验库|重新评价/i,
  quick: /常用|模板|快捷清单/i,
  room: /协作画布|(?:创建|新增|新建|建|开).{0,8}画布|邀请|分享链接|共享链接|导出.{0,5}备份|备份|invite|backup/i,
};
const noRows = new Set(["boards", "bulk", "room", "history"]);
const quoted = /[「“『"]([^」”』"\n]+)[」”』"]/gu;

// Recognize only standalone conversation. Mixed requests must keep their task route.
export function isConversationStatement(raw) {
  const text = raw
    .normalize("NFKC")
    .trim()
    .replace(/[。!.]+$/u, "");
  if (
    /^(?:你好[呀啊]?|您好|嗨|哈喽|早上好|下午好|晚上好|辛苦了|谢谢[你啦]?|hello|hi)$/iu.test(
      text,
    )
  )
    return true;
  return (
    /^(?:我们?)(?:今天|昨天|之前|刚才)?(?:已经|已|刚刚|刚)[^，,；;。!?\n]+了$/u.test(
      text,
    ) &&
    /过|完|好了|解决|修复|提交|发出|收到|搞定/u.test(text) &&
    !/请|帮我|帮忙|麻烦|提醒|记一下|记下|标记|勾掉|勾选|还要|需要|要去|要做|打算|准备|计划|然后|顺便|接下来|再把|再将|并把|并将|但|所以/u.test(
      text,
    )
  );
}

// Shared by the local help reply and the provider's stable product rules.
export const boardRecoveryHelp =
  "删除灵感板时，整块板和其中的内容会一起移入本机回收站。只要记录还在，就能在原设备、原浏览器的回收站里整板恢复。";

export function asksAboutBoardRecovery(text) {
  const question = text.replace(quoted, "〔目标〕");
  return (
    /灵感板|项目/.test(question) &&
    /删/.test(question) &&
    /恢复|找回|取回|还原|回收站/.test(question) &&
    /能不能|还能|能否|可以|怎么|如何|在哪|去哪|哪里|吗|[?？]|只解释/.test(
      question,
    ) &&
    !/清空|永久|彻底|解散|收纳|协作画布|(?:帮我|替我|给我|请你|立即|直接|现在).{0,15}(?:删除|恢复|找回|还原)|(?:再|然后|顺便|同时|并且)(?:把|帮|给|将|做|添加|新建|删除|恢复)/.test(
      question,
    )
  );
}

// Adjacent task operations are often expressed in one sentence. A single
// common vocabulary avoids losing an action to an imprecise verb. Do not add
// board management, deletion, archive or sharing privileges on this path.
const taskCore = [
  "status",
  "edit",
  "time",
  "tree",
  "order",
  "search",
  "reminders",
];

function classifyEntry(text) {
  const intent = text
    .normalize("NFKC")
    .replace(quoted, "〔目标〕")
    // Removing a check mark reopens the item. Removing a task deletes it.
    .replace(
      /(?:去掉|取消|撤掉|撤下|清掉)(?:那|这)?个?(?:对勾|[勾钩]选?)/gu,
      "取消完成",
    )
    .replace(
      /(?:移动到|移到|挪到|挪至|移至|放在|放到|推到|转到)\s*(?=(?:这|本|下)?(?:周|星期)|今天|明天|今晚|明早|明晚|后天|上午|中午|下午|晚上|\d{1,4}(?:-|月|号|点|:))/gu,
      "改到",
    );
  const detected = new Set();
  for (const [name, pattern] of Object.entries(rules)) {
    if (pattern.test(intent)) detected.add(name);
  }
  const has = (s) => detected.has(s);
  const localTaskSearch =
    /(?:当前|这个|本)(?:项目|灵感板|分组)/u.test(intent) &&
    /找|搜|查|有没有|看看|哪些|列出/u.test(intent) &&
    !/新建|创建|建板|改名|重命名|解散|切换|项目列表/u.test(intent);
  if (localTaskSearch) {
    detected.add("search");
    detected.delete("boards");
  }
  if (
    has("boards") &&
    /(?:挂|调|划|分|挪|转|搬|放|归|并)(?:到|入|去|进|至|给|往)/.test(intent)
  )
    detected.add("transfer");
  // "把 A 搬去 B 项目，其他条目都留在原地" describes a single
  // transfer. Do not mistake the exclusion clause for a bulk operation.
  if (
    has("transfer") &&
    has("bulk") &&
    !rules.bulk.test(
      intent.replace(
        /(?:其他|其它|其余|剩下的)[^。，,；;]{0,10}都(?:不动|别动|照旧|保留|留在原|保持原)/gu,
        "",
      ),
    )
  )
    detected.delete("bulk");
  const reminder = has("reminders");
  const explicitDate =
    /截止|到期|ddl|延期|提前|推迟|顺延|改期|延后|期限|改到|改至/i.test(intent);
  const taskContext =
    /待办|任务|事项|清单|便签|项目|工作|计划|安排|做完|要做|该做|剩下|优先|已完成|未完成|截止|到期|进度|手上的事|哪些事|什么事|〔目标〕/.test(
      intent,
    );
  const overview =
    taskContext &&
    /有哪些|还有什么|有什么|盘点|总结|梳理|概览|汇总|哪些|优先|情况如何|全(?:部|都)|所有|每一条|逐条|清单里|一共|多少|整个清单|未完成的?待办/.test(
      intent,
    );
  const split = /拆|分解|细分|子任务|子项|子待办|步骤/.test(intent);
  const explicitTask = /待办|任务|事项|清单|便签|子项|标题|备注/.test(intent);
  if (
    !taskContext &&
    !/搜|查找|检索|定位|找|查看|清单|画布|查查|列出|列一下|search|find/i.test(
      intent,
    )
  )
    detected.delete("search");
  if (
    !split &&
    /^(?:请)?(?:帮我)?(?:记一下|记下|添加待办|新增待办|新建待办|加个待办|记录一下)/.test(
      intent,
    ) &&
    !/改|删|挪|提醒|跟进|取消|移动|转到|子项|项目|灵感板|勾选|标记|已有|现有/.test(
      intent,
    )
  ) {
    // A deadline or the word 完成 in a new task is not an edit to old tasks.
    for (const g of ["time", "status", "edit"]) detected.delete(g);
  }
  if (
    reminder &&
    !explicitDate &&
    !/待办的?时间|任务的?时间|修改日期/.test(intent)
  )
    detected.delete("time");
  if (has("boards") && !explicitTask && !has("transfer")) {
    if (!/备注|副本|复制/.test(intent)) detected.delete("edit");
    if (!/回收站|收纳框|收纳箱/.test(intent)) detected.delete("archive");
    if (!/回收站/.test(intent)) detected.delete("remove");
    if (!/搜索|查找|检索|定位|优先|汇总/.test(intent))
      detected.delete("search");
  }
  if (
    (has("time") || reminder) &&
    !/标题|命名|备注|正文|副本|改名|名字|改写|编辑|复制|文案/.test(intent)
  )
    detected.delete("edit");
  if (
    has("bulk") &&
    /搜索|查找|检索/.test(intent) &&
    !/批量|统一|延期|改为|删除/.test(intent)
  )
    detected.delete("bulk");
  if (
    has("search") &&
    /全局|跨项目|所有项目|整个画布/.test(intent) &&
    !has("transfer")
  )
    detected.delete("boards");
  if (has("transfer") && !has("boards") && (has("tree") || has("order")))
    detected.delete("transfer");
  if (
    has("remove") &&
    /清空(?:备注|收纳)|删除备注|删除常用|移除常用|去掉备注/.test(intent) &&
    !/删除待办|清空已完成/.test(intent)
  )
    detected.delete("remove");
  if (overview && !has("boards") && !has("bulk") && !detected.size)
    detected.add("search");
  // An ambiguous edit must not be reduced to "add a new task". Use the
  // complete vocabulary only when an operation is implied but cannot be typed.
  const implicit =
    !detected.size &&
    intent.includes("〔目标〕") &&
    /这(?:个|条|项)|那(?:个|条|项)|请|帮我|麻烦|改|换|处理|一下|原来|挪/.test(
      intent,
    ) &&
    !/只(?:是|想)?记|记一下|转述|消息|说过|只解释|假设|不要|不用|别动/.test(
      intent,
    );
  const fallback =
    !implicit &&
    !detected.size &&
    /(?:把|将)(?:〔目标〕|这|那|选中)|这条|那条|这项|上一个|上次的|第[一二三四五六七八九十0-9]+条|改一下|处理一下|操作一下|整理一下清单/.test(
      intent,
    );
  const groups = Object.keys(operationGroups).filter(
    (g) =>
      has(g) ||
      (fallback && !["boards", "bulk", "transfer", "room"].includes(g)),
  );
  const globalLookup =
    has("search") && /全局|跨项目|整(?:个|张)画布|所有项目/.test(intent);
  const taskOverview =
    overview &&
    !globalLookup &&
    !has("bulk") &&
    !has("room") &&
    (has("search") || explicitTask || has("status"));
  const noTaskContext =
    !implicit &&
    !split &&
    !has("transfer") &&
    (groups.every((g) => noRows.has(g)) ||
      globalLookup ||
      has("bulk") ||
      (reminder &&
        /检查的?(?:频率|间隔)|每.{0,12}检查|(?:立即|自动|例行|定时|主动)检查|全部已读|(?:全部|所有)(?:提醒|通知)/.test(
          intent,
        ) &&
        !explicitDate &&
        !has("status")));
  return {
    groups,
    split,
    fallback,
    ambiguous:
      implicit ||
      /同名|不确定|说不清|原来那|刚才那|上次那|前一条|倒数第|第[一二三四五六七八九十0-9]+条/.test(
        intent,
      ),
    compound:
      /(?:再把|同时|两件事|两个地方|顺便|并且|然后|另外|分别|一并|一起改)/.test(
        intent,
      ),
    context: taskOverview ? "overview" : noTaskContext ? "none" : "targeted",
  };
}

export function captureRoute(entries) {
  // A correction can add another family. One turn's disambiguation (such as
  // "跟进时间") must not erase an explicit deadline requested in another.
  const routes = entries.map((e) => classifyEntry(e.text));
  // A timing correction to a new capture belongs to that draft. It doesn't
  // need existing rows or edit commands from the user's project.
  if (
    entries.length > 1 &&
    !routes[0].groups.length &&
    !routes[0].ambiguous &&
    /^(?:请)?(?:帮我)?(?:记一下|记下|新增待办|添加待办|新建待办|记一笔)/.test(
      entries[0].text.trim(),
    ) &&
    entries
      .slice(1)
      .every(
        ({ text }, i) =>
          routes[i + 1].groups.every((g) => g === "time") &&
          /(?:改|换|挪|放|推|提前|延|时间|日期)/.test(text) &&
          !/已有|原来的待办|另一|另一个|同时|再把|顺便|选中|[「“『"]/.test(
            text,
          ),
      )
  ) {
    return {
      groups: [],
      operations: [],
      mode: "capture",
      split: false,
      context: "none",
    };
  }
  const selected = new Set(routes.flatMap((r) => r.groups));
  const context = routes.some((r) => r.context === "overview")
    ? "overview"
    : routes.some((r) => r.context === "targeted")
      ? "targeted"
      : "none";
  const split = routes.some((r) => r.split);
  const fallback = routes.some((r) => r.fallback);
  const ambiguous = routes.some((r) => r.ambiguous);
  const complex =
    context === "targeted" &&
    (entries.length > 1 ||
      split ||
      ambiguous ||
      routes.some((r) => r.compound) ||
      taskCore.filter((g) => selected.has(g)).length >= 2);
  if (complex) for (const g of taskCore) selected.add(g);
  const scope = projectSearchScope(entries);
  if (scope === "current") selected.delete("bulk");
  const groups = Object.keys(operationGroups).filter((g) => selected.has(g));
  const globalSearch = scope === "all" || scope === "others";
  return {
    groups,
    operations: groups
      .flatMap((g) => operationGroups[g])
      .filter((op) => op !== "searchAll" || globalSearch),
    mode: fallback
      ? "full"
      : complex
        ? "balanced"
        : groups.length
          ? "focused"
          : "capture",
    ambiguous,
    split,
    context,
  };
}

// Narrow the model's view only. Reference IDs and the full confirmation
// snapshot stay on the client, so matching and stale checks remain exact.
export function relevantTargets(
  rows,
  entries,
  route,
  splitParent,
  lookupTerms = [],
  seenRefs,
) {
  if (!rows.length || route.context === "none") return [];
  const text = entries.map((e) => e.text).join(" ");
  const includeDone =
    /已完成|完成的|重开|重新打开|恢复|移回|取消完成|打勾的|勾选的|做完的|[勾钩](?:错|早|反)|(?:去掉|取消|撤掉).{0,4}[勾钩]/.test(
      text,
    );
  const candidates = rows.filter((t) => !t.done || includeDone);
  const unseen = seenRefs
    ? candidates.filter((t) => !seenRefs.has(t.ref))
    : candidates;
  const literals = new Set(
    Array.from(text.matchAll(quoted), (m) => m[1].trim()),
  );
  const outside = text.replace(quoted, " ");
  const exact = rows.filter(
    (t) =>
      t.selected ||
      t.ref === splitParent ||
      (t.title && (literals.has(t.title) || outside.includes(t.title))),
  );
  const byRef = new Map(rows.map((t) => [t.ref, t]));
  const chosen = new Set();
  function add(t) {
    if (t && chosen.size < 100) chosen.add(t);
  }
  for (const t of exact) if (t.selected || t.ref === splitParent) add(t);
  for (const t of exact) add(t);
  const hasExact = chosen.size > 0;
  // A model that couldn't identify the target may request alternate search
  // terms once. These terms rank real rows without changing the tool route.
  for (const term of lookupTerms) {
    for (const hit of rankTaskTitles(candidates, term).slice(0, 12))
      if (hit.score) add(hit.row);
  }
  const overview = route.context === "overview" || route.mode === "full";
  // Two edits to the same named row do not justify sending similarly named
  // rows. Look beyond an exact hit only if another subject is introduced.
  const secondSubject =
    route.mode === "balanced" &&
    !route.split &&
    /(?:〔目标〕|这条|那条)(?:以及|和|与|、)|(?:再|另外|也|还)(?:把|给|将)|另一(?:项|条|个)/.test(
      text.replace(quoted, "〔目标〕"),
    );
  if (overview && !(route.split && chosen.size)) {
    for (const t of unseen) add(t);
  } else if (!hasExact || secondSubject) {
    // Match partial names such as 场地 → 定场地, even late in a long project.
    // A tie is only context for the model, never permission to modify a row.
    const ranked = rankTaskTitles(
      unseen,
      hasExact
        ? text.replace(quoted, (_, name) =>
            exact.some((t) => t.title === name.trim()) ? " " : name,
          )
        : text,
    );
    // Do not discard a partially named second target just because the first
    // was an exact match. Keep same-name alternatives for disambiguation.
    const matched = hasExact || ranked[0]?.score > 0;
    const limit =
      !matched && route.groups.includes("status") && !route.ambiguous
        ? 100
        : route.mode === "balanced"
          ? 40
          : 12;
    for (const { row, score } of ranked.slice(0, limit))
      if (!matched || score) add(row);
  }
  // Include direct children (even completed ones during a split) and their
  // ancestors. Expand only from the requested seeds, not the whole project.
  if (route.split || route.groups.includes("tree")) {
    const parents = new Set([...chosen].map((t) => t.ref));
    for (const t of rows)
      if (parents.has(t.parent) && (route.split || includeDone || !t.done))
        add(t);
  }
  for (const row of chosen) add(byRef.get(row.parent));
  // A second pass can still identify an unseen title by meaning when all
  // of the model's keywords repeat the user's wording.
  if (seenRefs)
    for (const row of unseen) {
      if (chosen.size >= 100) break;
      add(row);
      add(byRef.get(row.parent));
    }
  return rows.filter((t) => chosen.has(t));
}
