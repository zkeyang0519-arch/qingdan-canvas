// Work with the short task titles on the device. A lexical score retrieves
// candidates; it never authorizes a write.
export function lookupText(text) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .replace(/^(?:(?:这|那)(?:个|条|项))?(?:关于|有关)/u, "")
    .replace(
      /的?(?:这|那)(?:一)?(?:条|项|个|件)(?:的)?(?:待办|任务|事项|事情|事)?$/u,
      "",
    )
    .replace(/(?:的(?:待办|任务|事项|事情|事))$/u, "")
    .replace(/[\s\p{P}]/gu, "");
}

function grams(text) {
  return new Set(
    Array.from(text.matchAll(/(?=([\p{L}\p{N}]{2}))/gu), (m) => m[1]),
  );
}

export function rankTaskTitles(rows, query) {
  const text = lookupText(query);
  const words = grams(text);
  const frequency = new Map();
  const matches = rows.map((row) => {
    const title = lookupText(row.title);
    const common = [...grams(title)].filter((word) => words.has(word));
    for (const word of common)
      frequency.set(word, (frequency.get(word) || 0) + 1);
    return { row, title, common };
  });
  return matches
    .map(({ row, title, common }) => {
      const contains = text.length >= 2 && title.includes(text);
      const exact = !!text && text === title;
      const overlap = common.reduce(
        (sum, word) => sum + 1 + Math.log(rows.length / frequency.get(word)),
        0,
      );
      return {
        row,
        score: overlap + (contains ? 2 * text.length : 0) + (exact ? 1000 : 0),
        contains,
        exact,
        common: common.length,
      };
    })
    .sort((a, b) => b.score - a.score);
}

export function matchingTaskTitles(rows, query) {
  const ranked = rankTaskTitles(rows, query);
  const exact = ranked.filter((hit) => hit.exact);
  if (exact.length) return exact.map((hit) => hit.row);
  const contained = ranked.filter((hit) => hit.contains);
  if (contained.length) return contained.map((hit) => hit.row);
  // Keep plausible alternatives together for a human choice. A single
  // shared bigram in a longer description is only a hint for the model.
  return ranked
    .filter((hit) => hit.common >= 2 && hit.score >= ranked[0].score * 0.65)
    .map((hit) => hit.row);
}

export function projectSearchScope(entries = []) {
  for (let index = entries.length - 1; index >= 0; index--) {
    const text = entries[index].text.replace(
      /[「“『"][^」”』"]*[」”』"]/gu,
      "",
    );
    if (
      /(?:只|仅|限于|限定在)(?:在|看|查|搜|找|做|改|处理|操作)?(?:这个|本|当前)(?:项目|灵感板|分组)|(?:不要|别|不用|不允许)(?:(?:动|去|查|管|考虑)(?:其他|其它|别的)项目|跨项目|跨组)|(?:其他|其它|别的)项目(?:先)?(?:别动|不动|不(?:用|要)(?:查|管|动))/u.test(
        text,
      )
    )
      return "current";
    if (
      /全局|跨(?:项目|组)|(?:所有|全部|各个?|每个|每一个)(?:的)?(?:项目|灵感板|分组)|整(?:个|张)画布/u.test(
        text,
      )
    )
      return "all";
    if (/(?:其它|其他|别的)(?:项目|灵感板|分组)/u.test(text))
      return /(?:找不到|没找到|没有|不足).{0,8}(?:再|才)/u.test(text)
        ? "localFirst"
        : "others";
  }
  return "localFirst";
}
