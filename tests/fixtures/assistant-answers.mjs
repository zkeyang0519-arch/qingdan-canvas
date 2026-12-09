// Reference replies for replaying the response validator and state transition.
// These are authored test vectors, not predictions or a model accuracy score.
const op = (op, target = "", value = "") => ({ op, target, value });
const task = (title, dueSource = null, dueLocal = null, detail = "") => ({
  title,
  detail,
  dueSource,
  dueLocal,
  startLocal: null,
  parent: null,
});
const reply = (commands = [], tasks = [], text = "已整理") => ({
  text,
  tasks,
  commands,
});
export const referenceReplies = {
  M01: reply([], [], "心情随记。"),
  M02: reply([], [], "保持清单原样。"),
  M03: reply([], [], "删除灵感板后，可以从本机回收站整板恢复。"),
  M04: reply([], [], "只记录了这段话。"),
  M05: reply([], [task("取展柜钥匙", "明天下午两点半", "2026-12-09T14:30")]),
  M06: reply([], [task("交给小林20张入场券", "这周", "2026-12-11")]),
  M07: reply(
    [],
    [
      task("量展墙", "明早九点", "2026-12-09T09:00"),
      task("归还投影仪", "后天下午五点", "2026-12-10T17:00"),
    ],
  ),
  M08: reply([], [task("取立牌", "周五", "2026-12-11T10:00")]),
  M09: reply([op("complete", "t2")]),
  M10: reply([op("reopen", "t3")]),
  M11: reply([op("shiftDays", "t5", "3")]),
  M12: reply([op("rename", "t4", "确认无障碍通道")]),
  M13: reply([op("appendRemark", "t2", "原件交前台")]),
  M14: reply([
    op("rename", "t5", "寄出新版图录"),
    op("deadline", "t5", "2026-12-11T15:00"),
  ]),
  M15: reply([op("follow", "t5", "40")]),
  M16: reply([op("checkInterval", "", "45")]),
  M17: reply([op("renameProject", "后勤", "物料与交通")]),
  M18: reply([op("createProject", "", "现场报道")], [task("上传合影")]),
  M19: reply([op("moveProject", "t5", "后勤")]),
  M20: reply([op("searchAll", "", "横幅")]),
  M21: reply([op("formatTasks", "selected", "numbered")]),
  M22: reply([], [], "请确认要完成的是哪一条周报？"),
  M23: reply([op("complete", "t7")]),
  M24: reply([op("reopen", "t3")]),
};
