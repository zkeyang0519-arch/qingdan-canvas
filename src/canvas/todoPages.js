import { ancestors, effectivelyLocked } from "./layout.js";
import { createObject, makeBlock, blockText, id, now } from "./model.js";
import { primaryCollection } from "./collectionDock.js";
export function setBoardMode(state, boardId, mode) {
  if (!["canvas", "arranged"].includes(mode)) throw new Error("视图无效");
  if (state.boards.find((b) => b.id === boardId)?.type === mode) return state;
  return {
    ...state,
    boards: state.boards.map((b) =>
      b.id === boardId ? { ...b, type: mode } : b,
    ),
  };
}
export function flattenGroups(state) {
  // A collection is opaque; a stored group is independent of the board around its box.
  const frameParents = (key) => {
    const chain = ancestors(state.objects, key);
    const stop = chain.findIndex((p) => p.type === "collection");
    return (stop < 0 ? chain : chain.slice(0, stop)).filter(
      (p) => p.type === "frame",
    );
  };
  const nested = state.objects.filter(
    (o) => o.type === "frame" && frameParents(o.id).length,
  );
  if (!nested.length) return state;
  const removed = new Map(nested.map((o) => [o.id, o]));
  const outer = (id) => frameParents(id).at(-1)?.id;
  const redirect = new Map(nested.map((o) => [o.id, outer(o.id)]));
  const objects = state.objects
    .filter((o) => !removed.has(o.id))
    .map((o) => {
      let next = removed.has(o.parentId)
        ? {
            ...o,
            parentId: redirect.get(o.parentId),
            locked: o.locked || effectivelyLocked(state.objects, o.id),
          }
        : o;
      if (
        o.type === "note" &&
        o.blocks.some((b) =>
          b.runs.some((r) => r.type === "ref" && redirect.has(r.targetId)),
        )
      )
        next = {
          ...next,
          blocks: o.blocks.map((b) => ({
            ...b,
            runs: b.runs.map((r) =>
              r.type === "ref" && redirect.has(r.targetId)
                ? { ...r, targetId: redirect.get(r.targetId) }
                : r,
            ),
          })),
        };
      return next;
    });
  return {
    ...state,
    objects,
    trash: [
      ...(state.trash || []),
      {
        id: id("trash"),
        deletedAt: now(),
        objects: nested.map((o) => ({ ...o, parentId: null })),
      },
    ],
  };
}
export function todoPages(state, boardId) {
  const dockId = primaryCollection(state, boardId)?.id;
  // Cross-project operations resolve many rows against one snapshot. Build
  // the indexes once instead of walking the full canvas for every row.
  const index = new Map(state.objects.map((o) => [o.id, o]));
  const visible = state.objects.filter(
    (o) =>
      o.boardId === boardId &&
      !ancestors(index, o.id).some((p) => p.type === "collection"),
  );
  const visibleById = new Map(visible.map((o) => [o.id, o]));
  const groups = visible.filter(
    (o) =>
      o.type === "frame" &&
      !ancestors(visibleById, o.id).some((p) => p.type === "frame"),
  );
  const pages = groups.map((g) => ({
    id: g.id,
    // Legacy boards may already use the built-in label. Leave their stored
    // title intact while keeping "移回未分组" unambiguous.
    title:
      g.title?.trim() === "未分组"
        ? "未分组（灵感板）"
        : g.title || "未命名分组",
    group: g,
    objects: [],
    tasks: [],
  }));
  const loose = {
    id: "ungrouped",
    title: "未分组",
    group: null,
    objects: [],
    tasks: [],
  };
  const byId = new Map(pages.map((p) => [p.id, p]));
  for (const o of visible) {
    if (o.type === "frame" || o.id === dockId) continue;
    const parent = ancestors(visibleById, o.id)
      .filter((p) => p.type === "frame")
      .at(-1);
    const page = byId.get(parent?.id) || loose;
    page.objects.push(o);
    if (o.type === "note") {
      // An article is one task. Its first block owns the task metadata; the
      // remaining blocks retain the original paragraphs and reference runs.
      const article = o.noteKind === "text";
      const blocks =
        article && o.blocks.length
          ? [
              {
                ...o.blocks[0],
                runs: o.blocks.flatMap((b, i) =>
                  i ? [{ type: "text", text: "\n" }, ...b.runs] : b.runs,
                ),
              },
            ]
          : o.blocks;
      const locked = effectivelyLocked(index, o.id);
      blocks.forEach((b, i) => {
        page.tasks.push({
          key: b.id,
          note: o,
          block: b,
          index: i,
          article,
          locked,
        });
      });
    }
  }
  // This last page is a projection of loose objects, never a frame. Dragging
  // the last card into a board must not remove the page or change its ID.
  pages.push(loose);
  for (const page of pages) {
    const pending = page.tasks
      .filter((task) => !task.block.done)
      .sort(
        (a, b) =>
          (a.block.arrangedOrder ?? Infinity) -
          (b.block.arrangedOrder ?? Infinity),
      );
    let index = 0;
    page.tasks = page.tasks.map((task) =>
      task.block.done ? task : pending[index++],
    );
  }
  return pages;
}
export function addPageTodo(state, boardId, pageId, text) {
  const group = state.objects.find(
    (o) => o.id === pageId && o.type === "frame" && o.boardId === boardId,
  );
  if (pageId !== "ungrouped" && !group) return state;
  if (group && effectivelyLocked(state.objects, group.id)) return state;
  const members = state.objects.filter(
    (o) => o.boardId === boardId && o.parentId === (group?.id || null),
  );
  const point = group
    ? {
        x: group.x + 24,
        y: Math.max(
          group.y + 48,
          ...members.map((o) => o.y + (o.layoutHeight || o.height) + 24),
        ),
      }
    : {
        x: 80 + (members.length % 4) * 306,
        y: 100 + Math.floor(members.length / 4) * 220,
      };
  const note = {
    ...createObject(boardId, "note", point),
    parentId: group?.id || null,
    noteKind: "checklist",
    blocks: [makeBlock(text)],
  };
  return { ...state, objects: [...state.objects, note] };
}
