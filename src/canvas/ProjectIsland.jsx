import React from "react";
import {
  CalendarClock,
  Check,
  CheckCheck,
  ChevronsDown,
  LockKeyhole,
  ListTodo,
} from "lucide-react";
import { firstDeadlineTask } from "./arranged-model.js";
import { blockText } from "./model.js";
import { deadlineInfo } from "../../shared/deadline.js";
import { formatTaskSchedule } from "./dateFormat.js";
import "./project-island.css";

export default function ProjectIsland({
  page,
  id,
  clock,
  blocked,
  onComplete,
  onExpand,
}) {
  const task = firstDeadlineTask(page.tasks);
  const remaining = page.tasks.filter(
    (t) => !t.block.done && blockText(t.block).trim(),
  ).length;
  const info = deadlineInfo(task?.block, clock);
  const title = task
    ? blockText(task.block).trim()
    : page.tasks.length
      ? "全部待办已完成"
      : "这个项目还没有待办";
  const schedule =
    info.status !== "none"
      ? formatTaskSchedule(task.block.dueAt, task.block.dueStartAt, clock)
      : "";
  return (
    <section
      className="project-island"
      data-deadline={info.status}
      role="tabpanel"
      id={id}
      aria-label={page.title + " · 已收起"}
    >
      {task ? (
        <button
          type="button"
          className="project-island-check"
          role="checkbox"
          aria-checked="false"
          disabled={blocked || task.locked}
          title={task.locked ? "已锁定" : "完成这项待办"}
          aria-label={"完成：" + title}
          onClick={() => onComplete(task)}
        >
          {task.locked ? <LockKeyhole size={14} /> : <Check size={14} />}
        </button>
      ) : (
        <CheckCheck
          size={22}
          className="project-island-finished"
          aria-hidden="true"
        />
      )}
      <button
        type="button"
        className="project-island-body"
        onClick={onExpand}
        aria-label={"展开清单查看：" + title}
        title={title}
      >
        <span
          className="project-island-content"
          aria-live="polite"
          aria-atomic="true"
        >
          <strong>{title}</strong>
          <span className="project-island-info">
            {schedule ? (
              <>
                <CalendarClock size={13} />
                <time dateTime={task.block.dueAt}>{schedule}</time>
                <span title={info.relative}>{info.shortRelative}</span>
              </>
            ) : (
              <>
                <ListTodo size={13} />
                {task ? "未设置截止时间" : "展开项目清单"}
              </>
            )}
          </span>
        </span>
        {!!remaining && (
          <span className="project-island-count" title="未完成待办数量">
            {remaining}
          </span>
        )}
        <ChevronsDown size={16} aria-hidden="true" />
      </button>
    </section>
  );
}
