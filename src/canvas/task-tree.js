import { blockText } from "./model.js";

// Parentage belongs to a task block, independently of its note's canvas frame.
// Resolve links within this project only, so removed or collected parents can
// be restored without hiding their remaining children in the meantime.
export function arrangeTaskTree(tasks) {
  if (!tasks.some((task) => task.block.parentTaskId)) return tasks;
  const byId = new Map(
    tasks.map((task) => [
      task.key,
      {
        ...task,
        depth: 0,
        childCount: 0,
        completedChildren: 0,
        visibleChildren: 0,
      },
    ]),
  );
  const parents = new Map();
  for (const task of byId.values()) {
    const parent = task.block.parentTaskId;
    if (parent && parent !== task.key && byId.has(parent))
      parents.set(task.key, parent);
  }
  // Concurrent moves can form a cycle even if each client checked its move.
  const checked = new Set();
  for (const id of parents.keys()) {
    const path = new Set();
    let key = id;
    while (parents.has(key) && !checked.has(key)) {
      if (path.has(key)) {
        parents.delete(key);
        break;
      }
      path.add(key);
      key = parents.get(key);
    }
    for (const key of path) checked.add(key);
  }
  const children = new Map();
  const roots = [];
  for (const task of byId.values()) {
    const parent = byId.get(parents.get(task.key));
    if (parent) {
      task.parentKey = parent.key;
      parent.childCount++;
      if (task.block.done) parent.completedChildren++;
      if (parent.block.done === task.block.done) {
        task.rowParent = parent.key;
        if (!children.has(parent.key)) children.set(parent.key, []);
        children.get(parent.key).push(task);
        parent.visibleChildren++;
        continue;
      }
      task.parentTitle = blockText(parent.block) || "空白待办";
    }
    roots.push(task);
  }
  const pending = roots.reverse();
  const ordered = [];
  while (pending.length) {
    const current = pending.pop();
    ordered.push(current);
    const nested = children.get(current.key);
    if (!nested) continue;
    for (let index = nested.length - 1; index >= 0; index--) {
      nested[index].depth = current.depth + 1;
      pending.push(nested[index]);
    }
  }
  return ordered;
}

export function canNestTask(byId, sourceId, targetId) {
  const moving = byId.get(sourceId);
  const target = byId.get(targetId);
  if (
    !moving ||
    !target ||
    moving.locked ||
    target.locked ||
    !!moving.block.done !== !!target.block.done ||
    (moving.block.done && !moving.parentKey) ||
    moving.parentKey === targetId
  )
    return false;
  for (let node = target; node; node = byId.get(node.parentKey)) {
    if (node.key === sourceId) return false;
  }
  return true;
}
