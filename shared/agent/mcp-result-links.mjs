export function resultLinks(result, content) {
  const urls = new Set();
  function add(value) {
    try {
      const url = new URL(value);
      if (
        ["http:", "https:"].includes(url.protocol) &&
        !url.username &&
        !url.password
      )
        urls.add(url.href);
    } catch {
      /* The resource may use a private URI scheme. */
    }
  }
  for (const block of result.content || []) {
    if (block.type === "resource_link") add(block.uri);
    if (block.type === "resource") add(block.resource?.uri);
  }
  for (const block of content) {
    if (block.type !== "text" || urls.size >= 3) continue;
    for (const match of block.text.matchAll(/https?:\/\/[^\s<>"'\\)\]]+/g)) {
      add(match[0].replace(/[.,;:，。；]+$/u, ""));
      if (urls.size >= 3) break;
    }
  }
  return [...urls].slice(0, 3);
}
