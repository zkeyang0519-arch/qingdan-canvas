import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  Clapperboard,
  Copy,
  Ellipsis,
  MessageSquareQuote,
} from "lucide-react";
import { replyChartPlainText } from "../../shared/reply-chart.mjs";
import { annotationText } from "../../shared/agent/reply-annotation";
import { newAnnotation } from "./ReplyAnnotations.jsx";
import { sourceSelection } from "./reply-selection.js";
import "./reply-annotations.css";

export default function AnswerActions({
  text,
  source,
  onQuote,
  onFilm,
  disabled = false,
}) {
  const [feedback, setFeedback] = useState(""),
    [open, setOpen] = useState(false);
  const root = useRef(null),
    more = useRef(null),
    captured = useRef(null);
  useEffect(() => {
    setFeedback("");
    setOpen(false);
    captured.current = null;
  }, [text, source?.sourceId]);
  useEffect(() => {
    if (feedback !== "已复制") return;
    const timer = setTimeout(() => setFeedback(""), 1500);
    return () => clearTimeout(timer);
  }, [feedback]);
  useEffect(() => {
    if (!open) return;
    const doc = root.current.ownerDocument;
    const close = (e) => {
      if (!root.current?.contains(e.target)) setOpen(false);
    };
    doc.addEventListener("pointerdown", close);
    return () => doc.removeEventListener("pointerdown", close);
  }, [open]);
  if (!text?.trim()) return null;
  async function copy() {
    try {
      if (!navigator.clipboard?.writeText) throw Error();
      await navigator.clipboard.writeText(replyChartPlainText(text));
      setFeedback("已复制");
    } catch {
      setFeedback("复制失败，请选择正文复制。");
    }
    setOpen(false);
  }
  function selection() {
    const message = root.current?.closest(
      ".agent-chat-assistant,.agent-execution-result",
    );
    const selected = message?.querySelector(
      "[data-reply-source] .agent-chat-markdown",
    );
    if (!selected) return null;
    return sourceSelection(selected, annotationText(text));
  }
  function quote() {
    const range = selection() || captured.current;
    captured.current = null;
    if (range?.error) {
      setFeedback(range.error);
      return;
    }
    onQuote(newAnnotation(source.kind, source.sourceId, text, range));
    setOpen(false);
    setFeedback("");
  }
  return (
    <div
      className="agent-answer-actions qd-answer-actions"
      ref={root}
      data-open={open || undefined}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          setOpen(false);
          more.current?.focus();
        }
      }}
    >
      <button
        type="button"
        ref={more}
        className="qd-answer-more"
        title="更多消息操作"
        aria-label="更多消息操作"
        aria-expanded={open}
        onMouseDown={() => {
          captured.current = selection();
        }}
        onClick={() => setOpen(!open)}
      >
        <Ellipsis size={12} />
      </button>
      <div className="qd-answer-tools" role="group" aria-label="回答操作">
        <button
          type="button"
          onClick={copy}
          aria-label="复制回答"
          data-label={feedback === "已复制" ? "已复制" : "复制回答"}
        >
          {feedback === "已复制" ? <Check size={12} /> : <Copy size={12} />}
        </button>
        {onQuote && source && (
          <button
            type="button"
            onMouseDown={(e) => {
              if (e.button === 0) {
                captured.current =
                  selection() || (open ? captured.current : null);
                e.preventDefault();
              }
            }}
            onClick={quote}
            disabled={disabled}
            aria-label="引用回答"
            data-label="引用并批注"
          >
            <MessageSquareQuote size={12} />
          </button>
        )}
        {onFilm && (
          <button
            type="button"
            onClick={() => {
              onFilm(replyChartPlainText(text));
              setOpen(false);
            }}
            aria-label="带入短片制作"
            data-label="带入短片制作"
          >
            <Clapperboard size={12} />
          </button>
        )}
      </div>
      <span
        role="status"
        className={
          !feedback || feedback === "已复制"
            ? "agent-visually-hidden"
            : "qd-answer-error"
        }
      >
        {feedback}
      </span>
    </div>
  );
}
