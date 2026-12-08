import { blockText } from "../canvas/model.js";
import { deadlineInfo } from "../../shared/deadline.js";
import {
  describeTask,
  evaluateTask,
  splitDecision,
} from "../assessment/rules.js";
import { stepKey } from "./task-breakdown.js";

function stepsFor(title, estimate) {
  const workflow = estimate.template;
  const steps = [];
  const add = (title, detail) => steps.push({ title, detail });
  if (["joint", "web", "desktop"].includes(workflow)) {
    if (workflow !== "desktop") {
      add(
        "核对本次网站发布的改动",
        "列出的改动与本次发布范围一致，排除无关文件。",
      );
      add(
        "验证正式站的关键流程",
        "生产构建通过，在线上用测试账号走一遍本次改动的流程。",
      );
    }
    if (workflow !== "web") {
      add("构建 Windows 安装包", "核对安装包版本和本次发布的版本。");
      add("验证安装和升级", "在测试环境安装，确认能启动并读取已有数据。");
      add("核对下载页和安装包", "从下载页获取安装包，核对版本号和更新说明。");
    }
  } else if (workflow === "subtask" || workflow === "gesture") {
    add("列出拖动时可能混淆的操作", "分别写明排序、移出和换组的触发条件。");
    add(
      "验证松手前的落点提示",
      "把同一待办拖到行边缘和中心，能看清各自的目标位置。",
    );
    add("检查拖动取消和撤销", "取消拖动后顺序不变，撤销后层级和原来一致。");
  } else if (workflow === "date") {
    add(
      "列出典型时间表达和期望日期",
      "覆盖今天、本周、跨月边界以及没有时间的输入。",
    );
    add("验证截止时间写入", "逐条对照期望日期，核对本地时区和分钟。");
  } else if (workflow === "connection") {
    add("核对助手的服务地址和模型名称", "确认当前项目使用的连接与预期一致。");
    add("验证连接并定位失败环节", "记录状态码和错误类别，省略密钥。");
    add("用一条测试消息复查", "确认助手回复正常并写入正确的项目。");
  } else if (workflow === "shoot") {
    add("收集参与人和场地的可用时段", "汇总共同空档，注明尚未回复的人。");
    add("敲定拍摄时间与场地", "参与人和场地都已确认同一时段。");
  } else if (/反馈|调研|问卷/.test(title)) {
    add("整理反馈原文与来源", "每条意见都能追溯到原始记录。");
    add("合并重复意见并统计频次", "按问题归类，保留重复出现的次数。");
    add(
      "列出优先处理的问题和理由",
      "每个问题有影响范围、对应反馈和下一步建议。",
    );
  } else if (/发布|上线|部署|发版/.test(title)) {
    add("核对发布范围和回退条件", "确认要交付的改动，并列出需要回退的情况。");
    add("验证发布结果", "用实际交付的版本跑通本次改动的核心流程。");
  } else if (/方案|演示|周报|文档|报告|PPT/i.test(title)) {
    add(
      "整理「" + title + "」的核心结论",
      "列出读者要做的决定及每条结论的依据。",
    );
    add("完成「" + title + "」的初稿", "每项结论有对应的材料或例子。");
    add("核对数据和引用后定稿", "数字、引用和交付格式逐项核对完毕。");
  } else if (/开发|修复|设计|实现|搭建|改造/.test(title)) {
    add(
      "为「" + title + "」列出验收场景",
      "写清触发条件、输入和可以观察的预期结果。",
    );
    add(
      "跑通「" + title + "」的关键路径",
      "用一组实际输入验证主流程，记录结果。",
    );
    add("复查边界和失败场景", "用空输入或异常操作复测，确认可以恢复。");
  }
  return steps;
}

export function reviewAdvice(item, data, now, estimate) {
  const { task, page, title, reason } = item;
  const deadline = deadlineInfo(task.block, now);
  const child = page.tasks.filter((t) => t.block.parentTaskId === task.key);
  const next = child.find((t) => !t.block.done);
  const subject = title.length > 34 ? title.slice(0, 33) + "…" : title;
  const elapsed = Math.max(3, Math.floor((now - item.activity) / 86400000));
  const tag = {
    soon: "临近截止",
    late: "已超时",
    idle: elapsed + " 天未更新",
    morning: "开工概览",
    evening: "收工前回顾",
    follow: "约好的进度跟进",
  }[reason];
  const detail = deadline.status !== "none" ? deadline.shortRelative : "";
  const assessment =
    estimate === undefined ? evaluateTask(describeTask(task).text) : estimate;
  const eligible =
    !!assessment &&
    splitDecision(assessment) === "eligible" &&
    !task.block.done &&
    !task.locked &&
    !task.article;
  const communication =
    eligible &&
    /发给|发送|回复|邮件|通知|对接|沟通|联系|提交|交付|客户|确认稿/.test(title);
  let steps = [];
  if (eligible && !communication) {
    const known = new Set(
      [title, ...child.map((t) => blockText(t.block))].map(stepKey),
    );
    const candidates = stepsFor(subject, assessment).filter(
      (step) => !known.has(stepKey(step.title)),
    );
    if (candidates.length >= 2) steps = candidates;
  }
  const progress = child.length
    ? "子待办已完成 " +
      child.filter((t) => t.block.done).length +
      "/" +
      child.length +
      "。"
    : "";
  const summary =
    reason === "follow"
      ? "约好的 " + item.minutes + " 分钟到了，进展怎么样？"
      : reason === "evening"
        ? "今天已完成 " +
          data.completed +
          " 项，还有 " +
          data.count +
          " 项未完成。"
        : reason === "morning"
          ? "当前有 " + data.count + " 项待办。"
          : "";
  let copy = "";
  if (eligible && next)
    copy = "下一步可以先做「" + blockText(next.block).slice(0, 50) + "」。";
  else if (steps.length) copy = "建议先做「" + steps[0].title + "」。";
  else if (communication)
    copy = "发出前核对接收人和附件，写清需要对方确认的内容。";
  const draft =
    communication &&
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
    copy,
    status:
      summary +
      ((reason === "morning" || reason === "evening") && !copy ? "" : progress),
    steps,
    draft,
    communication,
    children: child.length,
  };
}
