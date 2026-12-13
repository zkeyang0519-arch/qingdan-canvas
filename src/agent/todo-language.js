import { blockText } from "../canvas/model.js";
import { Temporal } from "temporal-polyfill";
import { resolveCaptureTimes } from "../../shared/agent/capture-time.ts";
import {
  asksAboutBoardRecovery,
  boardRecoveryHelp,
  captureRoute,
  relevantTargets,
} from "../../shared/agent/capture-routing.js";
import { splitRequest } from "./task-breakdown.js";
import { workspaceRequest } from "./workspace-language.js";
import { lookupText } from "../../shared/agent/task-matching.js";
import { otherProjectLookup, singleTaskLookup } from "./task-lookup.js";

// Only send short, round-local references. Object IDs, the recycle bin,
// personal reviews, clipboard and full remarks stay on the device.
export function fingerprint(value) {
  let a = 2166136261,
    b = 5381;
  for (const ch of JSON.stringify(value)) {
    const code = ch.codePointAt(0);
    a = Math.imul(a ^ code, 16777619);
    b = Math.imul(b, 33) ^ code;
  }
  return (a >>> 0).toString(36) + "." + (b >>> 0).toString(36);
}

export function taskStamp(t) {
  return fingerprint([
    t.note.id,
    t.note.noteKind,
    t.article ? t.note.blocks : t.block,
    t.locked,
  ]);
}

export function snapshotTasks(page, selected = []) {
  const rows = page.tasks;
  const refs = new Map(rows.map((t, i) => [t.key, "t" + (i + 1)]));
  const selection = new Set(selected);
  return rows.map((t) => ({
    ref: refs.get(t.key),
    id: t.key,
    noteId: t.note.id,
    title: blockText(t.block).trim().slice(0, 500),
    parent: refs.get(t.parentKey) ?? null,
    done: !!t.block.done,
    locked: !!t.locked,
    start: t.block.dueStartAt ?? null,
    due: t.block.dueAt ?? null,
    selected: selection.has(t.key),
    stamp: taskStamp(t),
  }));
}

export function modelTargets(job, lookupTerms = [], seenRefs) {
  const route = captureRoute(job.entries);
  const picked = job.handoff
    ? job.snapshot.filter((t) => t.selected)
    : relevantTargets(
        job.snapshot,
        job.entries,
        route,
        route.split ? splitRequest(job)?.target?.ref : null,
        lookupTerms,
        seenRefs,
      );
  const date = (at) =>
    at
      ? Temporal.Instant.from(at)
          .toZonedDateTimeISO(job.timeZone)
          .toPlainDateTime()
          .toString({ smallestUnit: "minute" })
      : null;
  const visible = new Set(picked.map((t) => t.ref));
  return picked.map((t) => ({
    ref: t.ref,
    title: t.title.slice(0, 200),
    parent: visible.has(t.parent) ? t.parent : null,
    done: t.done,
    locked: t.locked,
    due: date(t.due),
    start: date(t.start),
    selected: t.selected,
  }));
}

const unquote = (text) =>
  text
    .trim()
    .replace(/^[「“『"](.+)[」”』"]$/u, "$1")
    .trim();
const simpleCommands = new Map([
  ["清空已完成", "clearDone"],
  ["清空已完成待办", "clearDone"],
  ["清空已完成的待办", "clearDone"],
  ["按截止时间排序", "sortDue"],
  ["按截止日期排序", "sortDue"],
  ["按DDL排序", "sortDue"],
  ["撤销", "undo"],
  ["撤销上一步", "undo"],
  ["重做", "redo"],
  ["重做上一步", "redo"],
  ["打开月历", "calendar"],
  ["切换到月历", "calendar"],
  ["打开清单", "list"],
  ["切换到清单", "list"],
  ["打开常用清单", "quick"],
  ["粘贴为待办", "paste"],
  ["添加图片", "attach"],
  ["取消全选", "deselect"],
  ["取消选择", "deselect"],
]);
const verbs = [
  ["移入回收站|删除待办|删除", "remove"],
  ["删除整张清单", "removeList"],
  ["标记完成|勾选完成|完成待办|完成", "complete"],
  ["移回未完成|取消完成|重新打开|重开", "reopen"],
  ["移为独立待办|移出子待办|移为独立任务", "detach"],
  ["清空备注|清除备注|删除备注", "clearRemark"],
  ["取消截止时间|清除截止时间|清除时间|取消截止日期", "clearDeadline"],
  ["复制文字|复制待办文字", "copyText"],
  ["创建副本|复制一份|复制待办|复制", "duplicate"],
  ["收纳", "collect"],
  ["定位|找到|查看待办", "find"],
  ["选中", "select"],
  ["展开", "expand"],
  ["折叠|收起", "collapse"],
  ["评估|查看评估", "assessment"],
  ["复盘|补充复盘", "review"],
  ["编辑", "edit"],
  ["设置时间", "editTime"],
  ["置顶", "first"],
  ["置底", "last"],
  ["收录到常用清单", "saveQuick"],
].map(([words, op]) => [new RegExp("^(" + words + ")(.+)$", "u"), op]);
const command = (op, target = "", value = "") => ({
  tasks: [],
  commands: [{ op, target, value }],
});
const helpText = [
  "可以直接说，也可以右键某条待办，选「交给助手」。",
  "• 新建灵感板「春季拍摄」，添加待办：选场地、写脚本",
  "• 列出所有项目／切换到项目「春季拍摄」／收纳灵感板「春季拍摄」",
  "• 全局搜索「合同」／所有项目的未完成待办都延期两天",
  "• 把未完成待办整理成编号文字／把「拍摄」转成文字便签",
  "• 「写脚本」半小时后问我一次进度／取消「写脚本」的跟进",
  "• 每30分钟检查一次待办／全部提醒标为已读",
  "• 从回收站批量恢复「选场地」、「写脚本」／导出画布备份",
  "• 把「写脚本」移到灵感板「春季拍摄」，或移回未分组",
  "• 给「品牌拍摄」添加子待办：确认服装、核对脚本",
  "• 把「核对脚本」移到「客户交付」下面",
  "• 把「确认服装」的截止时间改到周五下午三点",
  "• 把「品牌拍摄」的未完成子待办都延期两天",
  "• 完成「核对脚本」／取消完成「核对脚本」",
  "• 修改标题、追加备注、置顶、复制、按截止时间排序",
  "• 收纳、取出、删除、从回收站恢复、撤销、重做",
  "• 选中待办、折叠子项、打开月历、管理常用清单、查看评估、补充复盘",
].join("\n");
const containsDate =
  /周[一二三四五六日天]|这周|本周|下周|星期|明天|今天|后天|截止|明早|明晚|今晚|点半|\d[:：]\d|\d月|\d号|\d{4}-|下午|早上|晚上|上午|下月|本月|ddl/i;

// Only consume a complete creation instruction. In particular, a board name
// must not swallow a second instruction, a question, or a task's deadline.
const boardNameQuestion = "灵感板叫什么名字？可以回复「叫春季拍摄」。";
const commandText = (text) =>
  text
    .trim()
    .replace(/^(?:请)?(?:帮我|帮忙|麻烦)?(?:把|将)?/u, "")
    .replace(/[。！!]$/u, "")
    .trim();

// Keep compound requests out of the single-task parser even when the model
// is needed for dates, remarks or parent references.
export function projectCreationInput(job) {
  if (job.entries?.length !== 1) return null;
  let text = commandText(job.entries[0].text);
  const prior = job.history?.at(-1);
  if (
    prior?.role === "assistant" &&
    prior.text === boardNameQuestion &&
    /^(?:叫|取名|命名为|名字叫|名称为)/u.test(text)
  )
    text = "新建灵感板" + text;
  const start = text.match(
    /^(?:给我|为我)?(?:创建|新建|建立|新增|添加|建|开)(?:一个|一块|个|块)?(?:新的?)?\s*([\s\S]+)$/u,
  );
  if (!start) return null;
  const body = start[1];
  const prefix = body.match(
    /^(?:灵感板|项目(?=$|[，,：:\s「“『"]|名字|名称|叫|名为|取名|命名))(?:[，,]?\s*(?:名字(?:叫|是)|名称(?:为|是)|取名为?|命名为|叫做?|名为))?[：:\s]*(.*)$/su,
  );
  const suffix =
    !prefix &&
    body.match(
      /^(?:(?:叫做?|名为|名叫|名字叫)\s*(.+?)|([「“『"].+?[」”』"]))\s*的?(?:灵感板|项目)$/u,
    );
  if (!prefix && !suffix) return null;
  return (prefix?.[1] ?? suffix[1] ?? suffix[2]).trim();
}

function createProjectRequest(raw, named) {
  if (!raw)
    return {
      tasks: [],
      commands: [],
      text: boardNameQuestion,
      needsClarification: true,
    };
  const parts = raw.match(
    /^([「“『"][^」”』"]+[」”』"]|[^「“『"」”』，,、；;\n]+?)(?:[，,；;\n]\s*|\s*(?=并(?:且)?(?:把|将|添加|新增|新建))|$)([\s\S]*)$/u,
  );
  if (!parts) return null;
  const name = unquote(parts[1]);
  if (
    !name ||
    (!/^[「“『"]/.test(parts[1]) &&
      /(?:怎么|如何|可以吗|什么|吗$|能否|然后|再把|并且|添加待办|新建待办|放进去|改成|不用|不要)/.test(
        name,
      ))
  )
    return null;
  const result = command("createProject", "", name);
  const follow = parts[2].trim().replace(/^(?:并且?|然后|再)/u, "");
  if (!follow) return result;
  const add = follow.match(
    /^(?:在里面|在其中|在板内)?(?:添加|新增|新建|加入|加上)(?:待办|任务)[：:]\s*([\s\S]+)$/u,
  );
  if (
    add &&
    !containsDate.test(add[1]) &&
    !/子任务|子待办|备注|然后|再把|并且/.test(add[1])
  ) {
    const titles = add[1]
      .split(/[、，,；;\n]/)
      .map(unquote)
      .filter(Boolean);
    if (titles.length)
      return {
        ...result,
        tasks: titles.map((title) => ({ title, detail: "" })),
      };
  }
  const move = follow.match(
    /^(?:把|将)(.+?)(?:放|移|移动|转移)(?:进去|进来|到里面|到新板|到新项目|入新板|入新项目)$/u,
  );
  if (!move || !named(move[1])) return null;
  result.commands.push({
    op: "moveProject",
    target: named(move[1]),
    value: name,
  });
  return result;
}
function specifiedTime(text, job) {
  const date = text.trim().normalize("NFKC");
  if (/^\d{4}-\d\d-\d\d(?:[ T]\d\d:\d\d)?$/.test(date))
    return date.replace(" ", "T");
  if (
    !/^(?:今天|今晚|明天|明早|明晚|后天|(?:这|本|下)?个?(?:周|星期|礼拜)(?:末|工作日|[一二三四五六日天])?)(?:上午|中午|下午|晚上|傍晚|早上|凌晨)?(?:[\d零一二三四五六七八九十两]+[点时:](?:[\d零一二三四五六七八九十两]+分?|半|一刻|三刻)?)?$/u.test(
      date,
    )
  )
    return null;
  return resolveCaptureTimes(
    [{ text: date, at: job.entries[0].at }],
    job.timeZone,
    [{ title: "" }],
  )[0];
}

// Use local commands only for fully specified instructions. Open-ended
// planning, dates in prose and multi-turn instructions go through BYOK.
export function directRequest(job) {
  if (
    job.entries.length === 2 &&
    job.questions?.[0]?.text === boardNameQuestion &&
    projectCreationInput({ ...job, entries: job.entries.slice(0, 1) }) === ""
  ) {
    const name = job.entries[1].text
      .trim()
      .replace(/^(?:叫做?|取名为?|命名为|名字叫|名称为)/u, "");
    if (
      name &&
      name.length <= 80 &&
      !/[，,；;\n？?。]|(?:取消|不要|不建|算了|改为|换成|等等|先别)|^(?:请|帮我|新增待办|新建|添加待办|删除|完成|把|将)/u.test(
        name,
      )
    )
      return createProjectRequest(name, () => null);
  }
  if (job.entries.length !== 1 || !job.snapshot) return null;
  const text = commandText(job.scopedText ?? job.entries[0].text);
  if (job.handoff) {
    if (/^(完成|标记完成|全部完成)$/.test(text))
      return command("complete", "selected");
    if (/^(取消完成|移回未完成)$/.test(text))
      return command("reopen", "selected");
  }
  if (asksAboutBoardRecovery(text))
    return { tasks: [], commands: [], text: boardRecoveryHelp };
  if (
    /^(?:操作示例|帮助|你能做什么|可以做哪些操作|待办操作帮助|\/help)[？?]?$/.test(
      text,
    )
  )
    return { tasks: [], commands: [], text: helpText };
  if (
    /[?？]|^(能否|怎么|如何|不要|别|如果|可不可以|可否|是否|为什么)/.test(text)
  )
    return null;
  const outside = !job.scopeExplicit && otherProjectLookup(text);
  if (outside)
    return { ...command(outside.op, "name:" + outside.query), confirm: true };
  const named = (value) => {
    const title = unquote(value);
    if (/^(这条|这个|当前|它|该)(待办|任务|事项|便签|清单)?$/.test(title)) {
      const selected = job.snapshot.filter((t) => t.selected);
      if (job.focus || selected.length === 1)
        return job.focus || selected[0].ref;
    }
    if (/^(选中|选中的|所选|所选的)(?:任务|待办|事项)?$/.test(title))
      return "selected";
    if (/^(?:全部|所有)未完成(?:的)?(?:待办|任务|事项)?$/.test(title))
      return "pending";
    if (/^(?:全部|所有)已完成(?:的)?(?:待办|任务|事项)?$/.test(title))
      return "done";
    if (title && job.snapshot.some((t) => t.title === title))
      return "name:" + title;
    if (
      title &&
      /(?:转回|转成|转为|转换为|转换成|改成)(?:待办)?清单$/.test(text)
    ) {
      const articles = job.snapshot.filter((t) =>
        t.title.startsWith(title + "\n"),
      );
      if (articles.length === 1) return articles[0].ref;
    }
    const clean = unquote(
      value.replace(/^(?:给|为)?(?:待办|任务)?(?=[「“『"])/u, ""),
    );
    return clean && job.snapshot.some((t) => t.title === clean)
      ? "name:" + clean
      : null;
  };
  // Only a standalone, explicit old and new title may take this path. Keep
  // the confirmation preview used when it previously went through BYOK.
  const rename = text.match(
    /^(?:给)?([「“『"][^」”』"\n]+[」”』"]|这条(?:待办|任务)?)(?:这(?:条|个)(?:待办|任务)?)?的?(?:标题|名称|名字)(?:换|改|修改|调整)(?:一下|下)?[，,；;\s]*(?:新标题|新名字|新名称)(?:用|叫|定为|写成|换成|是|为|改为)[：:\s]*[「“『"]([^」”』"\n]+)[」”』"]$/u,
  );
  if (rename) {
    const target = named(rename[1]);
    if (target && /^(?:name:|t\d+$)/.test(target))
      return { ...command("rename", target, rename[2].trim()), confirm: true };
  }
  const workspace = workspaceRequest(text, named, (time) =>
    specifiedTime(time, job),
  );
  if (workspace) return workspace;
  const project = projectCreationInput(job);
  if (project !== null) return createProjectRequest(project, named);
  if (job.focus) {
    const op = {
      完成: "complete",
      标记完成: "complete",
      取消完成: "reopen",
      移回未完成: "reopen",
      删除: "remove",
      收纳: "collect",
      复制: "duplicate",
      置顶: "first",
      置底: "last",
      展开: "expand",
      收起: "collapse",
      移为独立待办: "detach",
      清除时间: "clearDeadline",
      清空备注: "clearRemark",
      复盘: "review",
      评估: "assessment",
      加入常用清单: "saveQuick",
    }[text];
    if (typeof op === "string") return command(op, job.focus);
    if (
      /^(添加|新增|加上|新建|加)(?:子任务|子待办|备注)|^(修改备注为|追加备注|备注改为|重命名为|改名为|移到|移入|放到|延期|顺延|提前|截止时间|时间改为|时间改到)/.test(
        text,
      )
    )
      return directRequest({
        ...job,
        entries: [{ ...job.entries[0], text: "这条" + text }],
      });
  }
  if (simpleCommands.has(text)) return command(simpleCommands.get(text));
  if (/^全选(?:未完成|已完成)?(?:待办)?$/.test(text))
    return command("select", text.includes("已完成") ? "done" : "pending");
  if (
    /^(?:列出|查看|显示)(?:全部|所有)?(?:已完成|未完成)(?:的)?(?:待办|事项|任务)?$/.test(
      text,
    )
  )
    return command("find", text.includes("已完成") ? "done" : "pending");
  let m = text.match(/^(?:添加|新建|新增)(?:待办|任务)[：:]\s*(.+)$/u);
  if (
    m &&
    !containsDate.test(m[1]) &&
    !/[、，,；;]|子待办|子任务|备注/.test(m[1])
  )
    return { tasks: [{ title: unquote(m[1]), detail: "" }], commands: [] };
  m = text.match(
    /^(?:添加|新建|新增)(?:待办|任务)?[：:]?(.+?)[，,；;\n](?:下设|再加|包含|添加)?子(?:任务|待办)[：:]([\s\S]+)$/u,
  );
  if (m && !containsDate.test(text)) {
    const children = m[2]
      .split(/[、，,；;\n]/)
      .map(unquote)
      .filter(Boolean);
    if (children.length)
      return {
        tasks: [
          { title: unquote(m[1]), detail: "" },
          ...children.map((title) => ({ title, detail: "", parent: "n1" })),
        ],
        commands: [],
      };
  }
  m = text.match(
    /^(?:给|为|在)?(.+?)(?:下方|下面|下)?(?:添加|新建|新增|加上|增加|加)(?:以下)?(?:\d+|[一二三四五六七八九十几])?个?子(?:任务|待办)[：:,，\s]+([\s\S]+)$/u,
  );
  if (
    m &&
    !["selected", "pending", "done"].includes(named(m[1])) &&
    !containsDate.test(m[2]) &&
    !/备注|然后|再把|并且/.test(m[2])
  ) {
    const titles = m[2]
      .split(/[、，,；;\n]/)
      .map(unquote)
      .filter(Boolean);
    if (
      titles.length &&
      titles.length <= 50 &&
      titles.every((t) => t.length <= 500)
    )
      return {
        tasks: titles.map((title) => ({
          title,
          detail: "",
          parent: named(m[1]) || "name:" + unquote(m[1]),
        })),
        commands: [],
      };
  }
  m = text.match(
    /^(?:给|为)?(.+?)(?:的)?(?:截止时间|截止日期|时间|截止|DDL)(?:调整到|改到|改成|改为|设为|设在|定在|到|是|为|[：:])?(.+)$/iu,
  );
  if (m && named(m[1])) {
    const parts = m[2].split(/至|到|~|～/).map((p) => specifiedTime(p, job));
    if (parts.length <= 2 && parts.every(Boolean))
      return command("deadline", named(m[1]), parts.join("~"));
  }
  for (const [re, op] of verbs) {
    const match = text.match(re);
    if (match && named(match[2])) return command(op, named(match[2]));
  }
  m = text.match(
    /^(.+?)(?:的)?(备注|截止时间|时间|截止日期|DDL)(?:清空|去掉|取消|删除|清除)$/iu,
  );
  if (m && named(m[1]))
    return command(
      m[2] === "备注" ? "clearRemark" : "clearDeadline",
      named(m[1]),
    );
  m = text.match(
    /^(.+?)(?:移动到|移到|移入|移回|放进|放到|放入|挪到|转到|转移到)\s*(?:(?:项目|灵感板)[：:\s]*([「“『"][^」”』"]+[」”』"]|[^，,、；;\n]+?)|([「“『"][^」”』"]+[」”』"])(?:项目|灵感板)|(未分组))(?:里|里面|中)?$/u,
  );
  if (m && named(m[1]))
    return command("moveProject", named(m[1]), unquote(m[2] ?? m[3] ?? m[4]));
  m = text.match(
    /^(.+?)(?:改成|改为|设为|标记为|标为|设置为)(已完成|未完成|完成)$/u,
  );
  if (m && named(m[1]))
    return command(m[2] === "未完成" ? "reopen" : "complete", named(m[1]));
  m = text.match(/^(.+?)(删除|移入回收站|复制到常用清单|重新打开|移回待办)$/u);
  if (m && named(m[1]))
    return command(
      /删除|回收站/.test(m[2])
        ? "remove"
        : m[2] === "复制到常用清单"
          ? "saveQuick"
          : "reopen",
      named(m[1]),
    );
  m = text.match(
    /^(.+?)(?:标记为完成|标为完成|标记完成|勾选完成|设为已完成|已完成|移回未完成|标记为未完成|取消完成|设为独立待办|移为独立待办|移为独立任务|移到最前面|移到最后面|置顶|置底|收纳|加入常用清单)$/u,
  );
  if (m && named(m[1])) {
    const verb = text.slice(m[1].length);
    const op = /未完成|取消/.test(verb)
      ? "reopen"
      : /独立/.test(verb)
        ? "detach"
        : /最前|置顶/.test(verb)
          ? "first"
          : /最后|置底/.test(verb)
            ? "last"
            : /收纳/.test(verb)
              ? "collect"
              : /常用/.test(verb)
                ? "saveQuick"
                : "complete";
    return command(op, named(m[1]));
  }
  m = text.match(
    /^(.+?)(?:移动到|移到|放到|挪到|拖到|放在|移入)(.+?)(的子待办|的子任务|下面|下方|下|前面|后面|之前|之后|前|后)$/u,
  );
  if (m && named(m[1]) && named(m[2]))
    return command(
      /前/.test(m[3]) ? "before" : /后/.test(m[3]) ? "after" : "nest",
      named(m[1]),
      named(m[2]),
    );
  m = text.match(
    /^(.+?)(?:的)?(修改备注为|备注改为|备注改成|备注设为|备注为|加备注|添加备注|追加备注|重命名为|改名为|标题改为|标题改成|改成|改为)[：:\s]*([\s\S]+)$/u,
  );
  if (
    m &&
    named(m[1]) &&
    !/日期|截止|时间|延到|周[一二三四五六日天]|明天|后天|今天|改[成为](?:未完成|完成|已完成)/.test(
      m[2] + m[3],
    )
  ) {
    const op =
      m[2] === "追加备注"
        ? "appendRemark"
        : m[2].includes("备注")
          ? "remark"
          : "rename";
    return command(op, named(m[1]), unquote(m[3]));
  }
  m = text.match(
    /^(.+?)(的(?:所有|全部)?(?:未完成的?)?子(?:待办|任务))?(?:都|全部|统一)?(延期|推迟|延后|顺延|提前)(\d+|[一二两三四五六七八九十])天$/u,
  );
  if (m && named(m[1])) {
    const days =
      Number(m[4]) ||
      "零一二三四五六七八九十".indexOf(m[4].replace("两", "二"));
    const target = m[2]
      ? (m[2].includes("未完成") ? "openChildren:" : "children:") + named(m[1])
      : named(m[1]);
    return command(
      "shiftDays",
      target,
      String(days * (m[3] === "提前" ? -1 : 1)),
    );
  }
  m = text.match(
    /^(?:从回收站恢复|从收纳框取出|使用常用待办|删除常用待办|新增常用待办)[：:\s]*(.+)$/u,
  );
  if (m) {
    const op = text.startsWith("从回收")
      ? "restore"
      : text.startsWith("从收纳")
        ? "takeOut"
        : text.startsWith("使用")
          ? "useQuick"
          : text.startsWith("新增")
            ? "saveQuick"
            : "removeQuick";
    return op === "saveQuick"
      ? command(op, "", unquote(m[1]))
      : command(op, unquote(m[1]));
  }
  const lookup = singleTaskLookup(text);
  if (lookup) {
    const eligible = job.snapshot.filter(
      (row) => lookup.op === "find" || row.done === (lookup.op === "reopen"),
    );
    const query = lookupText(lookup.query);
    if (
      lookup.quoted ||
      !eligible.length ||
      (query.length >= 2 &&
        eligible.some((t) => lookupText(t.title).includes(query)))
    )
      return {
        ...command(lookup.op, "name:" + lookup.query),
        confirm: lookup.op !== "find",
      };
  }
  return null;
}
