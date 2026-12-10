import React, {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  ArrowUpRight,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
} from "lucide-react";
import { Calendar } from "../components/ui/calendar.jsx";
import AgentPanelFrame from "./AgentPanelFrame.jsx";
import ReviewSettings from "./ReviewSettings.jsx";
import { localDay } from "./useArrangedCapture.js";

const ChatModelPicker = lazy(() => import("./ChatModelPicker.jsx"));
const tabs = [
  ["models", "模型连接"],
  ["reminders", "提醒设置"],
  ["history", "历史记录"],
  ["examples", "操作示例"],
];
const examples = [
  "新建灵感板「春季拍摄」",
  "把未完成待办整理成编号文字",
  "全局搜索「拍摄」",
  "所有项目的未完成待办都延期两天",
  "把「写脚本」移到灵感板「春季拍摄」",
  "新建待办「准备拍摄」，子待办：选场地、写脚本",
  "给「准备拍摄」添加子待办：确认服装、核对清单",
  "把「核对脚本」移到「客户交付」下面",
  "把「准备拍摄」的未完成子待办都延期两天",
  "按截止时间排序",
  "列出已完成待办",
  "帮助",
];
const focusedExamples = [
  "添加子待办：确认场地、核对清单",
  "这个任务半小时后问我一次进度",
  "截止时间改到周五下午三点",
  "追加备注：带两份文件",
  "把这条移为独立待办",
  "完成",
  "打开常用清单",
];

function AssistantModels({ account, canvas, pageId, request }) {
  const [catalog, setCatalog] = useState(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const call = useCallback(
    (url, options) => request(url, { ...options, accountId: account }),
    [account, request],
  );
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    setCatalog(null);
    async function load() {
      try {
        const value = await call("/api/agent/chat/models", {
          signal: controller.signal,
        });
        if (
          !Array.isArray(value?.profiles) ||
          !Object.hasOwn(value, "assistantId")
        )
          throw Error("未能读取助手模型连接。");
        if (!controller.signal.aborted) setCatalog(value);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure.message);
      }
    }
    void load();
    return () => controller.abort();
  }, [call, attempt]);
  if (error)
    return (
      <div className="ar-problem" role="alert">
        {error}{" "}
        <button type="button" onClick={() => setAttempt((n) => n + 1)}>
          重试
        </button>
      </div>
    );
  const loading = (
    <p className="ar-hint" role="status">
      正在读取模型连接…
    </p>
  );
  if (!catalog) return loading;
  return (
    <Suspense fallback={loading}>
      <ChatModelPicker
        assistantPanel
        catalog={catalog}
        assistantTarget={{ canvasId: canvas, sectionId: pageId }}
        call={call}
        onCatalog={setCatalog}
      />
    </Suspense>
  );
}

export default function AssistantSettingsPanel({
  panelId,
  account,
  canvas,
  pageId,
  request,
  date,
  onDate,
  history,
  focused,
  onExample,
  onBack,
  onClose,
}) {
  const [tab, setTab] = useState("models");
  const [calendarOpen, setCalendarOpen] = useState(false);
  const back = useRef(null),
    dateButton = useRef(null);
  useEffect(() => back.current?.focus({ preventScroll: true }), []);
  const selectedDate = new Date(date + "T12:00");
  function closeCalendar() {
    setCalendarOpen(false);
    requestAnimationFrame(() =>
      dateButton.current?.focus({ preventScroll: true }),
    );
  }
  function selectDate(value) {
    if (!value) return;
    onDate(localDay(value));
    closeCalendar();
  }
  return (
    <AgentPanelFrame
      id={panelId}
      compact
      label="助手设置"
      className="ar-window ar-preferences"
      heading={
        <>
          <button
            type="button"
            className="ar-icon"
            aria-label="返回轻单助手"
            title="返回轻单助手"
            ref={back}
            onClick={onBack}
          >
            <ChevronLeft />
          </button>
          <h3>助手设置</h3>
        </>
      }
      onClose={onClose}
    >
      <div className="ar-settings-tabs" role="group" aria-label="设置分类">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={tab === id}
            onClick={() => {
              setTab(id);
              setCalendarOpen(false);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="ar-scroll ar-settings-body" key={tab}>
        {tab === "models" && (
          <AssistantModels
            account={account}
            canvas={canvas}
            pageId={pageId}
            request={request}
          />
        )}
        {tab === "reminders" && <ReviewSettings compact />}
        {tab === "history" && (
          <section
            aria-label="项目历史记录"
            onKeyDown={(event) => {
              if (
                calendarOpen &&
                event.key === "Escape" &&
                !event.nativeEvent.isComposing &&
                event.keyCode !== 229
              ) {
                event.preventDefault();
                event.stopPropagation();
                closeCalendar();
              }
            }}
          >
            <button
              type="button"
              className="capture-day"
              ref={dateButton}
              aria-label={"选择历史日期，当前为 " + date}
              aria-expanded={calendarOpen}
              onClick={() => setCalendarOpen((v) => !v)}
            >
              <CalendarDays size={15} />
              {date}
              <ChevronDown size={13} />
            </button>
            {calendarOpen ? (
              <div className="capture-calendar">
                <Calendar
                  mode="single"
                  autoFocus
                  required
                  selected={selectedDate}
                  defaultMonth={selectedDate}
                  endMonth={new Date()}
                  disabled={{ after: new Date() }}
                  onSelect={selectDate}
                />
                <button type="button" onClick={() => selectDate(new Date())}>
                  回到今天
                </button>
              </div>
            ) : history.length ? (
              <div className="capture-log" aria-label="历史对话">
                {history}
              </div>
            ) : (
              <p className="ar-hint">这一天还没有对话记录。</p>
            )}
          </section>
        )}
        {tab === "examples" && (
          <section className="capture-examples" aria-label="清单操作示例">
            <small>点一条放入输入框，修改后再发送。</small>
            {(focused ? focusedExamples : examples).map((text) => (
              <button type="button" key={text} onClick={() => onExample(text)}>
                {text}
                <ArrowUpRight size={14} />
              </button>
            ))}
          </section>
        )}
      </div>
    </AgentPanelFrame>
  );
}
