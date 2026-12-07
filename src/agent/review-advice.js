import { blockText } from "../canvas/model.js";
import { deadlineInfo } from "../../shared/deadline.js";
export function reviewAdvice(item, data, now) {
  const { task, page, title, reason } = item;
  const deadline = deadlineInfo(task.block, now);
  const child = page.tasks.filter((t) => t.block.parentTaskId === task.key);
  const next = child.find((t) => !t.block.done);
  const subject = title.length > 34 ? title.slice(0, 33) + "…" : title;
  const short =
    subject.replace(
      /^(请|记得|需要|要|帮我|准备|完成|处理|整理|收集|分析|汇总|撰写|写好|制作|修改|做一下|开发|设计|安排|制定|确认|跟进)\s*/u,
      "",
    ) || subject;
  const elapsed = Math.max(3, Math.floor((now - item.activity) / 86400000));
  const tag = {
    soon: "临近截止",
    late: "已超时",
    idle: elapsed + " 天未更新",
    morning: "开工建议",
    evening: "收工前回顾",
    follow: "约好的进度跟进",
  }[reason];
  const detail = deadline.status !== "none" ? deadline.shortRelative : "";
  let lead = "",
    steps;
  if (/反馈|调研|问卷|数据|调查/.test(title)) {
    lead = "先把已有材料分组，合并重复项，再挑出最影响结果的三个问题。";
    steps = [
      "收集并核对" + short,
      "分类并合并重复记录",
      "选出三个重点，写下处理建议",
    ];
  } else if (/上线|发布|部署|发版|构建|打包/.test(title)) {
    lead = "先确认本次改动范围和回退方案，再做一次关键流程验证。";
    steps = [
      "确认版本范围与回退方案",
      "完成构建并验证关键流程",
      "发布后检查实际使用效果",
    ];
  } else if (
    /发给|发送|回复|邮件|通知|对接|沟通|联系|提交|交付|客户|确认稿/.test(title)
  ) {
    lead = "先核对接收人、附件和链接。发出时写清需要对方确认的内容和回复时间。";
    steps = [
      "核对接收人及材料",
      "写清需要确认的事项与时间",
      "发送并确认对方已收到",
    ];
  } else if (/开会|会议|评审|面试|沟通会/.test(title)) {
    lead = "先写下这次沟通要确定的一个结果，把需要对方准备的材料提前发出。";
    steps = [
      "明确本次要决定的问题",
      "确认参与人、时间和材料",
      "记录结论与下一步负责人",
    ];
  } else if (/代码|开发|修复|排查|调试|接口|测试|实现|功能/.test(title)) {
    lead = "先写一个能验证结果的最小用例，跑通主要流程后再补边界情况。";
    steps = [
      "明确“" + short + "”的验收条件",
      "完成最小可验证的改动",
      "验证主流程和异常情况",
    ];
  } else if (/文案|方案|演示|周报|写|文档|报告|设计|PPT/i.test(title)) {
    lead = "先写下读者最需要知道的结论，做一版能给别人看的草稿，再补细节。";
    steps = [
      "列出" + short + "的关键要点",
      "完成第一版草稿",
      "复核内容并整理交付版本",
    ];
  } else {
    lead = "先明确做到什么程度就算完成，挑一个十分钟内可以验证的小步骤。";
    steps = [
      "明确“" + short + "”的完成标准",
      "完成第一个可验证的步骤",
      "对照标准核对结果",
    ];
  }
  if (child.length)
    lead = next
      ? "已完成 " +
        (child.length - child.filter((t) => !t.block.done).length) +
        "/" +
        child.length +
        " 个子待办。接下来可以先做「" +
        blockText(next.block).slice(0, 50) +
        "」。"
      : "子待办都已完成。核对一下结果，就可以收尾了。";
  const intro =
    reason === "follow"
      ? "约好的 " + item.minutes + " 分钟到了，进展怎么样？"
      : reason === "evening"
        ? "今天已完成 " +
          data.completed +
          " 项，还有 " +
          data.count +
          " 项未完成。"
        : reason === "morning"
          ? "今天有 " + data.count + " 项待办，建议从这一项开始。"
          : reason === "late"
            ? "已过截止时间，先确认实际进度。"
            : "";
  const communication =
    /发给|发送|回复|邮件|通知|对接|联系|提交|交付|客户|确认稿/.test(title);
  const draft =
    "您好，关于「" +
    subject +
    "」，" +
    (deadline.status === "late"
      ? "抱歉进度比预计晚。目前已完成【实际进展】，还需要【剩余步骤】，预计【时间】前同步结果。"
      : "相关材料见【附件或链接】。请帮忙确认【需要确认的内容】，方便的话请在【回复时间】前告诉我是否需要调整。") +
    "谢谢。";
  return {
    tag,
    detail,
    copy: intro + lead,
    steps,
    draft,
    communication,
    children: child.length,
  };
}
