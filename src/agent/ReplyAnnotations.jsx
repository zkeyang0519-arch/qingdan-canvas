import React, {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { MessageSquareQuote, Pencil, X } from "lucide-react";
import {
  annotationSchema,
  annotationText,
  annotationVersion,
} from "../../shared/agent/reply-annotation";
import {
  annotationRange,
  paragraphFor,
  sourceSelection,
} from "./reply-selection.js";
import WorkspaceDrawer from "./WorkspaceDrawer.jsx";

export const ReplyAnnotationContext = createContext(null);
const kindLabels = { message: "回答", execution: "执行结果", film: "制作版本" };
export const sourceKey = (ref) => ref.kind + ":" + ref.sourceId;
export function annotationWire(ref) {
  const { kind, sourceId, version, start, end, note } = ref;
  return {
    kind,
    sourceId,
    ...(ref.anchorId ? { anchorId: ref.anchorId } : {}),
    version,
    start,
    end,
    note,
  };
}
export const validAnnotationDraft = (items) =>
  Array.isArray(items) &&
  items.length <= 6 &&
  items.every(
    (r) =>
      r &&
      typeof r.id === "string" &&
      (r.preview === undefined ||
        (typeof r.preview === "string" && r.preview.length <= 100)) &&
      (r.whole === undefined || typeof r.whole === "boolean") &&
      annotationSchema.safeParse(annotationWire(r)).success,
  );
export function newAnnotation(kind, sourceId, content, selection) {
  const text = annotationText(content),
    start = selection?.start ?? 0,
    end = selection?.end ?? text.length;
  const id = crypto.randomUUID();
  return {
    kind,
    sourceId,
    version: annotationVersion(text),
    start,
    end,
    note: "",
    id,
    anchorId: id,
    preview: text.slice(start, Math.min(start + 100, end)),
    whole: start === 0 && end === text.length,
  };
}
function NoteEditor({ item, index, update, close }) {
  const field = useRef(null);
  useEffect(() => {
    field.current?.focus({ preventScroll: true });
  }, [item.id]);
  return (
    <div
      data-annotation-ui=""
      className="qd-reply-note-editor"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          close();
        }
      }}
    >
      <label>
        <span>批注 {index + 1}</span>
        <textarea
          ref={field}
          rows={2}
          maxLength={1000}
          aria-label={"编辑批注 " + (index + 1)}
          placeholder="写批注，或在下方输入框继续追问…"
          value={item.note}
          onChange={(e) => update(item.id, e.target.value)}
        />
      </label>
      <button type="button" onClick={close}>
        收起批注
      </button>
    </div>
  );
}
export function AnnotationBody({ text, source, children }) {
  const ctx = useContext(ReplyAnnotationContext);
  const wrap = useRef(null),
    [selection, setSelection] = useState(null),
    [host, setHost] = useState(null);
  const key = sourceKey(source),
    canonical = annotationText(text);
  const current = ctx?.items.find(
    (r) => r.id === ctx.editing && sourceKey(r) === key,
  );
  const jump = ctx?.located?.key === key ? ctx.located : null;
  useEffect(() => {
    if (!ctx?.active) return;
    const doc = wrap.current.ownerDocument;
    function read() {
      const el = wrap.current?.querySelector(".agent-chat-markdown");
      if (!el) return;
      const s = doc.getSelection();
      if (!s?.rangeCount || s.isCollapsed) {
        if (!wrap.current.contains(doc.activeElement)) setSelection(null);
        return;
      }
      if (!el.contains(s.anchorNode) && !el.contains(s.focusNode)) {
        setSelection(null);
        return;
      }
      const next = sourceSelection(el, canonical);
      setSelection(next);
    }
    doc.addEventListener("selectionchange", read);
    return () => doc.removeEventListener("selectionchange", read);
  }, [key, canonical, ctx?.active]);
  useLayoutEffect(() => {
    const el = wrap.current?.querySelector(".agent-chat-markdown");
    if (!el) return;
    const ref = current || jump?.ref || selection;
    if (!ref || ref.error) {
      setHost(null);
      return;
    }
    const whole = ref.start === 0 && ref.end === canonical.length;
    const range = annotationRange(el, canonical, ref);
    const anchor = whole ? null : paragraphFor(el, range);
    const slot = el.ownerDocument.createElement("div");
    slot.dataset.annotationUi = "";
    slot.className = "qd-annotation-slot";
    const cellOrRow =
      !whole && range?.endContainer.parentElement?.closest("li,td,th");
    if (cellOrRow && el.contains(cellOrRow)) cellOrRow.append(slot);
    else if (anchor) anchor.after(slot);
    else el.after(slot);
    setHost(slot);
    let restoreFocusTarget = () => {};
    if (jump && !current) {
      const origin = range?.startContainer.parentElement || el;
      const focusable = origin.closest(
        'a[href],button,input,select,textarea,summary,[tabindex],[contenteditable="true"]',
      );
      const target = focusable && el.contains(focusable) ? focusable : origin;
      if (!focusable || !el.contains(focusable)) {
        target.setAttribute("tabindex", "-1");
        restoreFocusTarget = () => {
          if (target.getAttribute("tabindex") === "-1")
            target.removeAttribute("tabindex");
          target.removeEventListener("blur", restoreFocusTarget);
        };
        target.addEventListener("blur", restoreFocusTarget, { once: true });
      }
      target.focus({ preventScroll: true });
      target.scrollIntoView?.({ block: "nearest" });
    }
    const view = el.ownerDocument.defaultView,
      css = view?.CSS?.highlights;
    const highlightName = "qingdan-annotation";
    if (range && (current || jump) && css && view.Highlight)
      css.set(highlightName, new view.Highlight(range));
    const emphasized =
      (current || jump) && (!css || !range) ? anchor || el : null;
    emphasized?.classList.add("qd-annotation-target");
    return () => {
      restoreFocusTarget();
      slot.remove();
      emphasized?.classList.remove("qd-annotation-target");
      if (css && range && (current || jump)) css.delete(highlightName);
    };
  }, [
    key,
    canonical,
    current?.id,
    jump,
    selection?.start,
    selection?.end,
    selection?.error,
  ]);
  function select() {
    if (selection?.error) {
      ctx.report(selection.error);
      return;
    }
    ctx.add(newAnnotation(source.kind, source.sourceId, text, selection));
    setSelection(null);
    window.getSelection()?.removeAllRanges();
  }
  return (
    <div data-reply-source={key} className="qd-annotation-body" ref={wrap}>
      {children}
      {selection?.error &&
        wrap.current?.contains(
          wrap.current.ownerDocument.getSelection()?.anchorNode,
        ) && (
          <small data-annotation-ui="" role="status">
            {selection.error}
          </small>
        )}
      {host &&
        current &&
        createPortal(
          <NoteEditor
            item={current}
            index={ctx.items.indexOf(current)}
            update={ctx.update}
            close={ctx.closeEditor}
          />,
          host,
        )}
      {host &&
        !current &&
        !jump &&
        selection &&
        !selection.error &&
        createPortal(
          <button
            className="qd-selection-annotation"
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={select}
          >
            <MessageSquareQuote size={12} />
            批注
          </button>,
          host,
        )}
    </div>
  );
}
export function ReferenceChips({
  items,
  sent = false,
  onOpen,
  onEdit,
  onRemove,
}) {
  if (!items?.length) return null;
  return (
    <ol
      aria-label={sent ? "这条消息的引用" : "待发送引用"}
      className="qd-reference-chips"
    >
      {items.map((r, i) => (
        <li key={r.id || i}>
          <button
            type="button"
            className="qd-reference-jump"
            onClick={(e) => onOpen(r, e.currentTarget)}
            title="回到引用原文"
          >
            <span>[{i + 1}]</span> {r.preview || kindLabels[r.kind]}
            {r.whole ? " · 整条" : ""}
          </button>
          {sent && r.note && (
            <span className="qd-reference-note">{r.note}</span>
          )}
          {!sent && (
            <>
              <button
                type="button"
                aria-label={"编辑批注 " + (i + 1)}
                onClick={(e) => onEdit(r, e.currentTarget)}
              >
                <Pencil size={12} />
              </button>
              <button
                type="button"
                aria-label={"移除引用 " + (i + 1)}
                onClick={() => onRemove(r.id)}
              >
                <X size={12} />
              </button>
            </>
          )}
        </li>
      ))}
    </ol>
  );
}
export function AnnotationPreview({ view, ctx, onClose, onFilm }) {
  if (!view) return null;
  const { ref, text, error, loading, filmId } = view;
  const item = ctx.items.find((r) => r.id === ctx.editing && r.id === ref.id);
  return (
    <WorkspaceDrawer title="引用原文" onClose={onClose}>
      {loading ? (
        <p role="status">正在核对来源…</p>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : (
        <>
          <div className="qd-reference-source" tabIndex={-1}>
            {text.slice(0, ref.start)}
            <mark ref={(el) => el?.scrollIntoView?.({ block: "nearest" })}>
              {text.slice(ref.start, ref.end)}
            </mark>
            {text.slice(ref.end)}
          </div>
          {item && (
            <NoteEditor
              item={item}
              index={ctx.items.indexOf(item)}
              update={ctx.update}
              close={onClose}
            />
          )}
          {filmId && onFilm && (
            <button type="button" onClick={() => onFilm(filmId, ref.sourceId)}>
              查看此制作版本
            </button>
          )}
        </>
      )}
    </WorkspaceDrawer>
  );
}
