import { blockText, objectText } from "../canvas/model.js";
import { loadQuickTasks, saveQuickTasks } from "../canvas/quickTasks.js";

// Browser permissions and private account templates are handled only after
// the user clicks a local control. No clipboard or template list goes to BYOK.
export async function runTodoUI(
  ui,
  { account, pageId, request, live, latest },
) {
  const { op, items, value } = ui;
  if (op === "result") return ui.text;
  if (ui.action) {
    const inbox = live.current.inbox;
    if (!latest() || !inbox || !(await inbox.request(ui.action, ui.params)))
      throw Error(
        live.current.inbox?.error ||
          "未能更新提醒，请检查同步状态和待办归属后重试。",
      );
    return ui.text;
  }
  if (
    op === "switchProject" ||
    op === "createCanvas" ||
    op === "invite" ||
    op === "exportBackup"
  ) {
    const ctx = live.current;
    if (
      !latest() ||
      ctx.taskAPI?.current?.canApplyAssistant?.() === false ||
      ctx.page?.id !== pageId
    )
      throw Error("请先回到原项目并结束编辑。");
    if (op === "switchProject") {
      if (!ctx.workspaceActions?.switchProject?.(ui.id))
        throw Error("项目已发生变化，请重新选择。");
      return "已切换到「" + ui.title + "」。";
    }
    const run = ctx.workspaceActions?.[op];
    if (!run || !(await run(value)))
      throw Error("当前无法完成该操作，请检查权限或连接。");
    return op === "invite"
      ? "已打开邀请窗口，请自行分享链接。"
      : op === "exportBackup"
        ? "已开始下载当前画布备份。"
        : "已创建协作画布「" + value + "」。";
  }
  function here() {
    const api = live.current.taskAPI?.current;
    if (
      !latest() ||
      !api?.runTaskUI ||
      !api.canApplyAssistant?.() ||
      live.current.page?.id !== pageId
    )
      throw Error("请回到原项目的排列清单，结束编辑后重试。");
    return api;
  }
  const call = (method, path = "", body) =>
    request("/api/profile/quick-tasks" + path, {
      accountId: account,
      method,
      ...(body && { body }),
      isCurrentSession: latest,
    });
  if (op === "find") {
    const text = items
      .map((t) => (t.block.done ? "✓ " : "○ ") + blockText(t.block))
      .join("\n");
    if (items.length === 1) live.current.onLocate?.(items[0].note.id);
    return text;
  }
  if (op === "undo" || op === "redo") {
    here();
    if (!live.current.workspace[op]?.())
      throw Error(
        "当前没有可以" + (op === "undo" ? "撤销" : "重做") + "的操作。",
      );
    return op === "undo" ? "已撤销上一步。" : "已重做上一步。";
  }
  if (op === "copyText") {
    const text = items
      .map((t) => (t.article ? objectText(t.note) : blockText(t.block)))
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      throw Error("浏览器未允许复制，请在清单里选择待办后按 Ctrl / ⌘ + C。");
    }
    return "已复制 " + items.length + " 项待办文字。";
  }
  if (op === "paste") {
    let content;
    try {
      content = await navigator.clipboard.readText();
    } catch {
      throw Error("当前浏览器未允许读取剪贴板，请点击清单后按 Ctrl / ⌘ + V。");
    }
    if (!content.trim()) throw Error("剪贴板中没有文字。");
    const before = live.current.workspace.current.current;
    here().runTaskUI({ ...ui, value: content }, pageId);
    if (before === live.current.workspace.current.current)
      throw Error("未能粘贴待办。");
    return "剪贴板中的文字已加入清单。";
  }
  if (op === "saveQuick" || op === "useQuick" || op === "removeQuick") {
    here();
    // Before the first library sync this key is the only copy of local
    // templates. Never populate or replace it with the result of a server write.
    let imported = false;
    try {
      imported =
        localStorage.getItem("qingdan.quick-tasks-imported:" + account) === "1";
    } catch {}
    const text = items.length ? blockText(items[0].block) : value;
    if (!text || text.length > 2000)
      throw Error("请指定 1 至 2000 字的常用待办。");
    if (op === "saveQuick") {
      const result = await call("POST", "", { text });
      if (latest() && imported) saveQuickTasks(account, result.items);
      return "已收录到你的常用清单。";
    }
    const { items: saved } = await call("GET");
    const local =
      !imported && loadQuickTasks(account).find((it) => it.text === text);
    if (local && op === "removeQuick")
      throw Error("这个模板尚未同步，请先打开常用清单完成同步。");
    const item = saved.find((it) => it.text === text) || local;
    if (!item) throw Error("未找到完全同名的常用待办，请先打开常用清单核对。");
    const api = here();
    if (op === "removeQuick") {
      const result = await call("DELETE", "/" + encodeURIComponent(item.id));
      if (latest() && imported) saveQuickTasks(account, result.items);
      return "已移除常用模板，已有待办保持原样。";
    }
    const before = live.current.workspace.current.current;
    api.runTaskUI({ ...ui, value: text }, pageId);
    if (before === live.current.workspace.current.current)
      throw Error("未能添加常用待办。");
    return "已将常用待办添加到清单。";
  }
  here().runTaskUI(ui, pageId);
  live.current.onClose?.();
  return {
    review: "已打开复盘，请本人填写。",
    assessment: "已打开本机任务评估。",
    attach: "已打开图片选择器，请选择文件。",
    editTime: "已打开时间设置。",
    edit: "已打开待办编辑。",
    quick: "已打开常用清单。",
    calendar: "已切换到月历。",
    list: "已切换到清单。",
    expand: "已展开子待办。",
    collapse: "已收起子待办。",
    select: "已选中 " + items.length + " 项。",
    deselect: "已取消选择。",
  }[op];
}
