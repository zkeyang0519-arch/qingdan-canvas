import React, {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowLeft,
  StickyNote,
  ListChecks,
  ImagePlus,
  Frame,
  Undo2,
  Redo2,
  Maximize,
  Share2,
  Check,
  Search,
  X,
  Trash2,
  Copy,
  LockKeyhole,
  Unlock,
  HelpCircle,
  Type,
  Palette,
  Link2,
  Folder,
  ArrowUpFromLine,
  ArrowDownToLine,
  Columns2,
  Pencil,
} from "lucide-react";
import DesktopLaunchButton from "./desktop/DesktopLaunchButton.jsx";
import WorkspaceAgentDock from "./agent/WorkspaceAgentDock.jsx";
import { AppearanceButton, AppearanceSurface } from "./ui/Appearance.jsx";
import Canvas from "./canvas/Canvas.jsx";
import ArrangedWorkspace from "./canvas/ArrangedWorkspace.jsx";
import {
  setSurface,
  choosePanePage,
  createChecklistPage,
  addArrangedTodos,
  panePages,
  deletePageTasks,
} from "./canvas/arranged-model.js";
import ContextMenu from "./canvas/ContextMenu.jsx";
import { TodoToolsProvider } from "./canvas/TodoTools.jsx";
import { TaskAuthorsProvider } from "./canvas/TaskAuthors.jsx";
import UserAvatar from "./UserAvatar.jsx";
import RoomNameDialog from "./RoomNameDialog.jsx";
import OpeningPreparation from "./opening/OpeningPreparation.jsx";
import { APP_PATH } from "./navigation.js";
import {
  CollectionPanel,
  SearchPanel,
  HelpPanel,
  TrashPanel,
  DialogSurface,
  Modal,
} from "./canvas/Panels.jsx";
import {
  createInspirationBoard,
  patchObjects,
  deleteObjects,
  takeOutObject,
  deleteCollectedObjects,
  getView,
  restoreTrash,
  objectLabel,
} from "./canvas/model.js";
import { primaryCollection } from "./canvas/collectionDock.js";
import {
  ancestors,
  effectivelyLocked,
  placeBoardObjects,
} from "./canvas/layout.js";
import {
  buildCanvasMenu,
  applyCanvasMenuAction,
  groupTargets,
  noteColors,
} from "./canvas/context-menu.js";
import { fitView, screenToWorld } from "./canvas/geometry.js";
import { exportArchive, downloadBlob } from "./canvas/backup.js";
import { useRoomWorkspace } from "./sync/useRoomWorkspace.js";
import { api, inviteLink } from "./api.js";
import WebUpdates from "./ui/WebUpdates.jsx";
import WorkspaceMore from "./ui/WorkspaceMore.jsx";
import { todoPages } from "./canvas/todoPages.js";
import PendingBatchNotice, {
  useObservedBatchTarget,
} from "./agent/PendingBatchNotice.jsx";
const AgentWorkspace = lazy(() => import("./agent/AgentWorkspace.jsx"));

const contextIcons = {
  "new-note": StickyNote,
  "new-checklist": ListChecks,
  paste: Copy,
  image: ImagePlus,
  fit: Maximize,
  help: HelpCircle,
  edit: Type,
  convert: ListChecks,
  reference: Link2,
  backlinks: Link2,
  colors: Palette,
  rename: Type,
  duplicate: Copy,
  group: Frame,
  join: Folder,
  detach: ArrowUpFromLine,
  front: ArrowUpFromLine,
  back: ArrowDownToLine,
  lock: LockKeyhole,
  unlock: Unlock,
  delete: Trash2,
  dissolve: Trash2,
};

export default function CanvasWorkspace({
  room,
  user,
  initialInvite,
  updateGuide,
  onLeave,
  onRoomRenamed,
  onCreateRoom,
  agentEnabled = false,
  webAgent = false,
}) {
  const workspace = useRoomWorkspace(room, user);
  const { state, update, readOnly } = workspace;
  const [observedBatch, setObservedBatch, observedBatchStorage] =
    useObservedBatchTarget(user.id, room.id);
  const [agentStartAtBatch, setAgentStartAtBatch] = useState(false);
  const [agentPanel, setAgentPanel] = useState(null);
  const [agentAnchor, setAgentAnchor] = useState(null);
  const switchPointer = useRef(null);
  const [assistantTarget, setAssistantTarget] = useState(null);
  const [selection, setSelection] = useState([]),
    [editing, setEditing] = useState(null);
  const [context, setContext] = useState(null),
    [panel, setPanel] = useState(null),
    [collection, setCollection] = useState(null);
  const [toast, setToast] = useState(null),
    [share, setShare] = useState(
      () =>
        initialInvite ||
        sessionStorage.getItem(`qingdan.invite.${user.id}/${room.id}`) ||
        "",
    );
  const [sharing, setSharing] = useState(false),
    [imagePreview, setImagePreview] = useState(null);
  const [shareError, setShareError] = useState("");
  const [shareMessage, setShareMessage] = useState("");
  const [exporting, setExporting] = useState(false);
  const [located, setLocated] = useState(null);
  const locationTimer = useRef(null);
  const exportingRef = useRef(false);
  const inviteRequest = useRef(0);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const inviteBusy = useRef(false);
  const [reference, setReference] = useState(null);
  const [menuDialog, setMenuDialog] = useState(null),
    [nameDraft, setNameDraft] = useState("");
  const canvas = useRef(null),
    collectionAnchor = useRef(null),
    imageInput = useRef(null),
    imagePoint = useRef(null),
    toastTimer = useRef(null);
  const composing = useRef(false),
    pendingMode = useRef(null);
  const showToast = useCallback((text, action) => {
    clearTimeout(toastTimer.current);
    setToast({ text, action });
    toastTimer.current = setTimeout(() => setToast(null), action ? 8000 : 4000);
  }, []);
  useEffect(
    () => () => {
      clearTimeout(toastTimer.current);
      clearTimeout(locationTimer.current);
      inviteRequest.current++;
    },
    [],
  );
  const markLocated = (id) => {
    clearTimeout(locationTimer.current);
    setLocated(id);
    locationTimer.current = setTimeout(() => setLocated(null), 2000);
  };
  const exitEdit = useCallback(() => {
    setEditing(null);
    workspace.end();
  }, [workspace.end]);
  const view = state ? getView(state, room.id) : {};
  const legacyAgent = view.surface === "agent";
  const arranged = view.surface === "arranged" || legacyAgent;
  const visibleAgent = legacyAgent ? "workspace" : agentPanel;
  const agentMode = visibleAgent === "workspace";
  const dockPages = useMemo(() => {
    if (!agentEnabled || !visibleAgent || !state) return null;
    // Both entry points share the current project's draft, history and task targets.
    return panePages(state, room.id);
  }, [agentEnabled, visibleAgent, state, room.id]);
  const closeAgent = useCallback(() => {
    setAgentPanel(null);
    setAssistantTarget(null);
    if (legacyAgent)
      update((s) => setSurface(s, room.id, "arranged"), {
        record: false,
        navigation: true,
      });
  }, [legacyAgent, update, room.id]);
  const switchSurface = (surface, { showBatch = false } = {}) => {
    if (composing.current) {
      pendingMode.current = { surface, showBatch };
      return;
    }
    const apply = () => {
      document.activeElement?.blur();
      exitEdit();
      canvas.current?.cancelImports?.();
      setSelection([]);
      setContext(null);
      setCollection(null);
      setMenuDialog(null);
      setAgentStartAtBatch(surface === "agent" && showBatch);
      if (surface === "agent") {
        setAgentPanel("workspace");
        return;
      }
      setAgentPanel(null);
      update((s) => setSurface(s, room.id, surface), {
        record: false,
        navigation: true,
      });
    };
    if (arranged) canvas.current?.beforeNavigate(apply);
    else apply();
  };
  const createAgentProject = (title) => {
    if (readOnly || !title?.trim()) return null;
    let createdId = null;
    update((current) => {
      const next = createChecklistPage(current, room.id, title);
      if (next !== current) createdId = next.objects.at(-1)?.id;
      return next;
    });
    return workspace.current.current?.objects.some(
      (object) => object.id === createdId,
    )
      ? createdId
      : null;
  };
  const addAgentTodo = (pageId, text) => {
    return addArrangedTodos(workspace, room.id, pageId, [{ title: text }]);
  };
  const deleteAgentTodo = (pageId, { noteId, taskId }) => {
    if (readOnly) return false;
    const before = workspace.current.current;
    update((current) => {
      const page = todoPages(current, room.id).find(
        (item) => item.id === pageId,
      );
      if (
        !page?.tasks.some(
          (task) => task.note.id === noteId && task.key === taskId,
        )
      )
        return current;
      return deletePageTasks(current, room.id, pageId, [taskId]);
    });
    const batch = workspace.current.current?.trash.find(
      (item) => !before.trash.some((previous) => previous.id === item.id),
    );
    if (!batch) return false;
    showToast("待办及备注已移入回收站", {
      label: "撤销",
      run: () => {
        update((current) => restoreTrash(current, batch.id));
        if (
          workspace.current.current.trash.some((item) => item.id === batch.id)
        )
          showToast("内容仍在回收站，请解锁原清单后恢复。");
        else setToast(null);
      },
    });
    return true;
  };
  const setAgentTodoDone = (pageId, taskRef, done) => {
    if (readOnly || typeof done !== "boolean") return false;
    const findTask = (current) =>
      current &&
      todoPages(current, room.id)
        .find((page) => page.id === pageId)
        ?.tasks.find(
          (item) =>
            item.note.id === taskRef.noteId && item.key === taskRef.taskId,
        );
    const task = findTask(workspace.current.current);
    if (!task || task.note.noteKind === "text" || task.locked) return false;
    if (task.block.done !== done)
      workspace.toggleBlock(taskRef.noteId, taskRef.taskId);
    const saved = findTask(workspace.current.current);
    return !!saved && !saved.locked && saved.block.done === done;
  };
  const reopenAgentTodo = (pageId, taskRef) =>
    setAgentTodoDone(pageId, taskRef, false);
  const onView = (next) =>
    update(
      (s) => ({
        ...s,
        preferences: {
          ...s.preferences,
          views: { ...s.preferences.views, [room.id]: next },
        },
      }),
      { record: false, navigation: true },
    );
  const add = (kind, point, frameId) => {
    if (readOnly) return;
    exitEdit();
    if (kind === "image") {
      imagePoint.current = point;
      imageInput.current.click();
      return;
    }
    if (kind === "text" || kind === "checklist")
      canvas.current?.addNote(kind, point, frameId);
    else if (kind === "frame") {
      const size = canvas.current?.getSize() || {
        width: innerWidth,
        height: innerHeight - 64,
      };
      const center = screenToWorld(
        { x: size.width / 2, y: size.height / 2 },
        view,
      );
      const object = createInspirationBoard(room.id);
      object.x = point?.x ?? center.x - object.width / 2;
      object.y = point?.y ?? center.y - object.height / 2;
      update((s) =>
        placeBoardObjects({ ...s, objects: [...s.objects, object] }, [
          object.id,
        ]),
      );
      const placed = workspace.current.current.objects.find(
        (o) => o.id === object.id,
      );
      if (!placed) return;
      const scale = Math.max(
        0.1,
        Math.min(
          view.scale,
          (size.width - 128) / placed.width,
          (size.height - 100) / placed.height,
        ),
      );
      onView({
        ...view,
        scale,
        x: size.width / 2 - (placed.x + placed.width / 2) * scale,
        y: size.height / 2 - (placed.y + placed.height / 2) * scale,
      });
      setSelection([object.id]);
      markLocated(object.id);
    }
  };
  const fit = () =>
    onView(
      fitView(
        state.objects.filter((o) => !o.parentId),
        innerWidth,
        innerHeight - 64,
        view,
      ),
    );
  const remove = () => {
    if (arranged) {
      canvas.current?.removeSelected();
      return;
    }
    exitEdit();
    const before = workspace.current.current;
    update((s) =>
      deleteObjects(
        s,
        selection.filter((id) => id !== `${room.id}-root`),
      ),
    );
    setSelection([]);
    const batch = workspace.current.current.trash.find(
      (item) => !before.trash.some((previous) => previous.id === item.id),
    );
    if (batch)
      showToast("已移入本机回收站", {
        label: "撤销",
        run: () => restoreFromTrash(batch.id),
      });
  };
  const restoreFromTrash = (id) => {
    if (!workspace.current.current.trash.some((item) => item.id === id)) return;
    update((s) => restoreTrash(s, id));
    showToast(
      workspace.current.current.trash.some((entry) => entry.id === id)
        ? "暂时无法恢复，请检查原清单是否已锁定。"
        : "已从回收站恢复",
    );
  };
  const locate = (id) => {
    const object = workspace.current.current.objects.find((o) => o.id === id);
    if (!object) return;
    closeAgent();
    markLocated(id);
    setPanel(null);
    const parents = ancestors(workspace.current.current.objects, id);
    const enclosingCollection = parents.find((o) => o.type === "collection");
    if (enclosingCollection) {
      setCollection(enclosingCollection.id);
      return;
    }
    if (arranged) {
      canvas.current?.scrollTo(id);
      return;
    }
    const collapsed = parents.filter((o) => o.type === "frame" && o.collapsed);
    if (collapsed.length)
      update((s) =>
        patchObjects(
          s,
          Object.fromEntries(
            collapsed.map((o) => [o.id, { collapsed: false }]),
          ),
        ),
      );
    const size = canvas.current?.getSize() || {
      width: innerWidth,
      height: innerHeight - 64,
    };
    onView({
      ...view,
      x: size.width / 2 - (object.x + object.width / 2) * view.scale,
      y: size.height / 2 - (object.y + object.height / 2) * view.scale,
    });
    setSelection([id]);
  };
  const backup = async () => {
    if (exportingRef.current) return;
    exportingRef.current = true;
    setExporting(true);
    try {
      const bytes = await exportArchive(
        workspace.current.current,
        workspace.assets,
      );
      downloadBlob(
        new Blob([bytes], { type: "application/zip" }),
        `${room.name}.qingdan`,
      );
      showToast("已导出包含图片的画布备份");
      return true;
    } catch (err) {
      showToast(err.message);
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  };
  const pickReference = (noteId, blockId) => {
    exitEdit();
    setReference({ noteId, blockId });
    setPanel("reference");
  };
  const insertReference = (target) => {
    const note = workspace.current.current.objects.find(
      (o) => o.id === reference.noteId,
    );
    if (!note || effectivelyLocked(workspace.current.current.objects, note.id))
      return;
    const blocks = note.blocks.map((block) => {
      if (block.id !== reference.blockId) return block;
      const runs = block.runs.map((run) => ({ ...run }));
      if (runs.at(-1)?.type === "text")
        runs.at(-1).text = runs.at(-1).text.replace(/\[$/, "");
      runs.push({
        type: "ref",
        targetId: target.id,
        label: objectLabel(target),
      });
      return { ...block, runs };
    });
    update((s) => patchObjects(s, { [note.id]: { blocks } }));
    setPanel(null);
    setReference(null);
  };
  const applyMenuAction = (action) => {
    exitEdit();
    const before = workspace.current.current;
    const previousIds = new Set(before.objects.map((o) => o.id));
    update((s) =>
      applyCanvasMenuAction(s, action, { boardId: room.id, readOnly }),
    );
    const objects = workspace.current.current.objects;
    if (["duplicate", "group"].includes(action.id)) {
      const created = objects
        .filter((o) => !previousIds.has(o.id))
        .map((o) => o.id);
      if (created.length) {
        setSelection(created);
        markLocated(created[0]);
      }
    } else if (action.id === "delete") {
      canvas.current?.animateCollection(before, workspace.current.current);
      setSelection([]);
    } else if (
      [
        "lock",
        "unlock",
        "front",
        "back",
        "rename",
        "convert",
        "colors",
      ].includes(action.id)
    ) {
      if (workspace.current.current !== before)
        markLocated(action.target.objectId);
    } else if (action.id === "dissolve") {
      setSelection((previous) =>
        previous.filter((id) => objects.some((o) => o.id === id)),
      );
    }
  };
  const pasteAt = async (point) => {
    try {
      canvas.current?.pasteText(
        await navigator.clipboard.readText(),
        "",
        point,
      );
    } catch {
      showToast("请按 Ctrl / ⌘ + V 粘贴到画布。");
    }
  };
  const runContextAction = (action) => {
    if (action.disabled) return;
    exitEdit();
    const object = workspace.current.current.objects.find(
      (o) => o.id === action.target.objectId,
    );
    const point = action.target.point;
    switch (action.id) {
      case "new-note":
        return add(
          "text",
          point,
          object?.type === "frame" ? object.id : undefined,
        );
      case "new-checklist":
        return add(
          "checklist",
          point,
          object?.type === "frame" ? object.id : undefined,
        );
      case "image":
        return add("image", point);
      case "paste":
        return void pasteAt(point);
      case "fit":
        return fit();
      case "help":
        return setPanel("help");
      case "edit":
        if (
          !object ||
          effectivelyLocked(workspace.current.current.objects, object.id)
        )
          return;
        setSelection([object.id]);
        workspace.begin();
        return setEditing({ noteId: object.id, blockId: object.blocks[0]?.id });
      case "reference":
        return pickReference(object.id, object.blocks[0]?.id);
      case "backlinks":
        setReference({ targetId: object.id });
        return setPanel("backlinks");
      case "rename":
        setNameDraft(object?.title || "");
        setMenuDialog(action);
        return;
      case "colors":
      case "join":
        return setMenuDialog(action);
      default:
        return applyMenuAction(action);
    }
  };
  const runHistory = (direction) => {
    if (workspace[direction]())
      showToast(direction === "undo" ? "已撤销上一步" : "已重做上一步");
  };
  useEffect(() => {
    const key = (event) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.target.closest?.(
          'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="dialog"],[role="menu"]',
        ) ||
        imagePreview
      )
        return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPanel("search");
        return;
      }
      if (
        agentMode ||
        panel ||
        menuDialog ||
        context ||
        readOnly ||
        canvas.current?.isBlocked?.()
      )
        return;
      if (
        arranged &&
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "a"
      ) {
        event.preventDefault();
        canvas.current?.selectAll();
        return;
      }
      if (
        !event.ctrlKey &&
        !event.metaKey &&
        event.target.closest("button,[role=option]")
      )
        return;
      const command = event.ctrlKey || event.metaKey;
      const letter = event.key.toLowerCase();
      if (
        command &&
        !event.altKey &&
        (letter === "z" || (event.ctrlKey && !event.metaKey && letter === "y"))
      ) {
        event.preventDefault();
        exitEdit();
        runHistory(letter === "y" || event.shiftKey ? "redo" : "undo");
      } else if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "d"
      ) {
        event.preventDefault();
        exitEdit();
        if (arranged) canvas.current?.duplicateSelected();
        else
          applyMenuAction({
            id: "duplicate",
            target: { ids: selection, objectId: selection[0] },
          });
      } else if (
        event.key.toLowerCase() === "n" &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        event.preventDefault();
        add("text");
      } else if (event.key === "Enter" && arranged) {
        event.preventDefault();
        canvas.current?.editSelected();
      } else if (event.key === "Enter" && selection.length === 1) {
        const note = state.objects.find((o) => o.id === selection[0]);
        if (
          note?.type === "note" &&
          !effectivelyLocked(state.objects, note.id)
        ) {
          workspace.begin();
          setEditing({ noteId: note.id, blockId: note.blocks[0]?.id });
        }
      } else if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        remove();
      } else if (event.key === "Escape") {
        exitEdit();
        setSelection([]);
        canvas.current?.clearSelection?.();
        setCollection(null);
      }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  });
  const shareNow = async (rotate = false) => {
    setPanel("share");
    if (inviteBusy.current) return false;
    if (share && !rotate) return true;
    const request = ++inviteRequest.current;
    inviteBusy.current = true;
    setSharing(true);
    setShareError("");
    setShareMessage("");
    try {
      const result = await api(`/api/rooms/${room.id}/invite`, {
        method: "POST",
        body: {},
      });
      if (request !== inviteRequest.current) return;
      setShare(inviteLink(room.id, result.invite));
      setShareMessage(
        rotate && share ? "已生成新链接，旧链接已失效。" : "邀请链接已准备好。",
      );
      return true;
    } catch (err) {
      if (request === inviteRequest.current)
        setShareError(err.message || "无法生成邀请链接，请重试。");
    } finally {
      if (request === inviteRequest.current) {
        inviteBusy.current = false;
        setSharing(false);
      }
    }
  };
  const openProject = (id) => {
    const current = workspace.current.current;
    const project = panePages(current, room.id).pages.find((p) => p.id === id);
    if (!project) return false;
    if (arranged) {
      canvas.current?.switchProject?.(id);
    } else {
      const size = canvas.current?.getSize();
      const objects = project.group ? [project.group] : project.objects;
      if (size && objects.length)
        onView(
          fitView(objects, size.width, size.height, getView(current, room.id)),
        );
      update((s) => choosePanePage(s, room.id, "left", id), {
        record: false,
        navigation: true,
      });
      setSelection(project.group ? [id] : []);
      if (project.group) markLocated(id);
    }
    return panePages(workspace.current.current, room.id).page?.id === id;
  };
  const copyShare = async () => {
    if (!share || inviteBusy.current || shareError) return;
    const request = inviteRequest.current;
    try {
      await navigator.clipboard.writeText(share);
      if (request === inviteRequest.current) setShareMessage("邀请链接已复制");
    } catch {
      if (request === inviteRequest.current)
        setShareMessage("请选中邀请链接并复制");
    }
  };
  useEffect(() => {
    if (share)
      sessionStorage.setItem(`qingdan.invite.${user.id}/${room.id}`, share);
  }, [user.id, room.id, share]);
  const preparationError =
    workspace.error ||
    (workspace.status === "offline" ? "画布连接暂时中断，请重试。" : "");
  const preparationStatus = workspace.startupReady
    ? "ready"
    : preparationError
      ? "error"
      : "loading";
  if (!state)
    return (
      <div className="loading-screen">
        <OpeningPreparation
          status={preparationStatus}
          error={preparationError}
        />
        <span className="brand-mark" />
        <p role={workspace.error ? "alert" : "status"}>
          {workspace.error || "正在打开画布…"}
        </p>
        <button onClick={onLeave}>返回画布列表</button>
      </div>
    );
  const container = state.objects.find((o) => o.id === collection);
  const label = {
    loading: "连接中",
    saved: "已同步",
    saving: "同步中",
    uploading: "图片上传中",
    offline: "离线 · 保留草稿",
    conflict: "需要处理冲突",
    error: "尚未同步",
  }[workspace.status];
  const members = [
    ...new Map(workspace.members.map((m) => [m.userId, m])).values(),
  ];
  return (
    <TaskAuthorsProvider
      user={user}
      roomId={room.id}
      members={members}
      profiles={workspace.profiles}
    >
      <OpeningPreparation
        status={preparationStatus}
        error={workspace.startupReady ? "" : preparationError}
      />
      <TodoToolsProvider
        workspace={workspace}
        scope={`${room.id}:${agentMode ? "agent" : arranged ? "arranged" : "canvas"}`}
        beforeAction={exitEdit}
        onToast={showToast}
      >
        <AppearanceSurface
          account={user.id}
          open={panel === "appearance"}
          onClose={() => setPanel(null)}
          className={`app-shell cloud-canvas${arranged ? " arranged-mode" : " canvas-mode"}`}
          onCompositionStartCapture={() => {
            composing.current = true;
          }}
          onCompositionEndCapture={() => {
            composing.current = false;
            queueMicrotask(() => {
              const pending = pendingMode.current;
              pendingMode.current = null;
              if (pending)
                switchSurface(pending.surface, {
                  showBatch: pending.showBatch,
                });
            });
          }}
        >
          <nav className="topbar" aria-label="画布导航">
            <div className="ar-leading">
              <div className="nav-start">
                <button
                  className="icon-button"
                  title="所有画布"
                  aria-label="返回画布列表"
                  onClick={onLeave}
                >
                  <ArrowLeft size={19} />
                </button>
                <a
                  className="brand"
                  href={APP_PATH}
                  onClick={(e) => {
                    e.preventDefault();
                    onLeave();
                  }}
                >
                  <span className="brand-mark" />
                  <span>轻单</span>
                </a>
                <span className="nav-divider" />
                <span className="board-title">{room.name}</span>
                {room.role === "owner" && (
                  <button
                    className="icon-button project-rename-button"
                    aria-label={`修改项目名称：${room.name}`}
                    title="修改项目名称"
                    aria-haspopup="dialog"
                    onClick={() => {
                      exitEdit();
                      setPanel("rename-project");
                    }}
                  >
                    <Pencil size={15} />
                  </button>
                )}
                <span
                  className={`sync-indicator ${workspace.status}`}
                  role="status"
                  aria-atomic="true"
                  title={
                    workspace.status === "offline"
                      ? "当前修改保留在本机，重新连接后继续同步"
                      : label
                  }
                >
                  <span className="status-dot" />
                  {label}
                </span>
              </div>
              <div
                className="view-mode-switch"
                role="group"
                aria-label="工作区视图"
                onClickCapture={(event) => {
                  switchPointer.current = event.detail
                    ? { x: event.clientX, y: event.clientY }
                    : null;
                }}
              >
                <button
                  aria-pressed={!arranged}
                  onClick={() => switchSurface("canvas")}
                >
                  <Frame size={14} />
                  画布
                </button>
                <button
                  aria-pressed={arranged}
                  onClick={() => switchSurface("arranged")}
                >
                  <Columns2 size={14} />
                  排列
                </button>
              </div>
            </div>
            {!arranged && (
              <div ref={setAgentAnchor} className="agent-top-slot" />
            )}
            <div className="nav-end">
              <AppearanceButton
                onClick={() => {
                  exitEdit();
                  setPanel("appearance");
                }}
              />
              <DesktopLaunchButton user={user} room={room} />
              <div
                className="presence"
                aria-label={`${members.length} 位成员在线`}
              >
                {members.slice(0, 4).map((member) => (
                  <UserAvatar
                    key={member.userId}
                    userId={member.userId}
                    avatarVersion={member.avatarVersion}
                    viewerId={user.id}
                    name={member.name}
                    label={
                      member.name + (member.userId === user.id ? "（我）" : "")
                    }
                  />
                ))}
                <span>{members.length} 人在线</span>
              </div>
              <WebUpdates
                account={user.id}
                initialGuide={updateGuide}
                ready={
                  workspace.startupReady &&
                  workspace.status === "saved" &&
                  !readOnly &&
                  !editing &&
                  !context &&
                  !collection &&
                  !panel &&
                  !visibleAgent &&
                  !imagePreview &&
                  !menuDialog &&
                  !observedBatch
                }
                arranged={arranged}
                showList={() => {
                  if (!arranged) switchSurface("arranged");
                  else canvas.current?.showList?.();
                }}
              />
              <button
                className="icon-button"
                aria-label="搜索画布"
                title="搜索 · Ctrl K"
                onClick={() => setPanel("search")}
              >
                <Search size={18} />
              </button>
              <WorkspaceMore
                showAuthors={!agentMode}
                exporting={exporting}
                onBackup={backup}
                onPanel={(kind) => {
                  exitEdit();
                  setPanel(kind);
                }}
              />
              <button
                className="primary share-button"
                aria-label="邀请协作"
                disabled={room.role !== "owner"}
                title={
                  room.role === "owner"
                    ? "邀请成员协作"
                    : "请创建者分享邀请链接"
                }
                onClick={() => void shareNow()}
              >
                <Share2 size={16} />
                <span className="share-label" aria-hidden="true">
                  邀请<span className="share-label-detail">协作</span>
                </span>
              </button>
            </div>
          </nav>
          {agentEnabled && observedBatchStorage.warning && (
            <p
              className="agent-error"
              role="alert"
              aria-label="批次提醒保存状态"
            >
              批次提醒的恢复位置未保存：{observedBatchStorage.warning}
            </p>
          )}
          {agentEnabled && !agentMode && observedBatch && (
            <PendingBatchNotice
              roomId={room.id}
              userId={user.id}
              target={observedBatch}
              floating
              onOpen={() => {
                exitEdit();
                setPanel(null);
                switchSurface("agent", { showBatch: true });
              }}
            />
          )}
          <WorkspaceAgentDock
            key={JSON.stringify([user.id, room.id])}
            anchor={agentAnchor}
            switchPointer={switchPointer}
            pages={dockPages?.pages}
            onComplete={setAgentTodoDone}
            onToast={showToast}
            open={agentMode ? "workspace" : visibleAgent}
            onOpen={(mode) => {
              if (mode === "capture" && arranged && !visibleAgent)
                setAssistantTarget(canvas.current?.selectedHandoff?.() ?? null);
              if (legacyAgent && mode === "capture")
                update((s) => setSurface(s, room.id, "arranged"), {
                  record: false,
                  navigation: true,
                });
              setAgentPanel(mode);
              if (!agentMode) setAgentStartAtBatch(false);
            }}
            onClose={closeAgent}
            target={assistantTarget}
            clearTarget={() => {
              if (assistantTarget) canvas.current?.clearSelection?.();
              setAssistantTarget(null);
            }}
            taskAPI={canvas}
            onLocate={locate}
            onProjectCreated={openProject}
            workspaceActions={{
              room,
              switchProject: openProject,
              createCanvas: (name) =>
                onCreateRoom?.(name, () => mounted.current),
              invite: () => room.role === "owner" && shareNow(),
              exportBackup: backup,
            }}
            onTodosAdded={(pageId, noteIds) =>
              canvas.current?.revealAddedTodos?.(pageId, noteIds)
            }
            arranged={arranged}
            enabled={agentEnabled}
            account={user.id}
            canvas={room.id}
            page={dockPages?.page}
            workspace={workspace}
            blocked={!!panel || !!menuDialog || !!imagePreview}
          >
            <Suspense
              fallback={
                <div className="agent-loading" role="status">
                  正在打开 Agent 工作区…
                </div>
              }
            >
              <AgentWorkspace
                key={`${user.id}/${room.id}`}
                webAgent={webAgent}
                roomId={room.id}
                userId={user.id}
                pages={dockPages?.pages ?? []}
                initialPageId={dockPages?.page?.id}
                initialBatchTarget={observedBatch}
                startAtBatch={agentStartAtBatch}
                onBatchTargetChange={setObservedBatch}
                onCreateProject={readOnly ? undefined : createAgentProject}
                onAddTodo={readOnly ? undefined : addAgentTodo}
                onDeleteTodo={readOnly ? undefined : deleteAgentTodo}
                onReopenTodo={readOnly ? undefined : reopenAgentTodo}
                onSetTodoDone={readOnly ? undefined : setAgentTodoDone}
              />
            </Suspense>
          </WorkspaceAgentDock>
          {arranged ? (
            <ArrangedWorkspace
              agentAnchorRef={setAgentAnchor}
              onHistory={runHistory}
              workspace={workspace}
              boardId={room.id}
              editing={editing}
              onEdit={(noteId, blockId) => {
                workspace.begin();
                setEditing({ noteId, blockId });
              }}
              onExit={exitEdit}
              onCollection={setCollection}
              collectionAnchorRef={collectionAnchor}
              onReference={locate}
              onReferencePicker={pickReference}
              onImagePreview={setImagePreview}
              onToast={showToast}
              apiRef={canvas}
              blocked={readOnly || !!panel || !!menuDialog}
              clipboardBlocked={!!panel || !!menuDialog}
              dockedCollectionId={primaryCollection(state, room.id)?.id}
              hideCollection
              libraryKey={user.id}
              onAskAssistant={
                agentEnabled
                  ? (target) => {
                      setAssistantTarget(target);
                      setAgentPanel(target.follow ? "reminders" : "capture");
                    }
                  : undefined
              }
            />
          ) : (
            <Canvas
              workspace={workspace}
              boardId={room.id}
              view={view}
              temporaryVisible={located}
              onObjectPlaced={markLocated}
              onView={onView}
              selection={selection}
              setSelection={setSelection}
              editing={editing}
              onEdit={(noteId, blockId) => {
                workspace.begin();
                setEditing({ noteId, blockId });
              }}
              onExit={exitEdit}
              onContext={(event) => {
                if (!event.objectId) setSelection([]);
                setContext(event);
              }}
              onCollection={setCollection}
              onReference={locate}
              onReferencePicker={pickReference}
              onImagePreview={setImagePreview}
              onToast={showToast}
              onPasteFeedback={(_id, _text, count) =>
                showToast(`已粘贴 ${count} 条内容`)
              }
              onPickImages={() => imageInput.current.click()}
              apiRef={canvas}
              blocked={readOnly || !!panel || !!menuDialog}
              dockedCollectionId={primaryCollection(state, room.id)?.id}
            />
          )}
          {!arranged && !agentMode && (
            <div className="canvas-toolbox" aria-label="画布工具">
              <button
                disabled={readOnly}
                onClick={() => add("text")}
                title="新建便签"
                aria-label="新建便签"
              >
                <StickyNote size={21} />
                <span>便签</span>
              </button>
              <button
                disabled={readOnly}
                onClick={() => add("checklist")}
                title="新建清单"
                aria-label="新建清单"
              >
                <ListChecks size={21} />
                <span>清单</span>
              </button>
              <button
                disabled={readOnly}
                onClick={() => add("image")}
                title="添加图片"
                aria-label="添加图片"
              >
                <ImagePlus size={21} />
                <span>图片</span>
              </button>
              <button
                disabled={readOnly}
                onClick={() => add("frame")}
                title="新建灵感板"
                aria-label="新建灵感板"
              >
                <Frame size={21} />
                <span>灵感板</span>
              </button>
              <i />
              <button
                disabled={!workspace.canUndo || readOnly}
                onClick={() => {
                  exitEdit();
                  runHistory("undo");
                }}
                aria-label="撤销"
              >
                <Undo2 size={19} />
              </button>
              <button
                disabled={!workspace.canRedo || readOnly}
                onClick={() => runHistory("redo")}
                aria-label="重做"
              >
                <Redo2 size={19} />
              </button>
            </div>
          )}
          {!arranged && !agentMode && (
            <div className="canvas-view-tools">
              <button
                onClick={fit}
                title="适应全部内容"
                aria-label="适应全部内容"
              >
                <Maximize size={16} />
              </button>
              <span>{Math.round(view.scale * 100)}%</span>
            </div>
          )}
          {workspace.error && !workspace.conflict && (
            <div className="canvas-banner" role="alert">
              {workspace.error}
              <button onClick={workspace.retry}>重试</button>
              <button onClick={backup} disabled={exporting}>
                {exporting ? "正在打包…" : "导出备份"}
              </button>
            </div>
          )}
          {workspace.conflict && (
            <div className="canvas-banner conflict" role="alert">
              <span>{workspace.conflict}</span>
              <button onClick={backup} disabled={exporting}>
                {exporting ? "正在打包…" : "先导出草稿"}
              </button>
              <button onClick={() => workspace.resolve("local")}>
                保留我的冲突内容
              </button>
              <button onClick={() => workspace.resolve("remote")}>
                使用共享冲突内容
              </button>
            </div>
          )}
          {panel === "rename-project" && (
            <RoomNameDialog
              room={room}
              accountId={user.id}
              onRenamed={onRoomRenamed}
              onClose={() => setPanel(null)}
            />
          )}
          {context && (
            <ContextMenu
              anchor={context.screen}
              onClose={() => setContext(null)}
              items={buildCanvasMenu({
                state,
                context,
                selection,
                boardId: room.id,
                readOnly,
              }).map((item) => {
                if (item.separator) return item;
                const Icon = contextIcons[item.id];
                return {
                  ...item,
                  icon: <Icon size={15} />,
                  action: () => runContextAction(item),
                };
              })}
            />
          )}
          {menuDialog?.id === "rename" && (
            <Modal title="重命名" onClose={() => setMenuDialog(null)}>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  applyMenuAction({ ...menuDialog, value: nameDraft });
                  setMenuDialog(null);
                }}
              >
                <input
                  className="text-field"
                  aria-label="名称"
                  value={nameDraft}
                  maxLength={80}
                  onChange={(event) => setNameDraft(event.target.value)}
                />
                <div className="modal-actions">
                  <button
                    className="button primary"
                    type="submit"
                    disabled={
                      readOnly ||
                      effectivelyLocked(
                        state.objects,
                        menuDialog.target.objectId,
                      )
                    }
                  >
                    保存名称
                  </button>
                </div>
              </form>
            </Modal>
          )}
          {menuDialog?.id === "colors" && (
            <Modal title="便签颜色" onClose={() => setMenuDialog(null)}>
              <div className="color-options">
                {noteColors.map(([color, label]) => (
                  <button
                    className={`color-option color-${color}`}
                    key={color}
                    disabled={readOnly}
                    onClick={() => {
                      applyMenuAction({ ...menuDialog, value: color });
                      setMenuDialog(null);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </Modal>
          )}
          {menuDialog?.id === "join" && (
            <Modal title="加入分组" onClose={() => setMenuDialog(null)}>
              <div className="choice-list">
                {groupTargets(state, menuDialog.target.ids, room.id).map(
                  (frame) => (
                    <button
                      key={frame.id}
                      disabled={readOnly}
                      onClick={() => {
                        applyMenuAction({ ...menuDialog, value: frame.id });
                        setMenuDialog(null);
                      }}
                    >
                      <Frame size={16} />
                      {frame.title}
                    </button>
                  ),
                )}
                {!groupTargets(state, menuDialog.target.ids, room.id)
                  .length && (
                  <p className="empty-results">没有可加入的分组。</p>
                )}
              </div>
            </Modal>
          )}
          {container && (
            <CollectionPanel
              located={located}
              container={container}
              state={state}
              workspace={workspace}
              position={{ x: 100, y: 100 }}
              anchorRef={arranged ? collectionAnchor : undefined}
              onClose={() => setCollection(null)}
              editing={editing}
              onEdit={(noteId, blockId) => {
                workspace.begin();
                setEditing({ noteId, blockId });
              }}
              onExit={exitEdit}
              onReference={locate}
              onReferencePicker={pickReference}
              onTakeOut={(id) => {
                if (arranged) canvas.current?.takeOutArranged(id);
                else
                  update((s) =>
                    takeOutObject(s, id, canvas.current.getPoint(), room.id),
                  );
              }}
              onDelete={(id, ids) =>
                update((s) => deleteCollectedObjects(s, id, ids))
              }
            />
          )}
          {panel === "search" && (
            <SearchPanel
              state={state}
              boardId={room.id}
              onClose={() => setPanel(null)}
              onChoose={(object) => locate(object.id)}
            />
          )}
          {panel === "reference" && (
            <SearchPanel
              state={state}
              boardId={room.id}
              sourceId={reference.noteId}
              onClose={() => setPanel(null)}
              onChoose={insertReference}
            />
          )}
          {panel === "backlinks" && (
            <SearchPanel
              state={state}
              boardId={room.id}
              backlinks={reference.targetId}
              onClose={() => setPanel(null)}
              onChoose={(object) => locate(object.id)}
            />
          )}
          {panel === "trash" && (
            <TrashPanel
              state={state}
              readOnly={readOnly}
              onClose={() => setPanel(null)}
              onRestore={restoreFromTrash}
            />
          )}
          {panel === "help" && <HelpPanel onClose={() => setPanel(null)} />}
          {panel === "share" && (
            <div
              className="dialog-backdrop"
              onClick={(event) => {
                if (event.target === event.currentTarget) setPanel(null);
              }}
            >
              <DialogSurface
                className="dialog"
                aria-label="邀请协作"
                onClose={() => setPanel(null)}
              >
                <button
                  className="dialog-close icon-button"
                  aria-label="关闭"
                  onClick={() => setPanel(null)}
                >
                  <X size={20} />
                </button>
                <div className="eyebrow">好想法，值得一起完成</div>
                <h2>邀请同伴加入画布</h2>
                <p>获得链接的人可以查看和编辑此画布。</p>
                <label>
                  邀请链接
                  <textarea
                    readOnly
                    value={sharing || shareError ? "" : share}
                    placeholder={
                      sharing
                        ? share
                          ? "正在重置邀请链接…"
                          : "正在生成邀请链接…"
                        : "尚无可复制的链接"
                    }
                    onFocus={(event) => event.target.select()}
                  />
                </label>
                <button
                  className="primary wide"
                  onClick={copyShare}
                  disabled={!share || sharing || !!shareError}
                >
                  {shareMessage === "邀请链接已复制" ? (
                    <Check size={16} />
                  ) : (
                    <Copy size={16} />
                  )}
                  {shareMessage === "邀请链接已复制"
                    ? "已复制邀请链接"
                    : "复制邀请链接"}
                </button>
                <div className="share-note">
                  重置会让旧链接失效，已加入的成员仍可访问。
                </div>
                {shareError && (
                  <p className="form-error" role="alert">
                    {shareError}
                  </p>
                )}
                <p className="share-feedback" role="status" aria-atomic="true">
                  {sharing
                    ? share
                      ? "正在重置邀请链接…"
                      : "正在生成邀请链接…"
                    : shareMessage}
                </p>
                <button
                  className="text-button"
                  disabled={sharing}
                  onClick={() => void shareNow(true)}
                >
                  {shareError ? "重试生成邀请链接" : "重置邀请链接"}
                </button>
              </DialogSurface>
            </div>
          )}
          {imagePreview && (
            <DialogSurface
              className="image-lightbox"
              aria-label="图片预览"
              onClose={() => setImagePreview(null)}
              onClick={() => setImagePreview(null)}
            >
              <button
                aria-label="关闭预览"
                onClick={() => setImagePreview(null)}
              >
                <X />
              </button>
              <img
                src={
                  typeof imagePreview === "string"
                    ? imagePreview
                    : imagePreview.url
                }
                alt="图片预览"
              />
            </DialogSurface>
          )}
          {toast && (
            <div className="toast cloud-toast" role="status">
              {toast.text}
              {toast.action && (
                <button onClick={toast.action.run}>{toast.action.label}</button>
              )}
            </div>
          )}
          <input
            ref={imageInput}
            hidden
            type="file"
            multiple
            accept="image/png,image/jpeg,image/webp,image/gif"
            onChange={(e) => {
              void canvas.current?.addImages(
                [...e.target.files],
                imagePoint.current,
              );
              imagePoint.current = null;
              e.target.value = "";
            }}
          />
        </AppearanceSurface>
      </TodoToolsProvider>
    </TaskAuthorsProvider>
  );
}
