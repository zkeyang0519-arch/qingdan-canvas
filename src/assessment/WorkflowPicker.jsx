import React from "react";
import { Select } from "radix-ui";
import {
  CalendarClock,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronUp,
  Files,
  Globe2,
  LayoutTemplate,
  ListTree,
  MonitorDown,
  MousePointer2,
  MousePointerClick,
  PanelsTopLeft,
  PlugZap,
  SlidersHorizontal,
} from "lucide-react";
import { templates } from "./rules.js";

// Columns follow the same order as vertical keyboard navigation. On a narrow
// screen the second column flows below the first without changing focus order.
const columns = [
  [
    [
      "版本发布",
      [
        ["web", Globe2],
        ["desktop", MonitorDown],
        ["joint", PanelsTopLeft],
      ],
    ],
    [
      "日常工作",
      [
        ["rename", Files],
        ["shoot", CalendarDays],
      ],
    ],
  ],
  [
    [
      "产品交互",
      [
        ["gesture", MousePointerClick],
        ["subtask", ListTree],
        ["canvas", MousePointer2],
      ],
    ],
    [
      "工具与功能",
      [
        ["connection", PlugZap],
        ["date", CalendarClock],
      ],
    ],
  ],
];
const names = new Map(templates.map(([id, label]) => [id, label]));
const manual = "manual";

function WorkflowOption({ id, icon: Icon }) {
  const label = id === manual ? "不套用流程" : names.get(id);
  return (
    <Select.Item value={id} textValue={label} className="qd-flow-option">
      <Icon size={16} aria-hidden="true" />
      <Select.ItemText>{label}</Select.ItemText>
      {id === manual && <span className="qd-flow-hint">手动评估</span>}
      <Select.ItemIndicator className="qd-flow-check">
        <Check size={15} strokeWidth={2.3} aria-hidden="true" />
      </Select.ItemIndicator>
    </Select.Item>
  );
}

function moveAcross(event) {
  if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
  const option = event.target.closest('[role="option"]');
  if (!option) return;
  const rect = option.getBoundingClientRect();
  const direction = event.key === "ArrowRight" ? 1 : -1;
  for (const sibling of event.currentTarget.querySelectorAll(
    '[role="option"]',
  )) {
    const other = sibling.getBoundingClientRect();
    if (
      Math.abs(other.top - rect.top) < 2 &&
      (other.left - rect.left) * direction > 0
    ) {
      event.preventDefault();
      sibling.focus({ preventScroll: true });
      break;
    }
  }
}

export default function WorkflowPicker({ value, onChange }) {
  return (
    <Select.Root
      value={value || manual}
      onValueChange={(v) => onChange(v === manual ? "" : v)}
    >
      <Select.Trigger className="qd-template" aria-label="参考流程">
        <LayoutTemplate size={15} aria-hidden="true" />
        <span>参考流程</span>
        <span className="qd-template-name">
          <Select.Value>{names.get(value) || "不套用流程"}</Select.Value>
        </span>
        <Select.Icon asChild>
          <ChevronDown size={15} aria-hidden="true" />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content
          className="qd-flow-menu"
          aria-label="选择参考流程"
          position="popper"
          side="bottom"
          align="start"
          sideOffset={7}
          collisionPadding={12}
          onKeyDown={moveAcross}
          onEscapeKeyDown={(event) => event.stopPropagation()}
        >
          <Select.ScrollUpButton className="qd-flow-scroll">
            <ChevronUp size={15} />
          </Select.ScrollUpButton>
          <Select.Viewport className="qd-flow-viewport">
            <WorkflowOption id={manual} icon={SlidersHorizontal} />
            <Select.Separator className="qd-flow-divider" />
            <div className="qd-flow-columns">
              {columns.map((groups) => (
                <div key={groups[0][0]} className="qd-flow-column">
                  {groups.map(([label, options]) => (
                    <Select.Group key={label}>
                      <Select.Label className="qd-flow-label">
                        {label}
                      </Select.Label>
                      {options.map(([id, icon]) => (
                        <WorkflowOption key={id} id={id} icon={icon} />
                      ))}
                    </Select.Group>
                  ))}
                </div>
              ))}
            </div>
          </Select.Viewport>
          <Select.ScrollDownButton className="qd-flow-scroll">
            <ChevronDown size={15} />
          </Select.ScrollDownButton>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}
