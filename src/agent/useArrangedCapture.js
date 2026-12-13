import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import {
  addArrangedTodos,
  captureNoteId,
  panePages,
} from "../canvas/arranged-model.js";
import { loadLibrary } from "../assessment/device.js";
import {
  splitExplanation,
  splitRequest,
  taskEstimate,
} from "./task-breakdown.js";
import { directRequest, modelTargets, snapshotTasks } from "./todo-language.js";
import { normalizeAnswer, prepareOperations } from "./todo-actions.js";
import { runTodoUI } from "./todo-ui.js";
import { checkAssistantConnection } from "./assistant-connection.js";
import { isConversationStatement } from "../../shared/agent/capture-routing.js";
import {
  choiceFromText,
  namedTaskProject,
  singleTaskLookup,
} from "./task-lookup.js";
import {
  matchingTaskTitles,
  projectSearchScope,
} from "../../shared/agent/task-matching.js";

export function localDay(at = new Date()) {
  const d = new Date(at);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}

function readStored(kind, key, fallback) {
  try {
    const value = JSON.parse(window[kind].getItem(key));
    if (Array.isArray(fallback))
      return Array.isArray(value)
        ? value.filter(
            (row) =>
              typeof row?.text === "string" &&
              typeof row.at === "string" &&
              ["user", "assistant"].includes(row.role),
          )
        : fallback;
    return value?.id && value?.pageId && Array.isArray(value.entries)
      ? value
      : fallback;
  } catch {
    return fallback;
  }
}

function dayKey(account, canvas, project, day) {
  return (
    "qingdan.capture.day:" + JSON.stringify([account, canvas, project, day])
  );
}

const originOf = (round) => round?.originId ?? round?.pageId;
const selectionChanged =
  "所选待办已变化或暂不可编辑，请重新选择。未执行本轮操作。";

function handoffStillValid(workspace, canvas, round) {
  if (workspace.readOnly) return false;
  const page = panePages(workspace.current.current, canvas).pages.find(
    (p) => p.id === round.pageId,
  );
  if (!page) return false;
  const latest = new Map(snapshotTasks(page).map((t) => [t.id, t]));
  return round.snapshot.every((t) => {
    if (!t.selected) return true;
    const task = latest.get(t.id);
    return task && !task.locked && task.stamp === t.stamp;
  });
}

function withQuestion(round, text) {
  const after = round.entries.length;
  return [
    ...(round.questions || []).filter((q) => q.after !== after),
    { after, text: text.slice(0, 1500) },
  ].slice(-12);
}

function recentHistory(account, canvas, project, today, cache) {
  const prefix =
    "qingdan.capture.day:" +
    JSON.stringify([account, canvas, project]).slice(0, -1) +
    ',"';
  const latestKey = dayKey(account, canvas, project, today);
  const rowsFor = (key) =>
    (cache.get(key) ?? readStored("localStorage", key, [])).filter(
      (row) => !row.localOnly,
    );
  let rows = rowsFor(latestKey).slice(-12);
  if (rows.length < 12) {
    const keys = new Set(cache.keys());
    try {
      for (let i = 0; i < localStorage.length; i++)
        keys.add(localStorage.key(i));
    } catch {}
    for (const key of [...keys]
      .filter((key) => key?.startsWith(prefix) && key < latestKey)
      .sort()
      .reverse()) {
      rows = [...rowsFor(key).slice(-(12 - rows.length)), ...rows];
      if (rows.length === 12) break;
    }
  }
  return rows.map(({ role, text }) => ({ role, text: text.slice(0, 2000) }));
}

export function useArrangedCapture({
  account,
  canvas,
  page,
  pages = [],
  workspace,
  onTodosAdded,
  onProjectCreated,
  workspaceActions,
  inbox,
  taskAPI,
  target,
  onClose,
  onLocate,
  isPanelOpen,
  enabled = true,
  request = api,
}) {
  const pendingKey = (id) =>
    "qingdan.capture.pending:" +
    JSON.stringify(id ? [account, canvas, id] : [account, canvas]);
  const parked = useRef(new Map());
  function storedJob(id) {
    if (!id) return null;
    const saved =
      parked.current.get(id) ??
      readStored("sessionStorage", pendingKey(id), null);
    if (saved && originOf(saved) === id) return saved;
    const legacy = readStored("sessionStorage", pendingKey(), null);
    return originOf(legacy) === id ? legacy : null;
  }
  const [job, setJob] = useState(() => storedJob(page?.id));
  const current = useRef(job);
  const live = useRef(null);
  live.current = {
    workspace,
    onTodosAdded,
    onProjectCreated,
    workspaceActions,
    inbox,
    taskAPI,
    page,
    onClose,
    onLocate,
  };
  const applying = useRef(false);
  const [committing, setCommitting] = useState(false);
  const [notice, setNotice] = useState("");
  const [connection, setConnection] = useState(null);
  const inspection = useRef(null);
  const [date, setDate] = useState(() => localDay());
  const [historyVersion, refreshHistory] = useState(0);
  const cache = useRef(new Map());
  const targetId = page?.id ?? originOf(job);
  const visibleJob = job && originOf(job) === targetId ? job : null;
  const targetTitle = visibleJob?.pageTitle ?? page?.title;
  const logKey = dayKey(account, canvas, targetId, date);
  if (targetId && !cache.current.has(logKey))
    cache.current.set(logKey, readStored("localStorage", logKey, []));
  const history = cache.current.get(logKey) ?? [];

  useEffect(() => {
    setConnection(null);
    return () => {
      inspection.current?.abort();
      inspection.current = null;
    };
  }, [account, canvas, enabled, job, isPanelOpen]);

  async function checkConnection() {
    if (!enabled || !job?.error || job.plan || inspection.current) return;
    const controller = new AbortController();
    inspection.current = controller;
    const active = () => !controller.signal.aborted && current.current === job;
    setConnection({ checking: true });
    try {
      const report = await checkAssistantConnection(
        request,
        { canvasId: canvas, sectionId: originOf(job) },
        {
          accountId: account,
          signal: controller.signal,
          isCurrentSession: active,
        },
      );
      if (active()) setConnection(report);
    } catch (error) {
      if (active()) setConnection({ message: error.message });
    } finally {
      if (inspection.current === controller) inspection.current = null;
    }
  }

  function persistJob(next, id = originOf(next ?? current.current)) {
    if (!id) return;
    if (next) parked.current.set(id, next);
    else parked.current.delete(id);
    try {
      if (next) sessionStorage.setItem(pendingKey(id), JSON.stringify(next));
      else sessionStorage.removeItem(pendingKey(id));
      if (originOf(readStored("sessionStorage", pendingKey(), null)) === id)
        sessionStorage.removeItem(pendingKey());
    } catch {
      setNotice("浏览器存储不可用，请在本页完成这轮整理。");
    }
  }

  function saveJob(next) {
    persistJob(next);
    current.current = next;
    setJob(next);
  }

  useEffect(() => {
    setNotice("");
    if (!targetId || originOf(current.current) === targetId) return;
    const saved = storedJob(targetId);
    if (saved) saveJob(saved);
  }, [targetId]);

  function record(project, message) {
    const key = dayKey(account, canvas, project, localDay(message.at));
    const stored = readStored("localStorage", key, []);
    const rows = new Map(
      [...stored, ...(cache.current.get(key) || [])].map((row) => [
        row.id,
        row,
      ]),
    );
    rows.set(message.id, message);
    const next = [...rows.values()].sort((a, b) => a.at.localeCompare(b.at));
    cache.current.set(key, next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      setNotice("随记暂时保留在本页，浏览器存储空间不足。");
    }
    refreshHistory((n) => n + 1);
  }

  useEffect(() => {
    function receive(event) {
      if (event.key === logKey || event.key === null) {
        cache.current.delete(logKey);
        refreshHistory((n) => n + 1);
      }
    }
    window.addEventListener("storage", receive);
    return () => window.removeEventListener("storage", receive);
  }, [logKey]);

  function receipt(
    round,
    text,
    noteIds = [],
    operations = false,
    localOnly = false,
    extra = {},
  ) {
    record(originOf(round), {
      id: round.id + ":reply",
      role: "assistant",
      text,
      ...extra,
      ...(localOnly && { localOnly: true }),
      at: new Date().toISOString(),
      ...(noteIds.length && { noteIds, timeZone: round.timeZone, operations }),
    });
    if (live.current.page?.id === originOf(round)) setNotice(text);
    saveJob(null);
    if (noteIds.length) live.current.onTodosAdded?.(round.pageId, noteIds);
  }

  function ask(round, text) {
    record(originOf(round), {
      id: round.id + ":question:" + round.entries.length,
      role: "assistant",
      text,
      at: new Date().toISOString(),
    });
    saveJob({
      ...round,
      questions: withQuestion(round, text),
      awaitingReply: true,
      plan: null,
      review: null,
      error: null,
    });
  }

  async function ratingsFor(pageId) {
    const library = await loadLibrary(account, canvas, pageId).catch(
      () => null,
    );
    return { library, taskAPI: live.current.taskAPI };
  }

  async function apply(round, plan, latest, approved = false) {
    const { workspace, taskAPI } = live.current;
    if (!latest()) return;
    if (round.handoff && !handoffStillValid(workspace, canvas, round)) {
      receipt(round, selectionChanged, [], false, true);
      return;
    }
    const commands = plan.commands ?? [];
    if (plan.needsClarification) {
      ask(round, plan.text);
      return;
    }
    const outside = originOf(round) !== round.pageId;
    if (
      !commands.length &&
      !plan.tasks.some((t) => t.parent) &&
      ((!outside && !round.handoff) || !plan.tasks.length)
    ) {
      if (
        plan.tasks.length &&
        !addArrangedTodos(workspace, canvas, round.pageId, plan.tasks, round.id)
      )
        throw Error("当前项目暂时无法写入，请检查锁定或同步状态后重试。");
      const ids = plan.tasks.map((_, i) => captureNoteId(round.id, i));
      receipt(
        round,
        ids.length
          ? "已加入「" +
              round.pageTitle +
              "」未完成清单，共 " +
              ids.length +
              " 项。"
          : plan.text,
        ids,
      );
      return;
    }
    if (workspace.readOnly) throw Error("清单目前只读，未执行本轮操作。");
    const ratings =
      !plan.local && plan.tasks.some((t) => t.parent)
        ? await ratingsFor(round.pageId)
        : null;
    if (!latest()) return;
    const before = workspace.current.current;
    const change = prepareOperations(
      before,
      canvas,
      round,
      plan,
      round.answers,
      ratings,
      { inbox: live.current.inbox, room: live.current.workspaceActions?.room },
    );
    if (change.skipped) {
      const { reason, keepParent } = change.skipped;
      if (keepParent && !commands.length && !approved && !round.handoff) {
        if (outside)
          return apply(round, { ...plan, tasks: [keepParent] }, latest);
        if (
          !addArrangedTodos(
            workspace,
            canvas,
            round.pageId,
            [keepParent],
            round.id,
          )
        )
          throw Error("当前项目暂时无法写入，请检查锁定或同步状态后重试。");
        receipt(round, "已加入「" + keepParent.title + "」。", [
          captureNoteId(round.id, 0),
        ]);
      } else if (change.skipped.question) ask(round, change.skipped.question);
      else receipt(round, reason, [], false, true);
      return;
    }
    if (!change.ui && change.next === before) {
      receipt(round, "当前清单已经符合要求，没有重复修改。");
      return;
    }
    if (
      !approved &&
      (change.approve || ((outside || round.handoff) && change.next !== before))
    ) {
      saveJob({
        ...round,
        plan,
        review: {
          lines: change.lines,
          signature: change.signature,
          scope: change.scope ?? round.pageTitle,
        },
        error: null,
      });
      return;
    }
    if (approved && change.signature !== round.review?.signature)
      throw Error("清单或操作范围已变化，请重新核对。");
    if (change.ui) {
      const text = await runTodoUI(change.ui, {
        account,
        pageId: round.pageId,
        request,
        live,
        latest,
      });
      if (latest())
        receipt(round, text, [], false, !!change.localOnly, {
          ...(change.ui.formatted && { formatted: true }),
          ...(change.ui.hits?.length && { hits: change.ui.hits }),
        });
      return;
    }
    if (taskAPI?.current?.canApplyAssistant?.() === false)
      throw Error("请先结束正在进行的编辑，确认后再试。");
    if (!latest() || workspace.current.current !== before)
      throw Error("清单已更新，请重试。");
    // Exactly one shared edit, so no partial application and one undo step.
    workspace.update((s) => (s === before ? change.next : s));
    if (workspace.current.current === before)
      throw Error("未能写入清单，请检查同步状态。");
    const childCount = plan.tasks.filter((t) => t.parent).length;
    const text =
      childCount && !commands.length
        ? "已创建 " +
          plan.tasks.length +
          " 项，其中 " +
          childCount +
          " 项为子待办。"
        : change.lines.length <= 4
          ? "已处理 · " + change.lines.join("\n")
          : "已完成这批清单操作。\n" +
            change.lines.slice(0, 3).join("\n") +
            "\n…";
    if (change.createdProject) {
      const destination = change.createdProject;
      // If a background round finishes after the user changed projects, leave
      // their view alone. Keep their original request and reply together.
      if (live.current.page?.id === round.pageId)
        live.current.onProjectCreated?.(destination.id);
      receipt(round, text);
      if (change.created.length)
        live.current.onTodosAdded?.(destination.id, change.created);
      return;
    }
    receipt(
      round,
      (outside ? "「" + round.pageTitle + "」" + "\n" : "") +
        (change.summary ?? text),
      change.created,
      true,
      !!change.localOnly,
    );
    if (!change.created.length && change.effects.length)
      taskAPI?.current?.revealChanges?.(round.pageId, change.effects);
  }

  function problem(round, plan, error) {
    if (error.clarification) {
      // Quoted text can also be a paraphrase. If the local lookup failed,
      // give the model the current project's candidates before asking again.
      if (
        plan?.local &&
        !round.useModel &&
        round.snapshot?.length &&
        singleTaskLookup(round.scopedText ?? round.entries[0].text)
      ) {
        saveJob({
          ...round,
          useModel: true,
          plan: null,
          review: null,
          error: null,
        });
        return;
      }
      ask(round, error.message);
      return;
    }
    if (error.choice) {
      saveJob({
        ...round,
        plan,
        review: { choice: error.choice },
        error: null,
      });
      return;
    }
    saveJob({
      ...round,
      plan,
      review: null,
      error: error.message || "处理失败，请重试。",
    });
  }

  async function approve() {
    const round = current.current;
    if (!enabled || !round?.review?.signature || applying.current) return;
    applying.current = true;
    setCommitting(true);
    const latest = () => current.current === round;
    try {
      await apply(round, round.plan, latest, true);
    } catch (error) {
      if (latest()) problem(round, round.plan, error);
    } finally {
      applying.current = false;
      setCommitting(false);
    }
  }
  useEffect(() => {
    if (!enabled || !job || job.error || job.review || job.awaitingReply)
      return;
    const abort = new AbortController();
    const latest = () => !abort.signal.aborted && current.current === job;
    async function process() {
      let plan = job.plan;
      try {
        if (!latest()) return;
        if (
          job.handoff &&
          !handoffStillValid(live.current.workspace, canvas, job)
        ) {
          receipt(job, selectionChanged, [], false, true);
          return;
        }
        if (!plan) {
          const local = job.useModel ? null : directRequest(job);
          const split = !local && splitRequest(job);
          if (split?.target) {
            const { library, taskAPI } = await ratingsFor(job.pageId);
            if (!latest()) return;
            const parent = panePages(
              live.current.workspace.current.current,
              canvas,
            )
              .pages.find((p) => p.id === job.pageId)
              ?.tasks.find(
                (t) =>
                  t.key === split.target.id &&
                  t.note.id === split.target.noteId,
              );
            if (!parent || parent.locked || parent.block.done) {
              ask(job, "想拆解哪一条未完成且可编辑的待办？");
              return;
            }
            const reason = splitExplanation(
              taskEstimate(parent, job.pageId, library, taskAPI),
            );
            if (reason) {
              receipt(
                job,
                "「" + split.target.title + "」" + reason,
                [],
                false,
                true,
              );
              return;
            }
          }
          const queryModel = (targets, lookupPass = false) =>
            request("/api/agent/chat/arranged-capture", {
              method: "POST",
              accountId: account,
              signal: abort.signal,
              isCurrentSession: latest,
              body: {
                canvasId: canvas,
                sectionId: originOf(job),
                title: job.pageTitle,
                roundId: job.id,
                timeZone: job.timeZone,
                entries: job.entries,
                history: job.history,
                ...(job.questions?.length && { questions: job.questions }),
                ...(job.handoff && { handoff: true }),
                ...(lookupPass && { lookupPass: true }),
                ...(targets ? { targets } : { pending: job.pending }),
              },
            });
          let visible = !local && job.snapshot ? modelTargets(job) : undefined;
          let answer = local ?? (await queryModel(visible));
          if (!latest()) return;
          let terms = answer?.lookupTerms ?? [];
          // A provider can ask for a target by description before it asks
          // for more candidates. Search the unseen part of this project first.
          const onlyCommand =
            answer?.commands?.length === 1 && answer.commands[0];
          const named =
            onlyCommand &&
            ["find", "complete", "reopen"].includes(onlyCommand.op) &&
            onlyCommand.target?.startsWith("name:") &&
            onlyCommand.target.slice(5);
          if (
            visible &&
            named &&
            !terms.length &&
            !matchingTaskTitles(job.snapshot, named).length
          )
            terms = [named];
          if (
            visible &&
            terms.length &&
            !answer.tasks?.length &&
            (!answer.commands?.length || named)
          ) {
            const seen = new Set(visible.map((t) => t.ref));
            const expanded = modelTargets(job, terms, seen);
            if (
              expanded.length &&
              (expanded.some((t) => !seen.has(t.ref)) ||
                (expanded.length < visible.length &&
                  terms.some(
                    (term) => matchingTaskTitles(expanded, term).length,
                  )))
            ) {
              visible = expanded;
              answer = await queryModel(visible, true);
            }
          }
          if (!latest()) return;
          if (
            !Array.isArray(answer?.tasks) ||
            (!local && typeof answer.text !== "string")
          )
            throw Error("助手回复不完整，请重试。");
          const refs = new Set(visible?.map((t) => t.ref));
          if (
            visible &&
            [
              ...answer.tasks.map((t) => t.parent),
              ...(answer.commands || []).flatMap((c) => [
                c.target?.replace(/^(?:openChildren|children|tree):/, ""),
                ...(["before", "after", "nest", "insertReference"].includes(
                  c.op,
                )
                  ? [c.value]
                  : []),
              ]),
            ].some((ref) => /^t\d+$/.test(ref) && !refs.has(ref))
          ) {
            ask(job, "还没能定位到对应的待办。能再说一个关键词或项目名吗？");
            return;
          }
          plan = {
            ...normalizeAnswer(answer, job.timeZone, job),
            local: !!local,
          };
          // A lookup that exhausted the current project can offer real
          // project-qualified choices. Never replace an ambiguity question
          // about candidates the assistant already found here.
          if (
            !local &&
            job.snapshot &&
            !plan.commands.length &&
            !plan.tasks.length &&
            (answer.lookupTerms?.length ||
              /没(?:有)?找到|未找到|找不到|没有匹配/u.test(plan.text))
          ) {
            const lookup = singleTaskLookup(
              job.scopedText ?? job.entries[0].text,
            );
            if (
              lookup &&
              job.entries.length === 1 &&
              !job.scopeExplicit &&
              !matchingTaskTitles(job.snapshot, lookup.query).length
            ) {
              plan = {
                text: plan.text,
                tasks: [],
                commands: [
                  { op: lookup.op, target: "name:" + lookup.query, value: "" },
                ],
                lookupTerms: answer.lookupTerms || terms,
                local: false,
                confirm: true,
              };
            } else if (answer.lookupTerms?.length) {
              const found = [
                ...new Set(
                  answer.lookupTerms.flatMap((term) =>
                    matchingTaskTitles(job.snapshot, term).map((t) => t.title),
                  ),
                ),
              ];
              const lead = "在「" + job.pageTitle + "」";
              plan.text = found.length
                ? lead +
                  "找到这些相关待办：" +
                  found
                    .slice(0, 5)
                    .map((t) => "「" + t + "」")
                    .join("、") +
                  "。你指的是哪一项？"
                : lead +
                  "查看的待办里没找到与「" +
                  answer.lookupTerms[0] +
                  "」匹配的内容。还有别的关键词吗？";
              plan.needsClarification = true;
            }
          }
          if (
            split &&
            !split.target &&
            plan.tasks.length > 1 &&
            plan.tasks.every((t) => !t.parent)
          ) {
            ask(job, "这些子项应该放在哪条待办下面？");
            return;
          }
          if (
            !plan.commands.length &&
            plan.tasks.length &&
            plan.tasks.every((t) => !t.parent) &&
            (split?.target || /子待办|子任务/.test(job.entries.at(-1).text)) &&
            !/不要|取消|不用|不需要|独立待办/.test(job.entries.at(-1).text)
          ) {
            const matches =
              job.snapshot?.filter(
                (t) => t.title && job.entries.at(-1).text.includes(t.title),
              ) || [];
            const parent =
              split?.target?.ref ||
              job.focus ||
              (matches.length === 1 && matches[0].ref);
            if (
              !parent ||
              job.snapshot?.some(
                (t) =>
                  t.ref === parent &&
                  plan.tasks.some((n) => n.title === t.title),
              )
            ) {
              ask(job, "要把这些子项加到哪条待办下面？可以说标题里的关键词。");
              return;
            }
            plan.tasks = plan.tasks.map((t) => ({ ...t, parent }));
          }
          persistJob({ ...job, plan });
        }
        await apply(job, plan, latest);
      } catch (error) {
        if (latest()) problem(job, plan, error);
      }
    }
    void process();
    return () => abort.abort();
  }, [job, account, canvas, enabled, request]);

  function chooseOption(round, option, entries = round.entries) {
    const choice = round.review.choice;
    if (!option.pageId) {
      saveJob({
        ...round,
        entries,
        review: null,
        answers: { ...round.answers, [choice.slot]: option.id },
      });
      return;
    }
    const dest = panePages(
      live.current.workspace.current.current,
      canvas,
    ).pages.find((p) => p.id === option.pageId);
    const snapshot = dest && snapshotTasks(dest, [option.taskId]);
    const row = snapshot?.find((t) => t.id === option.taskId);
    if (!row || row.stamp !== option.stamp) {
      ask(round, "候选待办已发生变化，请重新说明要处理哪一项。");
      return;
    }
    const command = round.plan.commands[0];
    saveJob({
      ...round,
      entries,
      originId: originOf(round),
      pageId: dest.id,
      pageTitle: dest.title,
      snapshot,
      focus: row.ref,
      scopeExplicit: true,
      review: null,
      answers: { [choice.slot]: row.id },
      plan: {
        ...round.plan,
        confirm: true,
        commands: [{ ...command, target: row.ref }],
      },
    });
  }

  function submit(input) {
    const text = input.trim();
    if (!enabled || !text || applying.current || !page) return false;
    const previous =
      originOf(current.current) === page.id
        ? current.current
        : storedJob(page.id);
    // An unrelated greeting or progress report must not retry an earlier failed
    // instruction. Its original words remain in history; real clarifications resume.
    const prior =
      previous?.error &&
      !previous.plan &&
      !previous.questions?.length &&
      isConversationStatement(text)
        ? null
        : previous;
    if (
      prior &&
      /^(?:取消|取消操作|算了|停止整理|不要执行)[。！!]*$/.test(text)
    ) {
      if (current.current !== prior) saveJob(prior);
      receipt(prior, "已取消，本轮没有修改清单。");
      return true;
    }
    const at = new Date().toISOString();
    const entries = [...(prior?.entries || []), { text, at }];
    if (
      entries.length > 50 ||
      entries.reduce((n, item) => n + item.text.length, 0) > 12000
    ) {
      setNotice("这一轮最多容纳 12000 字和 50 条消息，请缩短补充内容。");
      return false;
    }
    const today = localDay(at);
    const scope = namedTaskProject(text, pages, page);
    let source = scope?.page;
    if (
      prior?.awaitingReply &&
      !scope &&
      (prior.missingScope || /项目|灵感板/.test(prior.questions?.at(-1)?.text))
    ) {
      const name = text
        .replace(/^(?:我指的是|是|在|属于)/u, "")
        .replace(/(?:这[个块]|那[个块])?(?:项目|灵感板)(?:里|中)?$/u, "")
        .replace(/^[「“『"](.+)[」”』"]$/u, "$1")
        .trim();
      const matches = pages.filter((p) => p.title === text || p.title === name);
      if (matches.length === 1) source = matches[0];
    }
    const destination = source || page;
    const focus = target?.pageId === destination.id ? target.id : null;
    // A group is a single explicit handoff. Never drop a missing task or
    // quietly redirect this selection to another project or pending job.
    let handoff;
    if (target?.ids) {
      if (prior) {
        setNotice("请先完成或取消上一轮，再提交所选待办。");
        return false;
      }
      if (target.ids.length > 100) {
        setNotice("一次最多交给助手 100 项待办，请分批选择。");
        return false;
      }
      const livePage = panePages(workspace.current.current, canvas).pages.find(
        (p) => p.id === target.pageId,
      );
      if (
        !livePage ||
        target.pageId !== page.id ||
        destination.id !== page.id ||
        scope?.problem ||
        workspace.readOnly
      ) {
        setNotice(selectionChanged);
        return false;
      }
      handoff = snapshotTasks(livePage, target.ids);
      const selected = handoff.filter((t) => t.selected);
      if (
        selected.length !== target.ids.length ||
        selected.some((t) => t.locked || t.done !== target.done)
      ) {
        setNotice(selectionChanged);
        return false;
      }
    }
    if (
      prior?.handoff &&
      ((source && source.id !== prior.pageId) || scope?.problem)
    ) {
      setNotice("这批待办属于原项目，请先取消本轮再切换目标。");
      return false;
    }
    const next = prior || {
      id: crypto.randomUUID(),
      originId: page.id,
      pageId: (source || page).id,
      pageTitle: (source || page).title,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      history: recentHistory(account, canvas, page.id, today, cache.current),
    };
    setNotice("");
    setDate(today);
    record(originOf(next), {
      id: next.id + ":" + entries.length,
      role: "user",
      text,
      at,
    });
    const round = {
      ...next,
      entries,
      awaitingReply: false,
      error: null,
      plan: null,
      review: null,
      answers: {},
    };
    if (prior?.review?.choice) {
      const choice = prior.review.choice;
      const picked = choiceFromText(choice, text);
      if (picked) {
        chooseOption(prior, picked, entries);
        return true;
      }
      round.questions = withQuestion(
        prior,
        [
          choice.name,
          ...choice.options.map((o, i) => i + 1 + ". " + o.label),
        ].join("\n"),
      );
    }
    if (!source && (scope || prior?.missingScope)) {
      round.missingScope = true;
      ask(round, scope?.problem || "请指定要操作的项目名称。");
      return true;
    }
    if (source) {
      round.pageId = source.id;
      round.pageTitle = source.title;
      round.scopeExplicit = true;
      round.scopedText = scope?.text;
      round.missingScope = false;
    } else if (["all", "others"].includes(projectSearchScope([{ text }]))) {
      round.scopeExplicit = false;
    }
    if (handoff) {
      round.snapshot = handoff;
      round.handoff = true;
    } else if (!round.snapshot || (source && source.id !== prior?.pageId)) {
      const dest = source || page;
      round.snapshot = snapshotTasks(
        dest,
        focus
          ? [focus]
          : dest.id === page.id
            ? (taskAPI?.current?.selectedTasks?.() ?? [])
            : [],
      );
      round.focus = round.snapshot.find((t) => t.id === focus)?.ref;
    } else if (
      focus &&
      round.pageId === page.id &&
      round.snapshot.some((t) => t.id === focus)
    ) {
      round.snapshot = round.snapshot.map((t) => ({
        ...t,
        selected: t.id === focus,
      }));
      round.focus = round.snapshot.find((t) => t.selected).ref;
    }
    saveJob(round);
    return true;
  }

  return {
    job: visibleJob,
    history,
    historyVersion,
    date,
    setDate,
    targetId,
    targetTitle,
    notice,
    connection,
    checkConnection,
    submit,
    committing,
    approve,
    choose: (id) => {
      const round = current.current;
      const choice = round?.review?.choice;
      const option = choice?.options.find((t) => t.id === id);
      if (option) chooseOption(round, option);
    },
    cancel: () => {
      if (
        (current.current?.review || current.current?.awaitingReply) &&
        !applying.current
      )
        receipt(current.current, "已取消，本轮没有修改清单。");
    },
    retry: () => {
      if (current.current?.error) saveJob({ ...current.current, error: null });
    },
    finish: () => {
      if (current.current?.error) {
        saveJob(null);
        setNotice("原话已保留在当天随记。");
      }
    },
  };
}
