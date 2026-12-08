import { blockText } from "../canvas/model.js";
import { Temporal } from "temporal-polyfill";
import { resolveCaptureTimes } from "../../shared/agent/capture-time.ts";
import { splitRequest } from "./task-breakdown.js";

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
    stamp: fingerprint([
      t.note.id,
      t.note.noteKind,
      t.article ? t.note.blocks : t.block,
      t.locked,
    ]),
  }));
}

export function modelTargets(job) {
  const text = job.entries.map((e) => e.text).join(" ");
  const splitParent = splitRequest(job)?.target?.ref;
  const includeDone =
    /已完成|完成的|重开|重新打开|恢复|移回|取消完成|打勾的|勾选的/.test(text);
  const date = (at) =>
    at
      ? Temporal.Instant.from(at)
          .toZonedDateTimeISO(job.timeZone)
          .toPlainDateTime()
          .toString({ smallestUnit: "minute" })
      : null;
  const rank = (t) =>
    t.selected || t.ref === splitParent
      ? 3
      : splitParent && t.parent === splitParent
        ? 2
        : t.title && text.includes(t.title)
          ? 1
          : 0;
  const picked = job.snapshot
    .filter((t) => !t.done || includeDone || rank(t))
    .sort((a, b) => rank(b) - rank(a))
    .slice(0, 100);
  const visible = new Set(picked.map((t) => t.ref));
  return job.snapshot
    .filter((t) => visible.has(t.ref))
    .map((t) => ({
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
  if (job.entries.length !== 1 || !job.snapshot) return null;
  const text = job.entries[0].text
    .trim()
    .replace(/^(?:请)?(?:帮我|帮忙|麻烦)?(?:把|将)?/u, "")
    .replace(/[。！!]$/u, "")
    .trim();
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
  const named = (value) => {
    const title = unquote(value);
    if (job.focus && /^(这条|这个|当前|它|该)(待办|任务|事项)?$/.test(title))
      return job.focus;
    if (/^(选中|选中的|所选|所选的)(?:任务|待办|事项)?$/.test(title))
      return "selected";
    if (/^(?:全部|所有)未完成(?:的)?(?:待办|任务|事项)?$/.test(title))
      return "pending";
    if (/^(?:全部|所有)已完成(?:的)?(?:待办|任务|事项)?$/.test(title))
      return "done";
    if (title && job.snapshot.some((t) => t.title === title))
      return "name:" + title;
    const clean = unquote(
      value.replace(/^(?:给|为)?(?:待办|任务)?(?=[「“『"])/u, ""),
    );
    return clean && job.snapshot.some((t) => t.title === clean)
      ? "name:" + clean
      : null;
  };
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
    /^(.+?)(?:移动到|移到|移入|转到|转移到)项目[「“『"](.+)[」”』"]$/u,
  );
  if (m && named(m[1])) return command("moveProject", named(m[1]), m[2]);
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
  return null;
}
