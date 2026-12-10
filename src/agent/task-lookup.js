import {
  lookupText,
  projectSearchScope,
} from "../../shared/agent/task-matching.js";

// Recognize a source qualifier, leaving a destination such as “移到项目 B”
// in the instruction. A missing or duplicate source must not default to here.
export function namedTaskProject(text, pages, here) {
  const match = text
    .trim()
    .match(
      /^((?:(?:请|帮我|麻烦|给我|把|将|只在|仅在|去|到|在|从|完成|勾选|定位|查找|搜索)\s*)*)(?:(?:项目|灵感板)\s*(?:[「“『"]([^」”』"]+)[」”』"]|([^，,。；;「」“”\s]{1,80}?))|(?:[「“『"]([^」”』"]+)[」”』"]|([^，,。；;「」“”\s]{1,80}?))(?:这个|这块)?(?:项目|灵感板))(?:(?:里(?:面)?|之?中|内|下)(?:的)?|的|(?=把|将|帮我|请|完成|勾选|查找|搜索|定位))[，,\s]*(.+)$/u,
    );
  if (!match) return null;
  const [
    ,
    lead,
    quotedAfter,
    bareAfter,
    quotedBefore,
    bareBefore,
    instruction,
  ] = match;
  const name = quotedAfter ?? bareAfter ?? quotedBefore ?? bareBefore;
  if (
    !pages.some((p) => p.title === name) &&
    /和|与|以及|所有|全部|每个|跨项目|其他|其它|别的/.test(bareBefore ?? "")
  )
    return null;
  const matches = /^(?:当前|这个|本)$/.test(name)
    ? [here]
    : pages.filter((p) => p.title === name);
  if (!matches.length && bareBefore && !lead.trim()) return null;
  return {
    page: matches.length === 1 ? matches[0] : null,
    text: lead.replace(/(?:(?:只|仅)?在|从|去|到)\s*$/u, "") + instruction,
    problem:
      matches.length > 1
        ? "有多个项目叫「" + name + "」，请先切换到要操作的项目。"
        : !matches.length
          ? "没找到「" + name + "」这个项目。你指的是哪个项目？"
          : null,
  };
}

// Only recognize a single imperative. Negations, reports of work already
// done, compound instructions and broad selectors belong to the model.
export function singleTaskLookup(input) {
  const text = input
    .trim()
    .replace(/^(?:请)?(?:你)?(?:帮我|帮忙|麻烦|给我)?(?:把|将)?\s*/u, "")
    .replace(/[。！!]+$/u, "");
  const outside = text.replace(/[「“『"][^」”』"]*[」”』"]/gu, "目标");
  if (
    /[，,、；;。！？?!\n]|不要|不用|别|如果|假如|是否|能不能|能否|怎么|如何|只要|之后|以后|之前|后再|然后|顺便|再把|并且|同时|全部|所有|选中|子待办|子任务|除了|除外|以及|或者|还是|和|跟.+一起|项目|灵感板|画布|转述|(?:他|她|同事|对方|你|我)说|(?:我|他|她)(?:已经?|刚才|刚刚|把|将)|(?:记下|记一笔|过去|昨天)/u.test(
      outside,
    )
  )
    return null;
  const end = text.match(
    /^(.+?)(?:给我)?(?:标记为?|标为|设为|改为|勾选为)(未完成|已完成|完成)$/u,
  );
  const tick = text.match(/^(.+?)(?:打个勾|打勾|勾上|划掉)(?:吧)?$/u);
  const start = text.match(
    /^(取消完成|重新打开|重开|标记完成|勾选完成|完成|勾选|定位|查找|搜索|找一下|找找)(.+)$/u,
  );
  if (!end && !tick && !start) return null;
  const op = end
    ? end[2] === "未完成"
      ? "reopen"
      : "complete"
    : tick
      ? "complete"
      : /^(取消完成|重新打开|重开)$/.test(start[1])
        ? "reopen"
        : /定位|查找|搜索|找/.test(start[1])
          ? "find"
          : "complete";
  const raw = (end?.[1] ?? tick?.[1] ?? start[2]).trim();
  const quoted = raw.match(
    /^(?:一下|下)?[「“『"]([^」”』"]+)[」”』"](?:(?:这|那)一?(?:条|项|个)(?:待办|任务)?)?$/u,
  );
  const query =
    quoted?.[1] ?? raw.replace(/^(?:待办|任务)[：:\s]*(?=.)/u, "").trim();
  if (
    !query ||
    /^(?:它|这个|那个|这条|那条|待办|任务|一个待办|一条待办|了|一下)$/.test(
      query,
    ) ||
    /(?:吗|么|以后|之后|后再|后就|之后再|才|就好)$/.test(query)
  )
    return null;
  return { op, query, quoted: !!quoted };
}

export function otherProjectLookup(input) {
  if (projectSearchScope([{ text: input }]) !== "others") return null;
  const text = input.replace(
    /[「“『"][^」”』"]*[」”』"]|(?:去|在|从)?(?:其它|其他|别的)(?:项目|灵感板|分组)(?:里(?:面)?|之?中|内)?的?[，,\s]*/gu,
    (phrase) => (/^[「“『"]/.test(phrase) ? phrase : ""),
  );
  return singleTaskLookup(text);
}

export function choiceFromText(choice, input) {
  if (!choice) return null;
  const text = input.trim().replace(/[。！!]+$/u, "");
  const ordinal = text.match(
    /^(?:我选|选|是)?第?(\d+|[一二两三四五六七八九十])(?:个|条|项)?$/u,
  );
  if (ordinal) {
    const n =
      Number(ordinal[1]) ||
      "零一二三四五六七八九十".indexOf(ordinal[1].replace("两", "二"));
    return choice.options[n - 1];
  }
  const query = lookupText(text);
  if (!query) return null;
  const matched = choice.options.filter((o) =>
    lookupText(o.label).includes(query),
  );
  return matched.length === 1 ? matched[0] : null;
}
