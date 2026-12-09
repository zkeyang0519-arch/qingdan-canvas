import {
  createObject,
  makeBlock,
  createInspirationBoard,
  patchObjects,
  blockText,
  movableIds,
  groupObjects,
  deleteObjects,
  takeOutObject,
  now,
} from "./model.js";
import { todoPages } from "./todoPages.js";
import { arrangeTaskTree, canNestTask } from "./task-tree.js";
import {
  ancestors,
  effectivelyLocked,
  normalizeLayout,
  placeBoardObjects,
} from "./layout.js";
import { deleteTodo } from "./taskRecords.js";
import { validDeadline, validDeadlineRange } from "../../shared/deadline.js";

function changeView(state, boardId, change) {
  const views = state.preferences.views;
  return {
    ...state,
    preferences: {
      ...state.preferences,
      views: { ...views, [boardId]: { ...views[boardId], ...change } },
    },
  };
}

function savedArrangedView(state, boardId) {
  const view = state.preferences.views[boardId]?.arranged?.view;
  return ["list", "calendar"].includes(view) ? { view } : {};
}

export function setSurface(state, boardId, surface) {
  if (!["canvas", "arranged", "agent"].includes(surface)) return state;
  if (surface === "arranged") {
    const { page, active } = panePages(state, boardId);
    return changeView(state, boardId, {
      surface,
      arranged: {
        ...savedArrangedView(state, boardId),
        pageId: page?.id,
        active,
      },
    });
  }
  return changeView(state, boardId, { surface });
}

export function panePages(state, boardId) {
  // Storage snapshots can enumerate objects in a different order after reconnect.
  const objects = [...state.objects].sort(
    (a, b) =>
      (a.createdAt || "").localeCompare(b.createdAt || "") ||
      a.id.localeCompare(b.id),
  );
  const pages = todoPages({ ...state, objects }, boardId);
  for (const page of pages) page.tasks = arrangeTaskTree(page.tasks);
  const saved = state.preferences.views[boardId]?.arranged || {};
  // Migrate the old two-project view using the last active pane's project.
  const preferred = saved.pageId
    ? [saved.pageId]
    : [
        saved[saved.active === "right" ? "right" : "left"],
        saved.left,
        saved.right,
      ];
  const page =
    preferred.map((key) => pages.find((p) => p.id === key)).find(Boolean) ||
    pages[0] ||
    null;
  return {
    pages,
    page,
    left: page,
    right: page,
    active: saved.active === "right" ? "right" : "left",
    view: saved.view === "calendar" ? "calendar" : "list",
  };
}

export function choosePanePage(state, boardId, side, pageId) {
  const resolved = panePages(state, boardId);
  if (
    !["left", "right"].includes(side) ||
    !resolved.pages.some((p) => p.id === pageId)
  )
    return state;
  return changeView(state, boardId, {
    arranged: { ...savedArrangedView(state, boardId), pageId, active: side },
  });
}

export function setArrangedView(state, boardId, view) {
  if (!["list", "calendar"].includes(view)) return state;
  if (panePages(state, boardId).view === view) return state;
  return changeView(state, boardId, {
    arranged: { ...state.preferences.views[boardId]?.arranged, view },
  });
}

export function activatePane(state, boardId, side) {
  const { page, active } = panePages(state, boardId);
  if (active === side || !["left", "right"].includes(side)) return state;
  return changeView(state, boardId, {
    arranged: {
      ...savedArrangedView(state, boardId),
      pageId: page?.id,
      active: side,
    },
  });
}

export function createChecklistPage(state, boardId, title, frameId) {
  if (!state.boards.some((b) => b.id === boardId) || !title.trim())
    return state;
  if (frameId && state.objects.some((o) => o.id === frameId)) return state;
  const objects = state.objects.filter(
    (o) => o.boardId === boardId && !o.parentId && o.type !== "collection",
  );
  const frame = createInspirationBoard(
    boardId,
    {
      x: objects.length
        ? Math.max(...objects.map((o) => o.x + o.width)) + 80
        : 80,
      y: 80,
    },
    title.trim().slice(0, 80),
  );
  if (frameId) frame.id = frameId;
  return { ...state, objects: [...state.objects, frame] };
}

export function writablePage(state, boardId, pageId) {
  const page = todoPages(state, boardId).find((p) => p.id === pageId);
  return page &&
    (!page.group || !effectivelyLocked(state.objects, page.group.id))
    ? page
    : null;
}

function pageObjectIds(page) {
  return page?.group ? [page.group.id] : page?.objects.map((o) => o.id) || [];
}

export function canDeleteChecklistPage(state, boardId, pageId) {
  const page = writablePage(state, boardId, pageId);
  const ids = pageObjectIds(page);
  const movable = movableIds(state, ids);
  return ids.length > 0 && ids.every((key) => movable.has(key));
}

export function deleteChecklistPage(state, boardId, pageId) {
  if (!canDeleteChecklistPage(state, boardId, pageId)) return state;
  return deleteObjects(
    state,
    pageObjectIds(writablePage(state, boardId, pageId)),
    true,
  );
}

export function renameChecklistPage(state, boardId, pageId, title) {
  const name = title.trim().slice(0, 80);
  const page = writablePage(state, boardId, pageId);
  if (!name || !page) return state;
  if (page.group) return patchObjects(state, { [page.id]: { title: name } });
  // Create a real board around the loose roots. Preserve their relative
  // positions if the new board needs to move clear of an existing board.
  if (!canDeleteChecklistPage(state, boardId, pageId)) return state;
  const grouped = groupObjects(state, pageObjectIds(page));
  if (grouped === state) return state;
  const group = grouped.objects.at(-1);
  const framed = patchObjects(grouped, {
    [group.id]: {
      title: name,
      fixedBounds: true,
      width: Math.max(240, group.width),
      height: Math.max(180, group.height),
    },
  });
  const next = placeBoardObjects(framed, [group.id]);
  const current = panePages(state, boardId);
  return current.page?.id === pageId
    ? choosePanePage(next, boardId, current.active, group.id)
    : next;
}

function insertionPoint(state, boardId, page) {
  const members = state.objects.filter(
    (o) =>
      o.boardId === boardId &&
      o.parentId === (page.group?.id || null) &&
      o.type !== "collection",
  );
  return page.group
    ? {
        x: page.group.x + 24,
        y: Math.max(
          page.group.y + 48,
          ...members.map((o) => o.y + (o.layoutHeight || o.height) + 24),
        ),
      }
    : {
        x: 80 + (members.length % 4) * 306,
        y: members.length
          ? Math.max(
              ...members.map((o) => o.y + (o.layoutHeight || o.height)),
            ) + 24
          : 100,
      };
}

function fitPage(state, pageId) {
  const frame = state.objects.find((o) => o.id === pageId);
  if (!frame?.fixedBounds) return normalizeLayout(state);
  const members = state.objects.filter((o) => o.parentId === pageId);
  const width = Math.max(
    frame.width,
    ...members.map((o) => o.x + o.width + 24 - frame.x),
  );
  const height = Math.max(
    frame.height,
    ...members.map((o) => o.y + (o.layoutHeight || o.height) + 24 - frame.y),
  );
  return width === frame.width && height === frame.height
    ? state
    : patchObjects(state, { [pageId]: { width, height } });
}

export function appendPageObjects(state, boardId, pageId, entries) {
  const page = writablePage(state, boardId, pageId);
  if (!page || !entries.length) return state;
  const point = insertionPoint(state, boardId, page),
    ids = new Set(state.objects.map((o) => o.id));
  const added = [];
  for (const object of entries) {
    if (
      object.boardId !== boardId ||
      ids.has(object.id) ||
      !["note", "image"].includes(object.type)
    )
      continue;
    ids.add(object.id);
    added.push({
      ...object,
      x: point.x,
      y: point.y,
      parentId: page.group?.id || null,
    });
    point.y += (object.layoutHeight || object.height) + 24;
  }
  if (!added.length) return state;
  return fitPage({ ...state, objects: [...state.objects, ...added] }, pageId);
}

// Changing only parentId would leave a card at its old world coordinates,
// sometimes outside the destination board or still on top of the old one.
export function movePageNotes(
  state,
  boardId,
  sourceId,
  destinationId,
  noteIds,
) {
  if (sourceId === destinationId || !noteIds.length) return state;
  const source = writablePage(state, boardId, sourceId);
  const destination = writablePage(state, boardId, destinationId);
  if (!source || !destination) return state;
  const ids = new Set(noteIds);
  const notes = source.objects.filter(
    (o) => o.type === "note" && ids.has(o.id),
  );
  if (
    notes.length !== ids.size ||
    notes.some((o) => effectivelyLocked(state.objects, o.id))
  )
    return state;
  const point = insertionPoint(state, boardId, destination);
  const patches = {};
  for (const note of notes) {
    patches[note.id] = { ...point, parentId: destination.group?.id ?? null };
    point.y += (note.layoutHeight || note.height) + 24;
  }
  return fitPage(patchObjects(state, patches), destinationId);
}

export function captureNoteId(roundId, index) {
  return "capture-" + roundId + "-" + String(index).padStart(2, "0");
}

// Manual input and Agent capture share placement, synchronization, authorship and undo.
export function arrangedNotes(boardId, items, captureId) {
  return items.map(
    ({ title, detail, dueAt, dueStartAt, parentTaskId }, index) => {
      const block = makeBlock(title.replace(/\r\n?/g, "\n"));
      if (parentTaskId) block.parentTaskId = parentTaskId;
      if (dueAt != null) {
        if (!validDeadline(dueAt)) throw Error("截止时间无效，请重新指定。");
        block.dueAt = dueAt;
      }
      if (dueStartAt != null) {
        if (!validDeadlineRange(dueStartAt, dueAt))
          throw Error("开始时间必须早于截止时间。");
        block.dueStartAt = dueStartAt;
      }
      if (detail) block.remark = { text: detail, updatedAt: block.createdAt };
      const note = {
        ...createObject(boardId, "note"),
        noteKind: "checklist",
        blocks: [block],
      };
      if (captureId) {
        note.id = captureNoteId(captureId, index);
        block.id = "b-" + note.id;
      }
      return note;
    },
  );
}

export function addArrangedTodos(workspace, boardId, pageId, items, captureId) {
  if (workspace.readOnly || !pageId || !items.length) return false;
  const notes = arrangedNotes(boardId, items, captureId);
  if (items.some((item) => !item.title.trim())) return false;
  workspace.update((state) => {
    if (items.some((item) => item.parentTaskId)) {
      const page = writablePage(state, boardId, pageId);
      if (!page) return state;
      const available = new Set(
        page.tasks.filter((t) => !t.locked).map((t) => t.key),
      );
      if (
        items.some(
          (item) => item.parentTaskId && !available.has(item.parentTaskId),
        )
      )
        return state;
    }
    return appendPageObjects(state, boardId, pageId, notes);
  });
  const ids = new Set(
    workspace.current.current?.objects.map((object) => object.id),
  );
  return notes.every((note) => ids.has(note.id));
}

function pageTask(state, boardId, pageId, noteId, blockId) {
  return writablePage(state, boardId, pageId)?.tasks.find(
    (t) => t.note.id === noteId && t.key === blockId && !t.locked,
  );
}

export function setPageDeadline(
  state,
  boardId,
  pageId,
  noteId,
  blockId,
  dueAt,
  expectedDueAt = null,
  { dueStartAt = null, expectedDueStartAt = null } = {},
) {
  if (dueAt !== null && !validDeadline(dueAt)) return state;
  if (!validDeadlineRange(dueStartAt, dueAt)) return state;
  const task = pageTask(state, boardId, pageId, noteId, blockId);
  if (!task) return state;
  if (
    (task.block.dueAt ?? null) === dueAt &&
    (task.block.dueStartAt ?? null) === dueStartAt
  )
    return state;
  if ((task.block.dueAt ?? null) !== (expectedDueAt ?? null)) return state;
  if ((task.block.dueStartAt ?? null) !== expectedDueStartAt) return state;
  return patchObjects(state, {
    [noteId]: {
      blocks: task.note.blocks.map((block) =>
        block.id === blockId ? { ...block, dueAt, dueStartAt } : block,
      ),
    },
  });
}

export function editPageBlock(state, boardId, pageId, noteId, blockId, runs) {
  const task = pageTask(state, boardId, pageId, noteId, blockId);
  if (!task) return state;
  // Only the editor-owned text changes. Concurrent completion and remarks survive.
  return patchObjects(state, {
    [noteId]: {
      blocks: task.note.blocks.map((b) =>
        b.id === blockId ? { ...b, runs } : b,
      ),
    },
  });
}

export function discardEmptyPageBlock(state, boardId, pageId, noteId, blockId) {
  const task = pageTask(state, boardId, pageId, noteId, blockId);
  if (
    !task ||
    task.article ||
    blockText(task.block).trim() ||
    task.block.done ||
    task.block.dueAt ||
    task.block.dueStartAt ||
    task.block.remark?.text.trim()
  )
    return state;
  // Unfilled rows are placeholders, not deleted tasks to keep in the trash.
  return patchObjects(state, {
    [noteId]: {
      blocks: task.note.blocks.filter((block) => block.id !== blockId),
      ...(task.note.blockOrder
        ? { blockOrder: task.note.blockOrder.filter((key) => key !== blockId) }
        : {}),
    },
  });
}

export function insertPageBlocks(
  state,
  boardId,
  pageId,
  noteId,
  blockId,
  edited,
  extra,
) {
  const task = pageTask(state, boardId, pageId, noteId, blockId);
  if (!task) return state;
  const blocks = [...task.note.blocks];
  // Equal ranks keep the note's physical block order. New lines stay next to
  // their source without rewriting other notes (including locked notes).
  const inserted = extra.map((block) => ({
    ...block,
    ...(task.block.parentTaskId && { parentTaskId: task.block.parentTaskId }),
    ...(task.block.arrangedOrder !== undefined &&
      !task.block.done && { arrangedOrder: task.block.arrangedOrder }),
  }));
  blocks.splice(
    task.index,
    1,
    { ...task.block, runs: edited.runs },
    ...inserted,
  );
  return patchObjects(state, { [noteId]: { blocks } });
}

export function deletePageTasks(state, boardId, pageId, keys) {
  const page = writablePage(state, boardId, pageId);
  if (!page) return state;
  const selected = new Set(keys);
  return page.tasks
    .filter((t) => selected.has(t.key))
    .reduce((next, t) => deleteTodo(next, t.note.id, t.key), state);
}

export function reopenPageTask(state, boardId, pageId, { noteId, taskId }) {
  const task = pageTask(state, boardId, pageId, noteId, taskId);
  if (!task || task.note.noteKind === "text" || !task.block.done) return state;
  return patchObjects(state, {
    [noteId]: {
      blocks: task.note.blocks.map((block) =>
        block.id === taskId
          ? { ...block, done: false, completedAt: null }
          : block,
      ),
    },
  });
}

export function clearCompletedPageTasks(state, boardId, pageId) {
  const page = writablePage(state, boardId, pageId);
  if (!page) return state;
  return deletePageTasks(
    state,
    boardId,
    pageId,
    page.tasks.filter((t) => t.block.done && !t.locked).map((t) => t.key),
  );
}

function orderablePage(state, boardId, pageId) {
  const page = panePages(state, boardId).pages.find((p) => p.id === pageId);
  if (!page || (page.group && effectivelyLocked(state.objects, pageId)))
    return null;
  const pending = page.tasks.filter((task) => !task.block.done);
  // Ordering writes task metadata, so a locked list must remain untouched.
  return pending.some((task) => task.locked) ? null : { page, pending };
}

function savePendingOrder(state, previous, ordered, reparent) {
  if (
    !reparent &&
    ordered.every((task, index) => task.key === previous[index].key)
  )
    return state;
  const ranks = new Map(ordered.map((task, index) => [task.key, index]));
  const patches = {};
  for (const { note } of ordered) {
    if (
      patches[note.id] ||
      !note.blocks.some(
        (block) =>
          block.id === reparent?.taskId ||
          (ranks.has(block.id) && block.arrangedOrder !== ranks.get(block.id)),
      )
    )
      continue;
    patches[note.id] = {
      blocks: note.blocks.map((block) => {
        if (!ranks.has(block.id)) return block;
        const next = { ...block, arrangedOrder: ranks.get(block.id) };
        if (block.id === reparent?.taskId) {
          if (reparent.parentId) next.parentTaskId = reparent.parentId;
          else delete next.parentTaskId;
        }
        return next;
      }),
    };
  }
  if (!Object.keys(patches).length) return state;
  if (Object.keys(patches).length > 200)
    throw new Error("一次最多调整 200 张便签，请分批整理后再排序。");
  const updatedAt = now();
  return {
    ...state,
    objects: state.objects.map((object) =>
      patches[object.id]
        ? { ...object, ...patches[object.id], updatedAt }
        : object,
    ),
  };
}

// A folded project follows the earliest unfinished deadline, even for a child
// hidden by its parent. Equal dates and undated work keep the user's order.
export function firstDeadlineTask(tasks) {
  let first = null;
  let earliest = Infinity;
  for (const task of tasks) {
    if (task.block.done || !blockText(task.block).trim()) continue;
    const due = validDeadline(task.block.dueAt)
      ? Date.parse(task.block.dueAt)
      : Infinity;
    if (!first || due < earliest) {
      first = task;
      earliest = due;
    }
  }
  return first;
}

export function sortPendingPageTasks(state, boardId, pageId) {
  const tasks = orderablePage(state, boardId, pageId)?.pending;
  if (!tasks || tasks.length < 2) return state;
  const deadline = (task) =>
    validDeadline(task.block.dueAt) ? Date.parse(task.block.dueAt) : Infinity;
  return savePendingOrder(
    state,
    tasks,
    [...tasks].sort((a, b) => deadline(a) - deadline(b)),
  );
}

export function liftPageTask(state, boardId, pageId, taskId) {
  const task = writablePage(state, boardId, pageId)?.tasks.find(
    (t) => t.key === taskId,
  );
  if (!task?.block.parentTaskId || task.locked) return state;
  const blocks = task.note.blocks.map((block) => {
    if (block.id !== taskId) return block;
    const { parentTaskId, arrangedOrder, ...independent } = block;
    return independent;
  });
  return patchObjects(state, { [task.note.id]: { blocks } });
}

// Completed items keep their completion order. Moving a child changes only
// its parent link and never reopens the task.
export function moveCompletedChild(state, boardId, pageId, taskId, parentId) {
  const page = writablePage(state, boardId, pageId);
  if (!page) return state;
  const byId = new Map(arrangeTaskTree(page.tasks).map((t) => [t.key, t]));
  const task = byId.get(taskId);
  if (!task?.block.done || !task.parentKey || task.locked) return state;
  if (!parentId) return liftPageTask(state, boardId, pageId, taskId);
  if (!canNestTask(byId, taskId, parentId)) return state;
  const blocks = task.note.blocks.map((block) =>
    block.id === taskId ? { ...block, parentTaskId: parentId } : block,
  );
  return patchObjects(state, { [task.note.id]: { blocks } });
}

export function movePendingPageTask(
  state,
  boardId,
  pageId,
  taskId,
  targetId,
  placement = "before",
  joinParent,
) {
  const lift = placement === "lift-before" || placement === "lift-after";
  if (
    !lift &&
    (taskId === targetId || !["before", "after", "inside"].includes(placement))
  )
    return state;
  const current = orderablePage(state, boardId, pageId);
  if (!current) return state;
  const { page, pending: tasks } = current;
  const moving = tasks.find((task) => task.key === taskId);
  const target = tasks.find((task) => task.key === targetId);
  if (!moving || !target) return state;
  if (placement === "inside") {
    const byId = new Map(page.tasks.map((task) => [task.key, task]));
    if (!canNestTask(byId, taskId, targetId)) return state;
    const siblings = tasks.filter((task) => task.parentKey === targetId);
    return savePendingOrder(state, tasks, [...siblings, moving], {
      taskId,
      parentId: targetId,
    });
  }
  if (joinParent) {
    // Only a deliberate drop between another parent's children can change
    // groups while reordering. Recheck the advertised parent on the live tree.
    if (lift || !moving.parentKey || target.rowParent !== joinParent)
      return state;
    const byId = new Map(page.tasks.map((task) => [task.key, task]));
    if (!canNestTask(byId, taskId, joinParent)) return state;
  } else if (lift) {
    if (!moving.parentKey || target.rowParent) return state;
  } else if (moving.rowParent !== target.rowParent) return state;
  const siblings = tasks.filter((task) => task.rowParent === target.rowParent);
  // A pending child of a completed task already appears at the top level.
  if (taskId === targetId)
    return savePendingOrder(state, siblings, siblings, { taskId });
  const ordered = siblings.filter((task) => task.key !== taskId);
  const index = ordered.findIndex((task) => task.key === targetId);
  const after = placement === "after" || placement === "lift-after";
  ordered.splice(index + (after ? 1 : 0), 0, moving);
  return savePendingOrder(
    state,
    siblings,
    ordered,
    lift || joinParent ? { taskId, parentId: joinParent } : null,
  );
}

export function takeOutToPage(state, boardId, pageId, objectId) {
  const page = writablePage(state, boardId, pageId),
    object = state.objects.find(
      (o) => o.id === objectId && o.boardId === boardId,
    );
  if (
    !page ||
    !object ||
    !ancestors(state.objects, objectId).some((o) => o.type === "collection")
  )
    return state;
  const moving = movableIds(state, [objectId]);
  if (!moving.has(objectId) || moving.has(pageId)) return state;
  const point = insertionPoint(state, boardId, page);
  // A collected inspiration board remains its own page when restored.
  if (object.type === "frame")
    return takeOutObject(state, objectId, point, boardId);
  const dx = point.x - object.x,
    dy = point.y - object.y;
  const next = {
    ...state,
    objects: state.objects.map((o) =>
      moving.has(o.id)
        ? {
            ...o,
            x: o.x + dx,
            y: o.y + dy,
            parentId: o.id === objectId ? page.group?.id || null : o.parentId,
            updatedAt: now(),
          }
        : o,
    ),
  };
  return fitPage(next, pageId);
}
