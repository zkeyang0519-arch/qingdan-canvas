import React, { useContext, useEffect, useState } from "react";
import { AlarmClockCheck, Check, RefreshCw } from "lucide-react";
import { AssistantReviewContext } from "./useAssistantReview.js";
import { validSettings } from "../../shared/agent/review.ts";

export function clockLabel(ms, zone) {
  if (!ms) return "暂无安排";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: zone,
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(ms);
}
const switches = [
  ["weekdays", "只在工作日检查"],
  ["deadlines", "截止前 1 小时和超时提醒"],
  ["stalled", "跟进 3 天没有进展的待办"],
  ["daily", "开工建议与收工前回顾"],
  ["team", "也检查协作者创建的待办"],
];
export default function ReviewSettings({ compact = false, onDone }) {
  const review = useContext(AssistantReviewContext);
  const settings = review?.data?.settings;
  const [draft, setDraft] = useState(null);
  const [saved, setSaved] = useState(false);
  const prefs = draft || settings;
  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(() => setSaved(false), 2400);
    return () => clearTimeout(t);
  }, [saved]);
  if (!review) return null;
  const { request, data, error, working, zone } = review;
  const change = (key, v) => {
    setDraft({ ...prefs, [key]: v });
    setSaved(false);
  };
  const toggle = (key, label) => (
    <label key={key} className="ar-option">
      <span>{label}</span>
      <input
        type="checkbox"
        role="switch"
        checked={prefs[key]}
        onChange={(e) => change(key, e.target.checked)}
      />
    </label>
  );
  const save = async () => {
    if (!validSettings(prefs)) return;
    if (await request("settings", { settings: prefs })) {
      setDraft(null);
      setSaved(true);
      onDone?.();
    }
  };
  const hour = (key) => (
    <select
      aria-label={key === "start" ? "检查开始时间" : "检查结束时间"}
      value={prefs[key]}
      onChange={(e) => change(key, Number(e.target.value))}
    >
      {Array.from({ length: 24 }, (_, i) => (key === "start" ? i : i + 1)).map(
        (h) => (
          <option key={h} value={h}>
            {String(h).padStart(2, "0")}:00
          </option>
        ),
      )}
    </select>
  );
  return (
    <section
      className={"ar-settings " + (compact ? "compact" : "")}
      aria-label="检查与提醒"
    >
      {!compact && (
        <h3>
          <AlarmClockCheck size={17} />
          检查与提醒
        </h3>
      )}
      <p className="ar-hint">
        按当前账号和画布保存。仅在轻单内提醒，定时检查不调用大模型。
      </p>
      {prefs ? (
        <>
          {toggle("enabled", "主动检查待办")}
          <div className="ar-option">
            <span>检查频率</span>
            <label>
              每
              <input
                type="number"
                aria-label="检查间隔（分钟）"
                min="1"
                max="720"
                step="1"
                value={prefs.interval}
                onChange={(e) =>
                  change(
                    "interval",
                    e.target.value === "" ? "" : Number(e.target.value),
                  )
                }
              />{" "}
              分钟
            </label>
          </div>
          <div className="ar-option">
            <span>检查时段</span>
            <div>
              {hour("start")} 至 {hour("end")}
            </div>
          </div>
          {switches.map(([k, label]) => toggle(k, label))}
          <p className="ar-hint">
            使用 {zone}{" "}
            时区。相同风险只提醒一次。你单独约好的跟进不受检查时段限制。
          </p>
          {data.zone !== zone && (
            <p className="ar-hint">
              当前按 {data.zone} 检查。保存后切换为本机时区。
            </p>
          )}
          {!validSettings(prefs) && (
            <p role="alert" className="ar-problem">
              间隔请填 1 到 720 的整数，开始时间须早于结束时间。
            </p>
          )}
          <div className="ar-actions">
            <button
              type="button"
              className="ar-primary"
              disabled={!validSettings(prefs) || working}
              onClick={save}
            >
              <Check size={14} />
              {saved ? "已保存" : "保存设置"}
            </button>
            <span className="ar-hint">
              {data.next
                ? "下次 " + clockLabel(data.next, data.zone)
                : prefs.enabled
                  ? "暂无待检查事项"
                  : "主动检查已暂停"}
            </span>
          </div>
        </>
      ) : (
        !error && <p className="ar-hint">正在读取检查设置…</p>
      )}
      {error && (
        <div className="ar-problem" role="alert">
          {error}{" "}
          <button type="button" onClick={() => request()}>
            <RefreshCw size={13} /> 重试
          </button>
        </div>
      )}
    </section>
  );
}
