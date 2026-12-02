// Map rendered Markdown text back to the canonical source, retaining the occurrence
// of repeated strings. Controls and decorations must never become quoted text.
function mappedText(root, source) {
  const walker = root.ownerDocument.createTreeWalker(root, 4);
  const nodes = [];
  let cursor = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode,
      value = node.textContent;
    if (
      !value ||
      node.parentElement?.closest(
        "button,textarea,input,svg,[aria-hidden=true],[data-annotation-ui]",
      )
    )
      continue;
    const offset = source.indexOf(value, cursor);
    if (offset < 0) continue;
    nodes.push({ node, offset, end: offset + value.length });
    cursor = offset + value.length;
    // Skip an invisible Markdown link destination before looking for the next
    // visible occurrence (its URL may repeat the following paragraph verbatim).
    const link = node.parentElement?.closest("a");
    if (link && !node.nextSibling && source.startsWith("](", cursor)) {
      let depth = 1,
        at = cursor + 2;
      while (depth && at < source.length) {
        const ch = source[at++];
        if (ch === "\\\\") at++;
        else if (ch === "(") depth++;
        else if (ch === ")") depth--;
      }
      if (!depth) cursor = at;
    }
  }
  return nodes;
}
export function sourceSelection(root, source) {
  const selection = root?.ownerDocument.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (
    !root.contains(range.startContainer) ||
    !root.contains(range.endContainer)
  )
    return { error: "请在一条回复内选择。" };
  const nodes = mappedText(root, source).filter(({ node }) =>
    range.intersectsNode(node),
  );
  const first = nodes[0],
    last = nodes.at(-1);
  if (
    !first ||
    !last ||
    (range.startContainer.nodeType === 3 &&
      range.startContainer !== first.node) ||
    (range.endContainer.nodeType === 3 && range.endContainer !== last.node)
  )
    return { error: "这段内容无法定位，请重新选择正文。" };
  const start =
    first.offset +
    (range.startContainer === first.node ? range.startOffset : 0);
  const end =
    last.offset +
    (range.endContainer === last.node ? range.endOffset : last.node.length);
  if (end <= start) return null;
  return { start, end };
}
export function annotationRange(root, source, ref) {
  const nodes = mappedText(root, source);
  const first =
    nodes.find(({ offset, end }) => ref.start >= offset && ref.start < end) ||
    nodes.find(({ offset }) => offset >= ref.start && offset < ref.end);
  const last =
    nodes.find(({ offset, end }) => ref.end > offset && ref.end <= end) ||
    nodes.filter(({ end }) => end <= ref.end).at(-1);
  if (!first || !last) return null;
  const range = root.ownerDocument.createRange();
  range.setStart(first.node, Math.max(0, ref.start - first.offset));
  range.setEnd(last.node, Math.min(last.node.length, ref.end - last.offset));
  return range;
}
export function paragraphFor(root, range) {
  let el = range?.endContainer?.parentElement;
  while (el && el.parentElement !== root) el = el.parentElement;
  return el;
}
