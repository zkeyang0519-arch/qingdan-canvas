import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  loadLibrary,
  subscribe,
  reservePrompt,
  writeCase,
  pruneCases,
  dayKey,
} from "./device.js";
import { describeTask, evaluateTask } from "./rules.js";

const empty = { enabled: false, records: [], count: 0, ready: false };
export function useLibrary(account, room, project) {
  const key = JSON.stringify([account, room, project]);
  const [state, setState] = useState(null);
  useEffect(() => {
    if (!account) return;
    let request = 0;
    const refresh = () => {
      const id = ++request;
      loadLibrary(account, room, project)
        .then((data) => {
          if (id === request) setState({ key, ...data, ready: true });
        })
        .catch((error) => {
          if (id === request) setState({ key, ...empty, error: error.message });
        });
    };
    const stop = subscribe(account, refresh);
    refresh();
    return () => {
      request++;
      stop();
    };
  }, [key, account, room, project]);
  return state?.key === key ? state : empty;
}

export function useAssessment({
  account,
  room,
  page,
  workspace,
  blocked,
  moving,
  onToast,
}) {
  const project = page?.id;
  const online =
    ["saved", "saving", "uploading"].includes(workspace.status) &&
    !workspace.readOnly;
  const library = useLibrary(
    account,
    online ? room : null,
    online ? project : null,
  );
  const enabled = online && library.enabled;
  const scope = { account, room, project, epoch: library.epoch };
  const key = JSON.stringify([account, room, project, library.epoch, enabled]);
  const [session, setSession] = useState(null);
  const [candidate, setCandidate] = useState(null);
  const [offer, setOffer] = useState(null);
  const live = useRef(null);
  useEffect(() => {
    setSession(null);
  }, [key]);
  const personal =
    workspace.profiles?.length === 1 &&
    workspace.profiles[0].userId === account;
  const rows = useMemo(() => {
    const result = new Map();
    if (!account) return result;
    const records = new Map(library.records.map((r) => [r.id, r]));
    for (const task of page?.tasks || []) {
      const subject = describeTask(task);
      const stored = records.get(task.key);
      const record =
        enabled &&
        stored?.revision === subject.revision &&
        (!stored.completedAt || stored.completedAt === subject.completedAt)
          ? stored
          : null;
      const local = session?.key === key && session.items.get(task.key);
      const correction =
        record?.correction ??
        (local?.revision === subject.revision ? local.correction : null);
      const estimate = evaluateTask(subject.text, correction);
      result.set(task.key, {
        subject,
        record,
        estimate,
        mine: personal || !!record?.mine,
      });
    }
    return result;
  }, [account, library.records, page?.tasks, enabled, key, session, personal]);
  const records = [...rows.values()].map((r) => r.record).filter(Boolean);
  useLayoutEffect(() => {
    live.current = { key, rows, enabled, blocked, workspace };
    return () => {
      live.current = null;
    };
  });
  function valid(s) {
    const current = live.current;
    const item = current?.rows.get(s.id)?.subject;
    return (
      current?.key === key &&
      item?.revision === s.revision &&
      item?.completedAt === s.completedAt
    );
  }

  // A reopened or edited task must never be counted as the previous attempt.
  useEffect(() => {
    if (!enabled || workspace.status !== "saved") return;
    const stale = library.records.filter((r) => !rows.get(r.id)?.record);
    if (!stale.length) return;
    const timer = setTimeout(
      () =>
        pruneCases(
          scope,
          stale,
          () =>
            live.current?.key === key &&
            live.current.workspace.status === "saved" &&
            stale.every((r) => !live.current.rows.get(r.id)?.record),
        ).catch(() => {}),
      350,
    );
    return () => clearTimeout(timer);
  }, [key, workspace.status, rows, library.records, enabled]);

  function completed(task) {
    const before = rows.get(task.key);
    if (
      !enabled ||
      task.block.done ||
      !before?.mine ||
      blocked ||
      library.lastPrompt === dayKey() ||
      !before.subject.text.replace("。", "").trim()
    )
      return;
    const block = workspace.current.current.objects
      .find((o) => o.id === task.note.id)
      ?.blocks.find((b) => b.id === task.key);
    if (!block?.done || !block.completedAt) return;
    const subject = { ...before.subject, completedAt: block.completedAt };
    const uncertain =
      before.estimate.difficulty.missing > 0 ||
      before.estimate.complexity.missing > 0;
    setCandidate((old) =>
      old?.key === key && old.uncertain && !uncertain
        ? old
        : { key, subject, uncertain, estimate: before.estimate, day: dayKey() },
    );
  }

  const ready = workspace.status === "saved" && !moving && !blocked;
  useEffect(() => {
    if (!candidate) return;
    const { subject } = candidate;
    if (
      !enabled ||
      candidate.key !== key ||
      !valid(subject) ||
      !rows.get(subject.id)?.mine
    ) {
      setCandidate(null);
      return;
    }
    if (!ready) return;
    const eligible = () =>
      live.current?.key === key &&
      !live.current.blocked &&
      live.current.workspace.status === "saved" &&
      live.current.rows.get(subject.id)?.mine &&
      valid(subject) &&
      candidate.day === dayKey() &&
      !document.hidden;
    const timer = setTimeout(
      async () => {
        try {
          if (
            eligible() &&
            (await reservePrompt(scope, eligible)) &&
            eligible()
          )
            setOffer(candidate);
        } catch {
          /* A local storage failure never interrupts completion. */
        } finally {
          setCandidate((old) => (old === candidate ? null : old));
        }
      },
      candidate.uncertain ? 150 : 650,
    );
    return () => clearTimeout(timer);
  }, [candidate, ready, key, enabled, rows]);

  const offered = rows.get(offer?.subject.id);
  const visible =
    offer &&
    offer.key === key &&
    enabled &&
    offered?.mine &&
    offered.subject.revision === offer.subject.revision &&
    offered.subject.completedAt === offer.subject.completedAt &&
    offer.day === dayKey();
  useEffect(() => {
    if (offer && !visible) setOffer(null);
  }, [offer, visible]);
  async function save(subject, patch) {
    if (!valid(subject)) throw Error("待办已变化，请重新打开。");
    if (!enabled) {
      if (!patch?.correction) throw Error("请先开启本机经验库。");
      setSession((old) => {
        const items = new Map(old?.key === key ? old.items : []);
        items.set(subject.id, {
          revision: subject.revision,
          correction: patch.correction,
        });
        return { key, items };
      });
      return;
    }
    await writeCase(scope, subject, patch, () => valid(subject));
    if (!patch && offer?.subject.id === subject.id) setOffer(null);
  }
  return {
    rows,
    account,
    records,
    enabled,
    online,
    personal,
    library,
    key,
    save,
    completed,
    onToast,
    offer: visible ? offer : null,
    dismiss: () => setOffer(null),
  };
}
