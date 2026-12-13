import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  ArrowRight,
  BellRing,
  Check,
  CheckCheck,
  ChevronRight,
  CircleCheck,
  Clock3,
  GripVertical,
  History,
  Inbox,
  Megaphone,
  MessageSquarePlus,
  MessageSquareText,
  MousePointerClick,
  MoveRight,
  Sparkles,
  Timer,
  X,
} from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../components/ui/popover.jsx";
import { DialogSurface } from "../canvas/Panels.jsx";
import { useEntryNotice, useWebUpdates } from "./useWebUpdates.js";
import "./web-updates.css";

// Only these local destinations are allowed. Posts never contain HTML, scripts
// or arbitrary navigation URLs. A missing control falls back to instructions.
const destinations = {
  deadline: {
    icon: Timer,
    path: "排列 / 清单",
    selector:
      '.pending-panel .todo-row[data-deadline="urgent"] .todo-deadline-button',
    title: "倒计时就在待办右侧",
    tip: "点击圆环可以查看或修改截止时间。勾选完成后，波纹就会停止。",
    fallback:
      "这里还没有临近截止的待办。打开「排列 → 清单」，点待办右侧的日历，设置 24 小时内的截止时间即可看到圆环。",
  },
  assistant: {
    icon: MessageSquareText,
    path: "画布或排列 / 轻单助手",
    selector: ".workspace-agent-handle:not(:disabled)",
    title: "这里是轻单助手",
    tip: "看到提醒后，在窗口底部输入进度，就可以接着聊。",
    fallback:
      "在画布或排列顶部打开「轻单助手」。收到提醒后，在同一个窗口下方回复。",
  },
  done: {
    icon: CircleCheck,
    path: "排列 / 已完成",
    selector: ".done-panel > header",
    title: "把待办拖到这一栏",
    tip: "按住一条待办，拖进「已完成」栏后松手。点已完成项的勾选框就能移回去。",
    fallback:
      "打开「排列 → 清单」，把一条待办拖到已完成栏，或点击待办左侧的方框。",
  },
  handoff: {
    icon: Sparkles,
    path: "排列 / 右键待办",
    selector: ".pending-panel .todo-row",
    title: "在一条待办上点鼠标右键",
    tip: "选择「交给助手」。先核对输入框上方引用的任务，再补充要求并发送。",
    fallback:
      "先在「排列 → 清单」添加待办，再右键点这条待办，选择「交给助手」。",
  },
  multiHandoff: {
    icon: Sparkles,
    path: "排列 / 多选待办",
    selector: ".pending-panel .todo-row",
    title: "按住 Shift 逐条点选",
    tip: "右键任意一条已选待办，选择「交给助手」，再核对输入框上方的数量和标题。",
    fallback:
      "在电脑上打开「排列 → 清单」，按住 Shift 选中多条待办，右键其中一条并选择「交给助手」。",
  },
};

function Artwork({ target }) {
  let art;
  switch (target) {
    case "deadline":
      art = (
        <div className="qdu-tile qdu-task">
          <i className="qdu-box" />
          <div>
            <strong>核对片尾音乐授权</strong>
            <span className="qdu-time">
              <Clock3 size={13} />
              今天 23:59 截止
            </span>
          </div>
          <div className="qdu-ring">
            <b>5h</b>
          </div>
        </div>
      );
      break;
    case "assistant":
      art = (
        <div className="qdu-chat">
          <div className="qdu-bubble">
            <b>
              <BellRing size={15} />
              轻单助手 · 待办提醒
            </b>
            「核对片尾音乐授权」今晚截止，进展怎么样了？
          </div>
          <div className="qdu-answer">已经收到授权书，等制片确认。</div>
        </div>
      );
      break;
    case "done":
      art = (
        <div className="qdu-move">
          <div className="qdu-tile">
            未完成
            <span>
              <GripVertical size={16} />
              整理反馈
            </span>
          </div>
          <MoveRight size={18} />
          <div className="qdu-tile">
            已完成
            <span>
              <CircleCheck size={16} />
              整理反馈
            </span>
          </div>
        </div>
      );
      break;
    case "multiHandoff":
    case "handoff":
      art = (
        <div className="qdu-chat">
          <div className="qdu-bubble">
            <b>
              <MessageSquarePlus size={16} />
              {target === "multiHandoff"
                ? "已选 3 项 · 通告、试音、音乐授权"
                : "已选 · 约配音老师试音"}
            </b>
            {target === "multiHandoff"
              ? "帮我安排这三件事的先后顺序。"
              : "帮我整理试音前要确认的三件事。"}
          </div>
        </div>
      );
      break;
    default:
      return null;
  }
  return (
    <div className="qdu-art" aria-hidden="true">
      {art}
    </div>
  );
}

function dateLabel(post) {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(new Date(post.publishedAt));
}
function Stamp({ post }) {
  return (
    <div className="qdu-stamp">
      <span>{post.label}</span>
      <time dateTime={post.publishedAt}>{dateLabel(post)}</time> · 轻单网页版
    </div>
  );
}
function CloseButton({ close }) {
  return (
    <button
      type="button"
      className="qdu-icon"
      aria-label="关闭更新"
      onClick={close}
    >
      <X size={17} />
    </button>
  );
}

function Archive({ items, open, read, history }) {
  const unread = items.filter((p) => p.unread);
  return (
    <>
      <div className="qdu-index">
        {unread.length > 0 ? (
          <div className="qdu-digest">
            <Inbox size={18} />
            还有 {unread.length} 期没看
          </div>
        ) : (
          <small>已读完全部更新</small>
        )}
        {items.map((p) => {
          const Icon = destinations[p.target]?.icon || Megaphone;
          return (
            <button
              key={p.id}
              type="button"
              className="qdu-item"
              onClick={() => open(p)}
            >
              <span className="qdu-symbol">
                <Icon size={18} />
              </span>
              <span>
                <small>
                  {dateLabel(p)}
                  {p.unread && (
                    <i className="qdu-dot" role="img" aria-label="未读" />
                  )}
                </small>
                <strong>{p.summary}</strong>
              </span>
              <ChevronRight size={16} />
            </button>
          );
        })}
      </div>
      {unread.length > 0 && (
        <div className="qdu-bottom">
          {history || <small>轻单网页版</small>}
          <button
            type="button"
            className="qdu-text"
            onClick={() => read(unread)}
          >
            <CheckCheck size={16} />
            全部标为已读
          </button>
        </div>
      )}
    </>
  );
}

// Position the guide against the actual control, including after list scroll,
// window resize or a view switch. The ring is decorative and never intercepts input.
function Guide({ anchor, guide, close, back }) {
  const tip = useRef(null);
  const ring = useRef(null);
  useLayoutEffect(() => {
    const target = anchor.current;
    const place = () => {
      if (!target?.isConnected || !target.getClientRects().length) {
        close();
        return;
      }
      const r = target.getBoundingClientRect(),
        box = tip.current.getBoundingClientRect();
      const clip = target.closest(".todo-panel-body")?.getBoundingClientRect();
      if (
        r.bottom < (clip?.top ?? 0) ||
        r.top > (clip?.bottom ?? innerHeight)
      ) {
        close();
        return;
      }
      Object.assign(ring.current.style, {
        left: r.left - 4 + "px",
        top: r.top - 4 + "px",
        width: r.width + 8 + "px",
        height: r.height + 8 + "px",
      });
      let left = r.right + 16,
        top = r.top + (r.height - box.height) / 2;
      if (left + box.width > innerWidth - 12) {
        left = r.left - box.width - 16;
        if (left < 12) {
          left = (innerWidth - box.width) / 2;
          top =
            r.bottom + box.height + 28 < innerHeight
              ? r.bottom + 14
              : r.top - box.height - 14;
        }
      }
      Object.assign(tip.current.style, {
        left: left + "px",
        top: Math.max(10, Math.min(innerHeight - box.height - 10, top)) + "px",
      });
    };
    const outside = (e) => {
      if (!tip.current?.contains(e.target)) close(false);
    };
    const escape = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    place();
    tip.current.focus({ preventScroll: true });
    const observer = new ResizeObserver(place);
    observer.observe(target);
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", escape, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", escape, true);
    };
  }, [anchor, close]);
  return createPortal(
    <>
      <div className="qdu-highlight" aria-hidden="true" ref={ring} />
      <div
        className="qdu qdu-guide"
        ref={tip}
        tabIndex={-1}
        role="dialog"
        aria-label="功能位置"
      >
        <div className="qdu-between">
          <strong>
            <MousePointerClick size={16} />
            {guide.path}
          </strong>
          <CloseButton close={close} />
        </div>
        <h4>{guide.title}</h4>
        <p>{guide.tip}</p>
        <div className="qdu-between">
          <button type="button" className="qdu-text" onClick={back}>
            回到更新
          </button>
          <button type="button" className="qdu-primary" onClick={close}>
            <Check size={15} />
            知道了
          </button>
        </div>
      </div>
    </>,
    document.body,
  );
}

export default function WebUpdates({
  account,
  ready,
  rooms,
  onEnter,
  initialGuide,
  arranged,
  showList,
}) {
  const trigger = useRef(null);
  const anchor = useRef(null);
  const { items, error, pending, read, refresh } = useWebUpdates(
    account,
    trigger,
  );
  const [view, setView] = useState(null);
  const [post, setPost] = useState(null);
  const [hint, setHint] = useState("");
  const [fromList, setFromList] = useState(false);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const initial = useRef(initialGuide);
  const unread = items?.filter((p) => p.unread) ?? [];
  const guide = destinations[post?.target];
  const open = ["archive", "detail", "choose", "fallback", "loading"].includes(
    view,
  );
  const close = React.useCallback((restore = true) => {
    setView(null);
    setHint("");
    if (restore !== false) trigger.current?.focus({ preventScroll: true });
  }, []);

  useEntryNotice({
    account,
    trigger,
    items,
    ready,
    skip: !!(initialGuide || view || error),
    announce(list) {
      if (list.length === 1 && list[0].level === "major") {
        setPost(list[0]);
        setFromList(false);
        setView("major");
      } else
        setHint(
          list.length > 1
            ? "有 " + list.length + " 期更新，合在一起看"
            : list[0].summary,
        );
    },
  });
  useEffect(() => {
    if (!hint) return;
    const timer = setTimeout(() => setHint(""), 4200);
    return () => clearTimeout(timer);
  }, [hint]);

  function detail(p, back = false) {
    setPost(p);
    setFromList(back);
    setView("detail");
  }
  function inbox() {
    setHint("");
    if (!items) {
      setView("loading");
      if (error) void refresh();
      return;
    }
    if (unread.length === 1) detail(unread[0]);
    else {
      setUnreadOnly(unread.length > 1);
      setView("archive");
    }
  }
  useEffect(() => {
    if (view === "loading" && items) inbox();
    if (view === "detail" && items?.some((p) => p.id === post?.id && p.unread))
      read([post]);
  }, [view, post, items, read]);

  useEffect(() => {
    if (!initial.current || !items || !ready) return;
    const target = items.find((p) => p.id === initial.current);
    initial.current = null;
    if (target && destinations[target.target]) {
      setPost(target);
      setView("locate");
    }
  }, [items, ready]);
  useEffect(() => {
    if (view !== "locate") return;
    if (guide !== destinations.assistant) {
      showList();
      if (!arranged) return;
    }
    // Wait for the arrangement and the assistant's portal to mount.
    let second;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        const el = trigger.current
          ?.closest(".cloud-canvas")
          ?.querySelector(guide.selector);
        if (!el?.getClientRects().length) {
          setView("fallback");
          return;
        }
        el.scrollIntoView({
          block: "nearest",
          inline: "nearest",
          behavior: "instant",
        });
        anchor.current = el;
        setView("guide");
      });
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [view, arranged, guide]);

  function locate() {
    if (view === "major") read([post]);
    if (rooms) setView(rooms.length ? "choose" : "fallback");
    else if (!ready) setView("fallback");
    else setView("locate");
  }
  const archive = unreadOnly && unread.length > 0 ? unread : items;
  const acknowledge = () => {
    if (view === "major") read([post]);
    close();
  };
  const cta = (label) => (
    <button
      type="button"
      className="qdu-primary"
      onClick={guide ? locate : acknowledge}
    >
      {guide ? label : "知道了"}
      {guide && <ArrowRight size={16} />}
    </button>
  );
  const history = (
    <button
      type="button"
      className="qdu-text"
      onClick={() => {
        setUnreadOnly(false);
        setView("archive");
      }}
    >
      <History size={16} />
      全部更新
    </button>
  );
  const back =
    view === "choose" || view === "fallback" || (view === "detail" && fromList);
  return (
    <>
      <div className="qdu-anchor">
        <Popover
          open={open}
          onOpenChange={(next) => (next ? inbox() : close(false))}
        >
          <PopoverTrigger asChild>
            <button
              type="button"
              ref={trigger}
              className="qdu-launch"
              title={unread.length ? "轻单有新功能" : "查看功能更新"}
              aria-label={
                unread.length
                  ? "功能更新，" + unread.length + " 期未读"
                  : "功能更新"
              }
            >
              <Megaphone size={19} />
              {!!unread.length && <i className="qdu-dot" />}
            </button>
          </PopoverTrigger>
          {open && (
            <PopoverContent
              className="qdu qdu-pop"
              aria-label="轻单更新"
              align="end"
              alignOffset={-8}
              onCloseAutoFocus={(e) => {
                if (view === "locate") e.preventDefault();
              }}
            >
              <div className="qdu-top">
                {back ? (
                  <button
                    type="button"
                    className="qdu-icon"
                    aria-label="返回上一页"
                    onClick={() =>
                      setView(view === "detail" ? "archive" : "detail")
                    }
                  >
                    <ArrowLeft size={18} />
                  </button>
                ) : (
                  <Megaphone size={19} />
                )}
                <h2>
                  {view === "archive"
                    ? unreadOnly && unread.length
                      ? "你错过的更新"
                      : "全部更新"
                    : view === "choose"
                      ? "选择要查看的画布"
                      : view === "fallback"
                        ? "怎样使用"
                        : "轻单更新"}
                </h2>
                <CloseButton close={close} />
              </div>
              {(error || pending) && (
                <div className="qdu-status" role="status">
                  {pending ? "已读状态待同步" : "暂时无法获取最新内容"}
                  <button type="button" className="qdu-text" onClick={refresh}>
                    重试
                  </button>
                </div>
              )}
              {view === "loading" && !error && (
                <p className="qdu-body" role="status">
                  正在读取更新…
                </p>
              )}
              {view === "archive" && (
                <Archive
                  items={archive}
                  read={read}
                  open={(p) => detail(p, true)}
                  history={unreadOnly && history}
                />
              )}
              {view === "detail" && (
                <>
                  <div className="qdu-body">
                    <Stamp post={post} />
                    <h3>{post.title}</h3>
                    <Artwork target={post.target} />
                    <p>{post.description}</p>
                  </div>
                  <div className="qdu-bottom">
                    {history}
                    {cta("看看在哪")}
                  </div>
                </>
              )}
              {view === "choose" && (
                <div className="qdu-index">
                  <p>{guide.path}</p>
                  {rooms.map((room) => (
                    <button
                      type="button"
                      className="qdu-item"
                      key={room.id}
                      onClick={() => {
                        close();
                        onEnter(room.id, post.id);
                      }}
                    >
                      <span>{room.name}</span>
                      <ChevronRight size={16} />
                    </button>
                  ))}
                </div>
              )}
              {view === "fallback" && (
                <div className="qdu-body">
                  <h4>{guide.path}</h4>
                  <Artwork target={post.target} />
                  <p>
                    {rooms ? "先创建或加入一张画布。" : ""}
                    {guide.fallback}
                  </p>
                </div>
              )}
            </PopoverContent>
          )}
        </Popover>
        {!!hint && unread.length > 0 && !open && (
          <div className="qdu qdu-hint" role="status">
            <button type="button" onClick={inbox}>
              {hint}
              <ChevronRight size={15} />
            </button>
            <button
              aria-label="收起提示"
              type="button"
              onClick={() => setHint("")}
            >
              <X size={15} />
            </button>
          </div>
        )}
      </div>
      {view === "major" &&
        createPortal(
          <div
            className="qdu qdu-shade"
            onPointerDown={(e) => {
              if (e.target === e.currentTarget) close();
            }}
          >
            <DialogSurface
              className="qdu-major"
              aria-labelledby="web-update-title"
              onClose={close}
            >
              <CloseButton close={close} />
              <Artwork target={post.target} />
              <div className="qdu-description">
                <Stamp post={post} />
                <h2 id="web-update-title">{post.title}</h2>
                <p>{post.description}</p>
              </div>
              <div className="qdu-bottom">
                <button type="button" className="qdu-text" onClick={close}>
                  稍后再看
                </button>
                {guide && (
                  <button
                    type="button"
                    className="qdu-secondary"
                    onClick={acknowledge}
                  >
                    知道了
                  </button>
                )}
                {cta("看看入口")}
              </div>
            </DialogSurface>
          </div>,
          document.body,
        )}
      {view === "guide" && (
        <Guide
          anchor={anchor}
          guide={guide}
          close={close}
          back={() => detail(post)}
        />
      )}
    </>
  );
}
