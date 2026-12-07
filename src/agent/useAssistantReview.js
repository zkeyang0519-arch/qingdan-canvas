import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { api } from "../api.js";
import { blockText } from "../canvas/model.js";
import { taskKey } from "../../shared/agent/review.ts";

export const AssistantReviewContext = createContext(null);

export function useAssistantReview({
  account,
  canvas,
  enabled,
  pages,
  objects,
}) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const current = useRef(null);
  const chain = useRef(Promise.resolve());
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const request = useCallback(
    (action = "sync", params = {}) => {
      const scope = current.current;
      if (!scope || scope.controller.signal.aborted)
        return Promise.resolve(false);
      if (action === "sync" && scope.syncing) return scope.syncing;
      const run = async () => {
        if (scope !== current.current) return false;
        if (action !== "sync") setWorking(true);
        try {
          const result = await api(
            "/api/rooms/" + encodeURIComponent(canvas) + "/assistant-review",
            {
              accountId: account,
              method: "POST",
              body: { action, zone, ...params },
              signal: scope.controller.signal,
            },
          );
          if (scope !== current.current) return false;
          if (!result?.settings || !Array.isArray(result.items))
            throw Error("提醒服务暂时不可用");
          if (result.revision >= scope.revision) {
            scope.revision = result.revision;
            setData(result);
          }
          setError("");
          return true;
        } catch (e) {
          if (scope === current.current)
            setError(e.message || "检查未完成，请重试。");
          return false;
        } finally {
          if (scope === current.current && action !== "sync") setWorking(false);
          if (action === "sync") scope.syncing = null;
        }
      };
      const result = (chain.current = chain.current.then(run, run));
      if (action === "sync") scope.syncing = result;
      return result;
    },
    [account, canvas, zone],
  );
  useEffect(() => {
    setData(null);
    setError("");
    setWorking(false);
    if (!enabled || !account || !canvas) return;
    const scope = { controller: new AbortController(), revision: 0 };
    current.current = scope;
    const sync = () => {
      if (!document.hidden) void request();
    };
    const updated = ({ detail }) => {
      if (
        detail.account !== account ||
        detail.room !== canvas ||
        detail.revision <= scope.revision
      )
        return;
      // A notification can arrive while the previous snapshot is in flight.
      const refresh = () => {
        if (current.current === scope && detail.revision > scope.revision)
          sync();
      };
      chain.current.then(refresh, refresh);
    };
    window.addEventListener("qingdan-assistant-review", updated);
    window.addEventListener("online", sync);
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    void request();
    return () => {
      current.current = null;
      scope.controller.abort();
      window.removeEventListener("qingdan-assistant-review", updated);
      window.removeEventListener("online", sync);
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [account, canvas, enabled, request]);
  useEffect(() => {
    if (!enabled || (!data?.next && !error)) return;
    const delay = error
      ? 60000
      : Math.max(15000, data.next - Date.now() + 1500);
    const timer = setTimeout(
      () => {
        if (!document.hidden) void request();
      },
      Math.min(delay, 2147483647),
    );
    const retry = error
      ? setInterval(() => {
          if (!document.hidden) void request();
        }, 120000)
      : null;
    return () => {
      clearTimeout(timer);
      clearInterval(retry);
    };
  }, [enabled, data, error, request]);
  const items = useMemo(() => {
    if (!data?.items.length) return [];
    // The closed capsule only needs task titles. Don't lay out every project
    // on each canvas pointer move just to populate its hover preview.
    if (!pages) {
      const notes = new Map((objects || []).map((o) => [o.id, o]));
      return data.items.flatMap((item) => {
        const note = notes.get(item.noteId);
        const block = note?.blocks?.find((b) => b.id === item.taskId);
        if (!block || block.done) return [];
        if (
          item.reason !== "follow" &&
          item.due !== (block.dueAt ? Date.parse(block.dueAt) : null)
        )
          return [];
        return [
          {
            ...item,
            title: blockText(block).trim() || "待办",
            page: { title: notes.get(note.parentId)?.title || "未分组" },
          },
        ];
      });
    }
    const map = new Map();
    for (const page of pages || [])
      for (const task of page.tasks) {
        if (!task.block.done)
          map.set(taskKey({ noteId: task.note.id, taskId: task.key }), {
            task,
            page,
          });
      }
    return data.items.flatMap((item) => {
      const ref = map.get(taskKey(item));
      if (!ref) return [];
      const { task, page } = ref;
      if (
        item.reason !== "follow" &&
        item.due !== (task.block.dueAt ? Date.parse(task.block.dueAt) : null)
      )
        return [];
      return [
        { ...item, task, page, title: blockText(task.block).trim() || "待办" },
      ];
    });
  }, [data, pages, objects]);
  const unread = items.filter((i) => !i.read && !i.until);
  return { data, items, unread, working, error, request, zone };
}
