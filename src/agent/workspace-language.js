// Recognize exact commands without a model. Leave other compound sentences to
// the model, which can propose only the same typed operations as these rules.
const clean = (s) =>
  s
    .trim()
    .replace(/^[「“『"]([^」”』"]+)[」”』"]$/u, "$1")
    .trim();
const names = (s) =>
  s
    .split(/[、,，]/)
    .map(clean)
    .join("、");
const action = (op, target = "", value = "") => ({
  tasks: [],
  commands: [{ op, target, value }],
});
const reply = (text) => ({ tasks: [], commands: [], text });
const current = (s) =>
  /^(?:当前|这个|本)(?:项目|灵感板)?$/.test(s) ? "current" : clean(s);
const single = (s) =>
  s && !/[，,、；;\n]|然后|并且|再把|顺便|不要|能否|吗$/.test(s);
const commands = new Map([
  ["查看项目列表", "listProjects"],
  ["列出所有项目", "listProjects"],
  ["查看所有项目", "listProjects"],
  ["查看所有灵感板", "listProjects"],
  ["有哪些灵感板", "listProjects"],
  ["列出所有灵感板", "listProjects"],
  ["清空收纳框", "clearCollection"],
  ["清空收纳箱", "clearCollection"],
  ["立即检查", "checkNow"],
  ["立即检查待办", "checkNow"],
  ["全部已读", "readAll"],
  ["所有提醒标为已读", "readAll"],
  ["全部提醒标为已读", "readAll"],
  ["提醒全部已读", "readAll"],
  ["邀请协作", "invite"],
  ["邀请成员", "invite"],
  ["生成邀请链接", "invite"],
  ["生成协作邀请链接", "invite"],
  ["导出备份", "exportBackup"],
  ["导出画布备份", "exportBackup"],
  ["备份当前画布", "exportBackup"],
]);
const number = (s) => {
  if (/^\d+$/.test(s)) return Number(s);
  const digit = (v) => "零一二三四五六七八九".indexOf(v.replace("两", "二"));
  if (/^[一二两三四五六七八九]?十[一二三四五六七八九]?$/.test(s)) {
    const [a, b] = s.split("十");
    return (a ? digit(a) : 1) * 10 + (b ? digit(b) : 0);
  }
  return s.length === 1 ? digit(s) : NaN;
};
function minutes(raw) {
  const text = raw.normalize("NFKC").replace(/\s+/g, "").replace(/个/g, "");
  if (text === "半小时") return 30;
  const m = text.match(
    /^([\d零一二两三四五六七八九十]+)(小时|分钟|分|天)(半)?$/,
  );
  if (!m || (m[3] && m[2] !== "小时")) return null;
  return (
    number(m[1]) * (m[2] === "天" ? 1440 : m[2] === "小时" ? 60 : 1) +
    (m[3] ? 30 : 0)
  );
}
function reminders(text, named, atTime) {
  let m = text.match(
    /^(?:(?:检查频率|检查间隔)(?:调整为|改成|改为|设为|设置为)?每?(.+?)(?:检查一次)?|每(?:隔)?(.+?)检查(?:一次)?(?:待办|清单)?(?:一次)?)$/u,
  );
  if (m) {
    const n = minutes(m[1] || m[2]);
    if (n !== null) return action("checkInterval", "", String(n));
  }
  const target = (s) =>
    named((s || "这个任务").replace(/^(?:对|给|为)/, "").replace(/的$/, ""));
  const choose = () =>
    reply("请先选中一条待办，或在消息里写出完整的待办名称。");
  m = text.match(
    /^(?:取消(?:对)?(.*?)的?跟进|(?:取消|停止)跟进(.*)|(.+?)取消跟进)$/u,
  );
  if (m) {
    const ref = target(m[1] || m[2] || m[3]);
    return ref ? action("cancelFollow", ref) : choose();
  }
  m = text.match(/^(.+?)(?:的)?提醒(?:标记为|标为|设为)(已读|未读)$/u);
  if (m) {
    const ref = target(m[1]);
    return ref
      ? action(m[2] === "已读" ? "readReminder" : "unreadReminder", ref)
      : choose();
  }
  m = text.match(
    /^(.*?)(半个?小时|[\d零一二两三四五六七八九十]+个?(?:小时半?|分钟|分|天))后(?:再)?(?:问我|询问|问一下|跟进|提醒我)(?:一次|一下|看看)?(.*)$/u,
  );
  let value;
  if (m) value = String(minutes(m[2]));
  else {
    m = text.match(
      /^(.*?)(明天|今天|后天|今晚|明早|明晚|(?:这|本|下)?周[一二三四五六日天]|\d{4}-\d\d-\d\d)(.+?)(?:再)?(?:问我|询问|跟进|提醒我)(?:一次|一下)?(.*)$/u,
    );
    if (!m) return null;
    value = atTime(m[2] + m[3]);
    if (!value?.includes("T")) return null;
    m = [m[0], m[1], m[2], m[4]];
  }
  const tail = m[3]
    .replace(/(?:的)?(?:进度|完成情况|完成得怎么样了?|做得怎么样了?)$/u, "")
    .trim();
  const head = m[1].replace(/^(?:给我|为我)/u, "").replace(/[，,在\s]+$/u, "");
  if ((tail && head) || (!head && !tail && !/进度|跟进|完成情况/.test(text)))
    return null;
  const ref = target(head || tail);
  if (!ref && tail) return null;
  return ref ? action("follow", ref, value) : choose();
}

function batchRequest(text, atTime) {
  const m = text.match(
    /^(?:在)?(所有项目|全部项目|跨项目|所有灵感板|全部灵感板|(?:项目|灵感板)?[「“『"][^，,；;\n]+?[」”』"](?:和|、)[「“『"][^，,；;\n]+?[」”』"](?:项目|灵感板)?)(?:里|中)?的?(?:全部|所有)?(未完成|已完成)?的?(?:(?:标题)?(?:包含|含有)[「“『"](.+?)[」”』"]的?)?(?:待办|任务|事项)(?:都|全部|统一|批量)?(.+)$/u,
  );
  if (!m) return null;
  const scope = /^(?:所有|全部|跨)/.test(m[1])
    ? "*"
    : names(
        m[1]
          .replace(/^(项目|灵感板)|(项目|灵感板)$/g, "")
          .replace(/([」”』"])和(?=[「“『"])/g, "$1、"),
      );
  let op,
    value = "";
  const change = m[4];
  const shift = change.match(
    /^(延期|推迟|顺延|提前)([\d一二两三四五六七八九十]+)天$/u,
  );
  const date = change.match(
    /^(?:的)?(?:截止时间|时间|截止日期)(?:改为|改到|设为|设置为)(.+)$/u,
  );
  const remark = change.match(/^(追加备注|添加备注|备注改为)[：:]?(.+)$/u);
  if (shift) {
    op = "shiftDays";
    value = String((shift[1] === "提前" ? -1 : 1) * number(shift[2]));
  } else if (date && atTime(date[1])) {
    op = "deadline";
    value = atTime(date[1]);
  } else if (remark) {
    op = remark[1] === "追加备注" ? "appendRemark" : "remark";
    value = remark[2];
  } else if (/^(?:标记为|标为|设为)?已?完成$/.test(change)) op = "complete";
  else if (/^(?:取消完成|移回未完成|重开)$/.test(change)) op = "reopen";
  else if (/^清除截止时间$/.test(change)) op = "clearDeadline";
  else if (/^清空备注$/.test(change)) op = "clearRemark";
  else return null;
  const filter = m[2]
    ? m[2] === "已完成"
      ? "done"
      : "pending"
    : op === "reopen"
      ? "done"
      : "pending";
  return action(
    "batchUpdate",
    scope,
    JSON.stringify({ op, value, filter, keyword: m[3] || "" }),
  );
}

export function workspaceRequest(text, named, atTime) {
  if (commands.has(text)) return action(commands.get(text));
  const review = reminders(text, named, atTime);
  if (review) return review;
  const batch = batchRequest(text, atTime);
  if (batch) return batch;
  let m = text.match(
    /^(?:创建|新建|建)(?:一个|个)?(?:新的?)?(?:协作)?画布(?:[，,]?(?:叫做?|名称为|名为|取名为?))?[：:\s]*(.*)$/u,
  );
  if (m && !m[1])
    return reply("请给出画布名称，例如「新建协作画布『产品讨论』」。");
  if (m && single(m[1])) return action("createCanvas", "", clean(m[1]));
  m = text.match(
    /^(?:全局搜索|全局查找|搜索画布|搜索所有项目|跨项目搜索|在(?:所有|全部)项目(?:中|里)?(?:搜索|查找)|搜索整个画布)[：:\s]*(.+)$/u,
  );
  if (m) return action("searchAll", "", clean(m[1]));
  m =
    text.match(
      /^(?:重命名(?:为)?|修改)?(?:项目|灵感板)(.+?)(?:重命名为|改名为|改成|改为|为)(.+)$/u,
    ) ||
    text.match(
      /^((?:当前|这个)(?:灵感板|项目)|[「“『"].+?[」”』"])(?:重命名为|改名为)(.+)$/u,
    );
  if (
    m &&
    single(m[1]) &&
    single(m[2]) &&
    (!named(m[1]) || /项目|灵感板/.test(text))
  )
    return action("renameProject", current(m[1]), clean(m[2]));
  m =
    text.match(
      /^(切换到|切到|进入|打开|删除|收纳|恢复|取出|解散)(?:整个|整块)?(?:项目|灵感板)(.+?)(?:并保留内容)?$/u,
    ) ||
    text.match(
      /^(切换到|切到|进入|打开|删除|收纳|恢复|取出|解散)((?:当前|这个)(?:项目|灵感板)|[「“『"].+?[」”』"])(?:项目|灵感板)(?:并保留内容)?$/u,
    ) ||
    text.match(
      /^(删除|收纳|解散)((?:当前|这个)(?:项目|灵感板))(?:并保留内容)?$/u,
    ) ||
    text.match(/^(切换到|切到|进入)(未分组|[「“『"].+[」”』"])$/u);
  if (m && single(m[2])) {
    const op =
      {
        删除: "deleteProject",
        收纳: "collectProject",
        恢复: "restoreProject",
        取出: "restoreProject",
        解散: "dissolveProject",
      }[m[1]] || "switchProject";
    return action(op, current(m[2]));
  }
  m = text.match(
    /^从(回收站|收纳框|收纳箱)(?:批量)?(?:恢复|取出)(?:整个|整块)?(?:灵感板|项目)(.+)$/u,
  );
  if (m && single(m[2]))
    return action(
      "restoreProject",
      clean(m[2]),
      m[1] === "回收站" ? "trash" : "collection",
    );
  m = text.match(
    /^(?:从)?(回收站|收纳框|收纳箱)(?:中|里)?(?:批量恢复|批量取出|恢复|取出)[：:\s]*(.+)$/u,
  );
  if (
    m &&
    (/批量|[、，,]/.test(text) || /^(全部|所有)(?:内容|记录|待办)?$/.test(m[2]))
  ) {
    const all = /^(全部|所有)(?:内容|记录)?$/.test(m[2]);
    if (!all && /^(?:全部|所有)待办$/.test(m[2])) return null;
    return action(
      "restoreBatch",
      all ? "*" : names(m[2]),
      m[1] === "回收站" ? "trash" : "collection",
    );
  }
  m =
    text.match(
      /^(?:只|仅|单独)(?:把|将|移动)?(.+?)(?:单独|这一项|这一条)?(?:移到|移入|移动到|放进|放到)(?:项目|灵感板)?(.+?)$/u,
    ) ||
    text.match(
      /^(.+?)(?:单独|只|这一项单独)(?:移到|移入|移动到|放进|放到)(?:项目|灵感板)?(.+?)$/u,
    );
  if (m && named(m[1]) && single(m[2]))
    return action(
      "moveSingle",
      named(m[1]),
      clean(m[2].replace(/([」”』"])(?:灵感板|项目)$/u, "$1")),
    );
  m = text.match(
    /^(.+?)(?:的便签|的颜色|便签颜色|颜色)?(?:换成|改成|设为|改为|设置为|换为)(白纸|鼠尾草|暖沙|浅玫瑰|雾蓝|浅紫|白色|绿色|黄色|粉色|蓝色|紫色)$/u,
  );
  if (m && named(m[1])) return action("noteColor", named(m[1]), m[2]);
  m = text.match(
    /^(?:在|给|为)?(.+?)(?:里|中|末尾)?(?:插入引用|添加引用|引用)(.+)$/u,
  );
  if (m && named(m[1]) && named(m[2]))
    return action("insertReference", named(m[1]), named(m[2]));
  m =
    text.match(/^(?:查看|查找)(.+?)的?反向引用$/u) ||
    text.match(/^查看反向引用[：:](.+)$/u);
  if (m && named(m[1])) return action("backlinks", named(m[1]));
  m = text.match(
    /^(.+?)(?:整张|整篇)?(?:转回|转成|转为|转换为|转换成|改成)(?:一张|一篇)?(文字便签|普通便签|清单便签|待办清单|清单)$/u,
  );
  if (m && named(m[1]))
    return action(
      m[2].includes("清单") ? "toChecklist" : "toText",
      named(m[1]),
    );
  m = text.match(
    /^(.*?)(?:整理成|整理为|转成|转为|转换为|转换成|导出为|输出为|列成|写成|生成)(.*(?:文字|文本|编号列表|数字列表|编号清单).*)$/u,
  );
  if (m && !/便签/.test(m[2])) {
    const token =
      /^(?:当前项目的?)?(?:全部|所有)(?:的)?(?:待办|任务|事项)$/.test(m[1])
        ? "all"
        : /^(?:当前项目的?)?(?:未完成的?)?(?:待办|任务|事项|清单)$/.test(m[1])
          ? "pending"
          : /^已完成的?(?:待办|任务|事项)$/.test(m[1])
            ? "done"
            : named(m[1]);
    if (token)
      return action(
        "formatTasks",
        token,
        /编号|序号|数字|1[.、，,]|一二三/.test(m[2]) ? "numbered" : "plain",
      );
  }
  return null;
}
