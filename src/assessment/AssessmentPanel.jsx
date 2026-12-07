import React, { useId, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowRight,
  ChartNoAxesColumn,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleHelp,
  Fingerprint,
  History,
  Layers3,
  Lightbulb,
  LockKeyhole,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { ToggleGroup } from "radix-ui";
import { Badge } from "../agent/ui/badge.jsx";
import { Button } from "../agent/ui/button.jsx";
import { Input } from "../agent/ui/input.jsx";
import { Separator } from "../agent/ui/separator.jsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../agent/ui/tabs.jsx";
import { DialogSurface } from "../canvas/Panels.jsx";
import "../agent/ui/theme.css";
import ExperiencePreferences from "./ExperiencePreferences.jsx";
import WorkflowPicker from "./WorkflowPicker.jsx";
import { evaluateTask, factors, personalSummary, version } from "./rules.js";
import "./assessment.css";

export function AssessmentBadge({ item, onClick }) {
  if (!item) return null;
  const { estimate, record, subject } = item;
  const d = estimate.difficulty.label,
    c = estimate.complexity.label;
  const empty = d === "待评估" && c === "待评估";
  return (
    <Button
      className="qd-task-assessment qd:h-auto qd:gap-1.5 qd:px-2 qd:py-0.5 qd:text-[11px]"
      variant="ghost"
      size="xs"
      data-empty={empty || undefined}
      type="button"
      aria-label={"任务评估：" + subject.title}
      title={
        empty
          ? "点开评估个人难度和任务复杂度，帮助安排下一步"
          : (estimate.confirmed ? "已确认" : "规则暂估") +
            " · 难度" +
            d +
            " · 复杂度" +
            c
      }
      onClick={onClick}
    >
      {record?.review ? <Check size={12} /> : <ChartNoAxesColumn size={12} />}
      {empty ? (
        record?.review ? (
          "已复盘"
        ) : (
          "待评估"
        )
      ) : (
        <>
          {!estimate.confirmed && (
            <span className="qd-task-provisional">暂估</span>
          )}
          <span>难度 {d === "待评估" ? "—" : d}</span>
          <i aria-hidden="true" />
          <span>复杂度 {c === "待评估" ? "—" : c}</span>
        </>
      )}
      {empty && !record?.review && (
        <ChevronRight size={11} aria-hidden="true" />
      )}
    </Button>
  );
}

const causeLabels = {
  experience: "没做过",
  scope: "需求变了",
  wait: "等别人",
  redo: "返工",
  volume: "工作量大",
  other: "其他",
};
const relativeOptions = [
  ["easier", "比预期简单"],
  ["same", "差不多"],
  ["harder", "比预期难"],
];
const absoluteOptions = [
  ["低", "低"],
  ["中", "中"],
  ["高", "高"],
];

export function TaskReview({
  assessment,
  item,
  estimate,
  compact = false,
  onClose,
}) {
  const { subject, record } = item;
  const prior = record?.review;
  const [mine, setMine] = useState(item.mine);
  const [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState(
    prior?.relative || prior?.actual || "",
  );
  const [cause, setCause] = useState(prior?.cause || "");
  const [active, setActive] = useState(prior?.active?.toString() ?? "");
  const [waiting, setWaiting] = useState(prior?.waiting?.toString() ?? "");
  const [details, setDetails] = useState(!compact);
  const [message, setMessage] = useState("");
  // A correction confirmed before the checkmark is still a valid baseline
  // when the user chooses to review manually after dismissing the daily card.
  const before =
    estimate ??
    (record?.correction && !record.completedAt ? item.estimate : null);
  const initial = prior
    ? prior.estimate
    : before
      ? {
          difficulty: before.difficulty.label,
          complexity: before.complexity.label,
          template: before.template,
          version,
        }
      : null;
  const relative = ["低", "中", "高"].includes(initial?.difficulty);
  async function submit(choice, reason, close = false) {
    if (!mine || busy || !choice) return;
    const duration = (value) => (value.trim() === "" ? null : Number(value));
    const times = [duration(active), duration(waiting)];
    if (
      times.some(
        (t) => t !== null && (!Number.isSafeInteger(t) || t < 0 || t > 999999),
      )
    ) {
      setMessage("请填写 0 到 999999 的整分钟数，未知可留空。");
      return;
    }
    setBusy(true);
    try {
      await assessment.save(subject, {
        mine: true,
        review: {
          estimate: initial,
          relative: relative ? choice : null,
          actual: relative ? null : choice,
          cause: reason || null,
          active: times[0],
          waiting: times[1],
        },
      });
      setSelection(choice);
      setCause(reason);
      setMessage(
        reason === "wait"
          ? "已记录外部等待，不会提高个人难度。"
          : "已保存在本机",
      );
      if (close) onClose();
    } catch (e) {
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className={"qd-review" + (compact ? " is-inline" : "")}
      aria-label="个人复盘"
    >
      <header>
        <div>
          <strong>
            {relative ? "做起来和预期一样吗？" : "这次做起来有多难？"}
          </strong>
          <small>
            {compact ? subject.title + " · " : ""}
            {relative ? "原估难度 " + initial.difficulty : "填写实际难度"} ·
            仅自己可见
          </small>
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          type="button"
          className="qd-quiet"
          aria-label={selection ? "关闭复盘" : "跳过复盘"}
          onClick={onClose}
        >
          <X size={15} />
        </Button>
      </header>
      {!mine ? (
        <Button
          size="sm"
          className="qd-actor"
          type="button"
          onClick={() => setMine(true)}
        >
          这条是我完成的，开始复盘
        </Button>
      ) : (
        <>
          <div className="qd-review-choices">
            {(relative ? relativeOptions : absoluteOptions).map(
              ([value, label]) => (
                <Button
                  variant={selection === value ? "default" : "outline"}
                  size="sm"
                  key={value}
                  type="button"
                  disabled={busy}
                  aria-pressed={selection === value}
                  onClick={() =>
                    submit(value, value === selection ? cause : "")
                  }
                >
                  {label}
                </Button>
              ),
            )}
            {!selection && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={onClose}
                className="qd-quiet"
              >
                跳过
              </Button>
            )}
          </div>
          {selection &&
            (details || selection === "harder" || selection === "高") && (
              <div className="qd-review-more">
                <small>主要卡点 · 选填</small>
                <div className="qd-review-choices">
                  {Object.entries(causeLabels).map(([value, label]) => (
                    <Button
                      size="sm"
                      variant={cause === value ? "default" : "outline"}
                      type="button"
                      key={value}
                      disabled={busy}
                      aria-pressed={cause === value}
                      onClick={() =>
                        submit(selection, cause === value ? "" : value)
                      }
                    >
                      {label}
                    </Button>
                  ))}
                </div>
              </div>
            )}
          {selection && (
            <div className="qd-review-footer">
              <span role="status">{message || "已记录"}</span>
              <Button
                variant="ghost"
                size="xs"
                type="button"
                className="qd-quiet"
                onClick={() => setDetails(!details)}
                aria-expanded={details}
              >
                {details ? "收起补充" : "补充用时和原因"}
                {details ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </Button>
            </div>
          )}
          {!selection && message && <div role="alert">{message}</div>}
          {details && selection && (
            <>
              <div className="qd-time-fields">
                <label>
                  实际投入（分钟）
                  <Input
                    type="number"
                    min="0"
                    max="999999"
                    placeholder="未知留空"
                    value={active}
                    onChange={(e) => setActive(e.target.value)}
                  />
                </label>
                <label>
                  纯等待（分钟）
                  <Input
                    type="number"
                    min="0"
                    max="999999"
                    placeholder="未知留空"
                    value={waiting}
                    onChange={(e) => setWaiting(e.target.value)}
                  />
                </label>
              </div>
              <Button
                type="button"
                className="qd-primary"
                disabled={busy}
                onClick={() => submit(selection, cause, true)}
              >
                保存补充
              </Button>
            </>
          )}
        </>
      )}
    </section>
  );
}

const dimensions = [
  {
    id: "difficulty",
    label: "个人难度",
    icon: Fingerprint,
    question: "你做这件事有多费力？",
    start: 0,
  },
  {
    id: "complexity",
    label: "任务复杂度",
    icon: Layers3,
    question: "需要协调多少环节？",
    start: 3,
  },
];

function ScoreTab({ dimension, score, onPick }) {
  const Icon = dimension.icon;
  const empty = score.min === undefined;
  const range =
    score.min === score.max ? score.min : score.min + "–" + score.max;
  const detail = empty
    ? "还需选 " + (score.missing - 1) + " 项"
    : range + " / 6 分";
  return (
    <TabsTrigger
      value={dimension.id}
      onClick={onPick}
      aria-label={dimension.label + "，" + score.label + "，" + detail}
      className="qd-axis qd:h-auto qd:min-w-0 qd:rounded-2xl qd:p-0"
    >
      <span className="qd-axis-inner">
        <span className="qd-axis-title">
          <Icon size={16} aria-hidden="true" />
          {dimension.label}
          <ChevronDown size={14} aria-hidden="true" />
        </span>
        <span className="qd-axis-value">
          <strong data-empty={empty || undefined}>{score.label}</strong>
          <span>{detail}</span>
        </span>
        <span className="qd-axis-meter" aria-hidden="true">
          {Array.from({ length: 6 }, (_, i) => (
            <i
              key={i}
              data-fill={
                i < score.min ? "certain" : i < score.max ? "possible" : "none"
              }
            />
          ))}
        </span>
      </span>
    </TabsTrigger>
  );
}

function FactorChoices({ index, value, onChange }) {
  const [label, ...choices] = factors[index];
  return (
    <div className="qd-factor">
      <span className="qd-factor-label">{label}</span>
      <ToggleGroup.Root
        type="single"
        aria-label={label}
        className="qd-factor-choices"
        value={value == null ? "" : String(value)}
        onValueChange={(choice) =>
          onChange(choice === "" ? null : Number(choice))
        }
      >
        {choices.map((choice, n) => (
          <ToggleGroup.Item key={choice} value={String(n)} asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="qd-factor-option qd:min-w-0 qd:whitespace-normal qd:h-auto qd:p-1 qd:text-[13px]"
            >
              {choice}
            </Button>
          </ToggleGroup.Item>
        ))}
      </ToggleGroup.Root>
    </div>
  );
}

function adviceFor(result, dimension) {
  const { difficulty, complexity } = result;
  if (result[dimension.id].missing >= 2)
    return {
      text:
        result[dimension.id].missing === 3
          ? "选任意两项即可初估，也可以直接套用相似流程。"
          : "再选一项就能得到初步结果。不确定的可以先留空。",
    };
  const other = dimensions.find((d) => d.id !== dimension.id);
  if (result[other.id].missing >= 2)
    return {
      text:
        other.id === "complexity"
          ? "再看看工作之间的依赖，判断要不要拆分。"
          : "再结合你的熟悉程度，判断是否需要专注时间。",
      next: other,
    };
  if (complexity.min >= 4)
    return {
      text:
        difficulty.min >= 4
          ? "先试最难的一步，再按前后依赖拆成子待办。"
          : "涉及多个环节，建议先列出前置条件，再拆成子待办。",
    };
  if (difficulty.min >= 4)
    return { text: "先留一段不受打扰的时间，验证最没把握的一步。" };
  if (difficulty.max >= 4 || complexity.max >= 4)
    return { text: "还有条件没确定，补齐后再决定是否拆分。" };
  return { text: "可以保留为一条待办，按实际工作量安排时间。" };
}

function RuleGuide() {
  return (
    <div className="qd-assess-guide" id="qd-rule-guide">
      <p>
        <strong>个人难度</strong>
        看做法、判断和熟悉程度，帮助你决定要不要留出专注时间。
      </p>
      <p>
        <strong>任务复杂度</strong>
        看工作种类、依赖和影响范围，帮助你决定要不要拆成子待办。
      </p>
      <p>
        比如你很熟悉发版流程，个人难度就低。官网、安装包和下载页需要一起更新，任务复杂度仍然高。
      </p>
      <p>
        每组有三项，从左到右分别计 0、1、2
        分。选两项先看范围，三项全选得出确定分数。再点一次可取消。
      </p>
      <p>
        0–1 分低，2–3 分中，4–6
        分高。暂估只用本机规则，不消耗模型额度，也不会改变截止时间和排序。
      </p>
    </div>
  );
}

function TaskHeading({ title, status }) {
  const heading = useRef(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const el = heading.current;
    const measure = () =>
      setClipped(
        el.scrollHeight > 2 * parseFloat(getComputedStyle(el).lineHeight) + 1,
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [title]);
  return (
    <div className="qd-assess-heading">
      <div>
        <h3 ref={heading} data-expanded={expanded}>
          {title}
        </h3>
        {clipped && (
          <Button
            type="button"
            size="xs"
            variant="link"
            className="qd:px-0 qd-link"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "收起标题" : "展开完整标题"}
          </Button>
        )}
      </div>
      {status && (
        <Badge variant="secondary" className="qd-assess-state">
          {status}
        </Badge>
      )}
    </div>
  );
}

function LocalHistory({ assessment }) {
  if (!assessment.enabled || !assessment.records.length) return null;
  return (
    <details className="qd-project-reviews">
      <summary>
        <History size={14} />
        本项目记录 · {assessment.records.length}
        <ChevronDown size={14} />
      </summary>
      {[...assessment.records]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map((r) => {
          const row = assessment.rows.get(r.id);
          const review = r.review;
          const verdict =
            review?.actual ||
            relativeOptions.find(([key]) => key === review?.relative)?.[1];
          return (
            <div key={r.id}>
              <strong>{row.subject.title}</strong>
              <small>
                {[
                  r.correction
                    ? "难度 " +
                      row.estimate.difficulty.label +
                      " · 复杂度 " +
                      row.estimate.complexity.label
                    : null,
                  verdict,
                  causeLabels[review?.cause],
                  review?.active != null
                    ? "投入 " + review.active + " 分钟"
                    : null,
                  review?.waiting != null
                    ? "等待 " + review.waiting + " 分钟"
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
            </div>
          );
        })}
    </details>
  );
}

function TaskDetails({ item, assessment, review, onClose }) {
  const { subject, estimate, record } = item;
  const [template, setTemplate] = useState(estimate.template);
  const [values, setValues] = useState(estimate.values);
  const [mine, setMine] = useState(item.mine);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [reviewing, setReviewing] = useState(review);
  const [help, setHelp] = useState(false);
  const [active, setActive] = useState(
    estimate.complexity.missing >= 2 && estimate.difficulty.missing < 2
      ? "complexity"
      : "difficulty",
  );
  const titleId = useId();
  const body = useRef(null);
  const result = evaluateTask(subject.text, { template, values });
  const stats =
    assessment.enabled && template
      ? personalSummary(assessment.records, template, subject.id)
      : null;
  const canReview = !!(assessment.enabled && subject.completedAt);
  const showReview = canReview && reviewing;
  const dirty =
    template !== estimate.template ||
    values.some((v, i) => v !== estimate.values[i]) ||
    mine !== item.mine;
  const blank = values.every((v) => v == null);
  const activeDimension = dimensions.find((d) => d.id === active);
  const advice = adviceFor(result, activeDimension);
  const status = dirty
    ? "已调整"
    : estimate.confirmed
      ? "已确认"
      : blank
        ? "待补充"
        : "规则暂估";
  const save = async (remove = false) => {
    if (saving) return;
    setSaving(true);
    try {
      await assessment.save(
        subject,
        remove
          ? null
          : {
              correction: { template, values, version },
              mine: assessment.personal ? !!record?.mine : mine,
            },
      );
      assessment.onToast(
        remove
          ? "本机记录已删除"
          : assessment.enabled
            ? "评估已保存在本机"
            : "评估已提交，离开当前清单后失效",
      );
      onClose();
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  function pickTemplate(next) {
    const updated = evaluateTask(subject.text, { template: next }).values.map(
      (v, i) => (i === 2 ? values[i] : v),
    );
    setTemplate(next);
    setValues(updated);
    setActive("difficulty");
    setConfirm(false);
    setError("");
  }
  function reset() {
    setTemplate(estimate.template);
    setValues(estimate.values);
    setMine(item.mine);
    setConfirm(false);
    setError("");
  }
  return (
    <DialogSurface
      onClose={onClose}
      className="modal qd-assess-modal"
      aria-labelledby={titleId}
    >
      <header className="qd-assess-top">
        <h2 id={titleId}>
          <ChartNoAxesColumn size={17} aria-hidden="true" />
          {showReview ? "补充复盘" : "任务评估"}
        </h2>
        {!showReview && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="qd-help-button qd:text-xs"
            aria-expanded={help}
            aria-controls={help ? "qd-rule-guide" : undefined}
            onClick={() => {
              setHelp(!help);
              body.current.scrollTop = 0;
            }}
          >
            <CircleHelp />
            {help ? "收起说明" : "评分说明"}
          </Button>
        )}
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="qd-assess-close"
          aria-label="关闭弹窗"
          onClick={onClose}
        >
          <X />
        </Button>
      </header>
      <div ref={body} className="qd-assess-body">
        {help && !showReview && <RuleGuide />}
        <TaskHeading
          title={subject.title}
          status={showReview ? null : status}
        />
        {canReview && (
          <Button
            size="xs"
            type="button"
            className="qd-link qd:px-0"
            variant="link"
            onClick={() => setReviewing(!reviewing)}
          >
            {showReview
              ? "返回任务评估"
              : record?.review
                ? "查看或修改复盘"
                : "补充复盘"}
            <ChevronRight />
          </Button>
        )}
        {showReview ? (
          <TaskReview
            assessment={assessment}
            item={item}
            onClose={onClose}
            estimate={
              assessment.offer?.subject.id === subject.id
                ? assessment.offer.estimate
                : null
            }
          />
        ) : (
          <>
            <WorkflowPicker value={template} onChange={pickTemplate} />
            <Tabs
              value={active}
              onValueChange={setActive}
              className="qd-assess-tabs qd:gap-0"
            >
              <TabsList
                aria-label="切换评估维度"
                className="qd-score-grid qd:w-full qd:p-0 qd:gap-3 qd:bg-transparent"
              >
                {dimensions.map((d) => (
                  <ScoreTab
                    key={d.id}
                    dimension={d}
                    score={result[d.id]}
                    onPick={() => setActive(d.id)}
                  />
                ))}
              </TabsList>
              <div className="qd-assess-live" role="status">
                个人难度{result.difficulty.label}，任务复杂度
                {result.complexity.label}
              </div>
              {dimensions.map((d) => (
                <TabsContent
                  value={d.id}
                  key={d.id}
                  className="qd-assess-factors"
                >
                  <div className="qd-factor-heading">
                    <strong>{d.question}</strong>
                    <span>已选 {3 - result[d.id].missing} / 3</span>
                  </div>
                  {[d.start, d.start + 1, d.start + 2].map((i) => (
                    <FactorChoices
                      key={i}
                      index={i}
                      value={values[i]}
                      onChange={(val) => {
                        setValues((v) => v.map((n, j) => (j === i ? val : n)));
                        setConfirm(false);
                        setError("");
                      }}
                    />
                  ))}
                </TabsContent>
              ))}
            </Tabs>
            <div className="qd-advice" aria-live="polite">
              <Lightbulb size={16} aria-hidden="true" />
              <span>{advice.text}</span>
              {advice.next && (
                <Button
                  size="xs"
                  variant="link"
                  type="button"
                  className="qd:px-0"
                  onClick={() => setActive(advice.next.id)}
                >
                  {advice.next.label}
                  <ArrowRight />
                </Button>
              )}
            </div>
            {stats?.median != null && (
              <p className="qd-assess-stat">
                同一流程通常投入 <strong>{stats.median} 分钟</strong>
                ，基于本项目 {stats.count} 条个人记录，等待另计。
              </p>
            )}
            {stats?.reconsider && (
              <p className="qd-assess-stat">
                最近 5 次有至少 3 次因经验不足比预期难，建议核对熟悉程度。
              </p>
            )}
            {assessment.enabled &&
              !assessment.personal &&
              !subject.completedAt && (
                <label className="qd-mine">
                  <input
                    type="checkbox"
                    checked={mine}
                    onChange={(e) => setMine(e.target.checked)}
                  />
                  这条由我执行，完成后可以提示我复盘
                </label>
              )}
          </>
        )}
        <Separator className="qd-assess-rule" />
        <div className="qd-assess-library">
          {!assessment.online && <p>画布连接中断，暂停使用本机记录。</p>}
          <ExperiencePreferences account={assessment.account} compact />
          <LocalHistory assessment={assessment} />
        </div>
        {error && <p role="alert">{error}</p>}
      </div>
      {!showReview && (
        <footer className="qd-assess-footer">
          {confirm ? (
            <>
              <span>删除这条本机评分和复盘？</span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setConfirm(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                onClick={() => save(true)}
                disabled={saving}
              >
                确认删除本机记录
              </Button>
            </>
          ) : (
            <>
              {record ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="qd-delete-case"
                  onClick={() => setConfirm(true)}
                  disabled={saving}
                >
                  <Trash2 />
                  删除记录
                </Button>
              ) : (
                <span className="qd-assess-privacy">
                  <LockKeyhole size={13} />
                  {assessment.enabled ? "仅自己可见" : "仅本次有效"}
                </span>
              )}
              {dirty && (
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  className="qd-reset-assessment"
                  onClick={reset}
                  disabled={saving}
                >
                  <RotateCcw />
                  还原
                </Button>
              )}
              <Button
                type="button"
                className="qd-primary qd:px-5"
                onClick={() => save()}
                disabled={saving || (!dirty && blank && !record)}
              >
                {saving
                  ? "提交中…"
                  : assessment.enabled
                    ? "确认并保存到本机"
                    : "提交"}
              </Button>
            </>
          )}
        </footer>
      )}
    </DialogSurface>
  );
}

export function AssessmentDialog({ assessment, taskId, review, onClose }) {
  const item = assessment.rows.get(taskId);
  if (!item) return null;
  return (
    <div
      className="modal-backdrop qd-assess-overlay"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <TaskDetails
        key={JSON.stringify([
          assessment.account,
          taskId,
          item.subject.revision,
          item.subject.completedAt,
          item.record?.correction,
          item.mine,
        ])}
        assessment={assessment}
        item={item}
        review={review}
        onClose={onClose}
      />
    </div>
  );
}
