import React, { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Copy,
  ClipboardPaste,
  Trash2,
  ListPlus,
  Outdent,
  BarChart3,
  NotebookPen,
  MessageSquarePlus,
  AlarmClockPlus,
} from "lucide-react";
import { blockText, objectText } from "./model.js";
import { liftPageTask, panePages, writablePage } from "./arranged-model.js";
import ContextMenu from "./ContextMenu.jsx";
import { Modal } from "./Panels.jsx";
import { useTodoTools } from "./TodoTools.jsx";

const isEditor = (target) =>
  target.closest("input,textarea,[contenteditable=true]");
const taskText = (task) =>
  task ? (task.article ? objectText(task.note) : blockText(task.block)) : "";

export default function useArrangedClipboard({
  workspace,
  boardId,
  libraryKey,
  selected,
  blocked,
  beforeAction,
  onAddChild,
  onAssess,
  allowReview,
  onAskAssistant,
  onToast,
  pasteText,
}) {
  const tools = useTodoTools();
  const [menu, setMenu] = useState(null);
  const [manualCopy, setManualCopy] = useState(null);
  const epoch = useRef(0);
  const live = useRef(null);
  const resolved = panePages(workspace.state, boardId);
  const writable = !!writablePage(workspace.state, boardId, resolved.page?.id);
  live.current = {
    workspace,
    boardId,
    selected,
    blocked,
    beforeAction,
    onToast,
    pasteText,
  };
  const close = useCallback(() => {
    setMenu(null);
    setManualCopy(null);
  }, []);

  // A read authorized in one destination must never land in a later one,
  // including an A -> B -> A navigation while the browser prompt is open.
  useLayoutEffect(() => {
    epoch.current++;
    close();
    return () => {
      epoch.current++;
    };
  }, [
    workspace.current,
    libraryKey,
    boardId,
    resolved.page?.id,
    resolved.view,
    workspace.readOnly,
    writable,
    blocked,
    close,
  ]);

  const currentPage = () =>
    panePages(live.current.workspace.current.current, live.current.boardId)
      .page;
  const valid = (target) =>
    target.epoch === epoch.current && currentPage()?.id === target.pageId;
  const canWrite = (target) =>
    valid(target) &&
    !live.current.blocked &&
    !live.current.workspace.readOnly &&
    !!writablePage(
      live.current.workspace.current.current,
      live.current.boardId,
      target.pageId,
    );
  const currentTask = (target) =>
    valid(target)
      ? currentPage()?.tasks.find((task) => task.key === target.taskId)
      : null;

  const copy = async (target) => {
    const text = taskText(currentTask(target));
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      if (valid(target)) live.current.onToast("已复制待办文字");
    } catch {
      if (valid(target)) setManualCopy(text);
    }
  };
  const paste = async (target) => {
    if (!canWrite(target)) return;
    try {
      const text = await navigator.clipboard.readText();
      if (canWrite(target)) live.current.pasteText(text, "", target.pageId);
    } catch {
      if (!canWrite(target)) return;
      target.returnFocus?.focus({ preventScroll: true });
      live.current.onToast("请按 Ctrl / ⌘ + V 粘贴到当前清单。");
    }
  };
  const onContextMenu = (event) => {
    if (event.defaultPrevented || isEditor(event.target)) return;
    const pane = event.target.closest("[data-pane]");
    if (!pane || resolved.view !== "list" || blocked) return;
    event.preventDefault();
    event.stopPropagation();
    const pageId = currentPage()?.id;
    if (!pageId) return;
    const target = {
      pageId,
      taskId: event.target.closest("[data-task-id]")?.dataset.taskId,
      anchor: { x: event.clientX, y: event.clientY },
      returnFocus: pane.querySelector(".todo-panel-body"),
    };
    beforeAction(() => setMenu({ ...target, epoch: epoch.current }));
  };
  const onCopy = (event) => {
    if (
      event.defaultPrevented ||
      isEditor(event.target) ||
      !getSelection()?.isCollapsed
    )
      return;
    const page = currentPage();
    const text = page?.tasks
      .filter((task) => selected.keys.includes(task.key))
      .map(taskText)
      .join("\n");
    if (!text || !event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
  };

  const task = menu?.taskId ? currentTask(menu) : null;
  const cannotEdit =
    !task || task.locked || workspace.readOnly || blocked || !writable;
  const items = menu?.taskId
    ? [
        {
          label: "添加子待办",
          icon: <ListPlus size={15} />,
          disabled: cannotEdit,
          action: () => {
            const parent = currentTask(menu);
            if (parent && !parent.locked && canWrite(menu)) onAddChild(parent);
          },
        },
        ...(task?.parentKey
          ? [
              {
                label: "移为独立待办",
                icon: <Outdent size={15} />,
                disabled: cannotEdit,
                action: () => {
                  if (!canWrite(menu) || !currentTask(menu)) return;
                  workspace.update((state) =>
                    liftPageTask(state, boardId, menu.pageId, menu.taskId),
                  );
                },
              },
            ]
          : []),
        ...(onAskAssistant && task
          ? [
              {
                label: "交给助手",
                icon: <MessageSquarePlus size={15} />,
                action: () => {
                  const current = currentTask(menu);
                  if (current) onAskAssistant(current);
                },
              },
              ...(!task.block.done ? [{
                label: "让助手跟进",
                icon: <AlarmClockPlus size={15} />,
                action: () => {
                  const current = currentTask(menu);
                  if (current && !current.block.done) onAskAssistant(current, true);
                },
              }] : []),
            ]
          : []),
        ...(onAssess && task
          ? [
              {
                label: "任务评估",
                icon: <BarChart3 size={15} />,
                action: () => {
                  const current = currentTask(menu);
                  if (current) onAssess(current);
                },
              },
            ]
          : []),
        ...(onAssess && allowReview && task?.block.done
          ? [
              {
                label: "补充复盘",
                icon: <NotebookPen size={15} />,
                action: () => {
                  const current = currentTask(menu);
                  if (current?.block.done) onAssess(current, true);
                },
              },
            ]
          : []),
        {
          label: "复制文字",
          icon: <Copy size={15} />,
          disabled: !taskText(task),
          action: () => {
            void copy(menu);
          },
        },
        {
          label: "删除",
          icon: <Trash2 size={15} />,
          danger: true,
          disabled: cannotEdit,
          action: () => {
            const current = currentTask(menu);
            if (current)
              tools?.remove(current.note.id, current.key, live.current.blocked);
          },
        },
      ]
    : [
        {
          label: "粘贴为待办",
          icon: <ClipboardPaste size={15} />,
          disabled: !menu || !canWrite(menu),
          action: () => {
            void paste(menu);
          },
        },
      ];
  const overlay = (
    <>
      {menu &&
        createPortal(
          <ContextMenu
            anchor={menu.anchor}
            items={items}
            onClose={close}
            returnFocus={menu.returnFocus}
            label="待办剪贴板操作"
          />,
          document.body,
        )}
      {manualCopy !== null &&
        createPortal(
          <Modal title="复制待办文字" onClose={close}>
            <p>
              浏览器未允许直接复制。请选中下方文字，右键复制或按 Ctrl / ⌘ + C。
            </p>
            <textarea
              className="text-field"
              aria-label="待办文字（手动复制）"
              readOnly
              rows={8}
              value={manualCopy}
              onFocus={(event) => event.currentTarget.select()}
              style={{ width: "100%", resize: "vertical" }}
            />
          </Modal>,
          document.body,
        )}
    </>
  );
  return {
    onContextMenu,
    onCopy,
    overlay,
    close,
    isOpen: !!menu || manualCopy !== null,
  };
}
