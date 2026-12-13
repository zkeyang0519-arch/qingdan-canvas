import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api.js";

const endpoint = "/api/profile/web-updates";

// Unsent receipts live under separate keys so concurrent tabs never overwrite
// each other's progress. Only IDs are cached, never account or room content.
function receipt(account, id, action) {
  try {
    const key = "qingdan.web-updates.pending:" + JSON.stringify([account, id]);
    if (action === "save") localStorage.setItem(key, "1");
    if (action === "clear") localStorage.removeItem(key);
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function useWebUpdates(account, trigger) {
  const [items, setItems] = useState(null);
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(false);
  const queued = useRef(new Set());
  const signalKey = "qingdan.web-updates.changed:" + account;
  const generation = useRef(0);

  const flush = useCallback(
    async (ids) => {
      try {
        await api(endpoint, {
          accountId: account,
          method: "POST",
          body: { action: "read", ids },
        });
      } catch {
        setPending(true);
        return;
      }
      for (const id of ids) {
        queued.current.delete(id);
        receipt(account, id, "clear");
      }
      setPending(queued.current.size > 0);
      try {
        localStorage.setItem(signalKey, crypto.randomUUID());
      } catch {
        /* A focus refresh also picks up the server receipt. */
      }
    },
    [account, signalKey],
  );

  const read = useCallback(
    (posts) => {
      const ids = posts
        .filter((p) => p.unread && !queued.current.has(p.id))
        .map((p) => p.id);
      if (!ids.length) return;
      for (const id of ids) {
        queued.current.add(id);
        receipt(account, id, "save");
      }
      setItems(
        (list) =>
          list?.map((p) =>
            ids.includes(p.id) ? { ...p, unread: false } : p,
          ) ?? null,
      );
      void flush(ids);
    },
    [account, flush],
  );

  const refresh = useCallback(async () => {
    const request = ++generation.current;
    try {
      const data = await api(endpoint, { accountId: account });
      if (request !== generation.current) return;
      if (!Array.isArray(data.items)) throw Error("invalid updates");
      const retry = [];
      for (const p of data.items) {
        if (!p.unread) {
          queued.current.delete(p.id);
          receipt(account, p.id, "clear");
        } else if (queued.current.has(p.id) || receipt(account, p.id)) {
          queued.current.add(p.id);
          retry.push(p.id);
          p.unread = false;
        }
      }
      // A GET started before a local read must not resurrect its red dot.
      setItems((previous) =>
        data.items.map((p) => {
          const old = previous?.find((v) => v.id === p.id);
          return old
            ? {
                ...p,
                unread: p.unread && old.unread,
                shown: p.shown || old.shown,
              }
            : p;
        }),
      );
      setError(false);
      if (retry.length) void flush(retry);
      else setPending(false);
    } catch {
      if (request === generation.current) setError(true);
    }
  }, [account, flush]);

  useEffect(() => {
    // Never block opening the app, or contact the updates API behind its cover.
    const gate = trigger.current?.closest(".opening-gate");
    const load = () => {
      if (!document.hidden && (!gate || gate.dataset.phase === "entered"))
        void refresh();
    };
    const observer = gate ? new window.MutationObserver(load) : null;
    observer?.observe(gate, {
      attributes: true,
      attributeFilter: ["data-phase"],
    });
    const changed = (e) => {
      if (e.key === signalKey) load();
    };
    load();
    window.addEventListener("online", load);
    window.addEventListener("focus", load);
    window.addEventListener("storage", changed);
    document.addEventListener("visibilitychange", load);
    const timer = setInterval(load, 10 * 60 * 1000);
    return () => {
      generation.current++;
      observer?.disconnect();
      clearInterval(timer);
      window.removeEventListener("online", load);
      window.removeEventListener("focus", load);
      window.removeEventListener("storage", changed);
      document.removeEventListener("visibilitychange", load);
    };
  }, [trigger, refresh, signalKey]);
  return { items, read, refresh, error, pending };
}

// Automatic displays get one quiet opportunity on entry. A foreground refresh,
// ongoing edit, open menu or late response should leave only the dot.
export function useEntryNotice({
  account,
  items,
  ready,
  skip,
  trigger,
  announce,
}) {
  const attempted = useRef(false);
  const active = useRef(false);
  const callback = useRef(announce);
  callback.current = announce;
  useEffect(() => {
    const interact = (e) => {
      if (
        trigger.current?.closest("[inert]") ||
        e.target?.closest?.(".opening-cover")
      )
        return;
      active.current = true;
    };
    const events = ["pointerdown", "keydown", "wheel", "compositionstart"];
    for (const type of events) window.addEventListener(type, interact, true);
    return () => {
      for (const type of events)
        window.removeEventListener(type, interact, true);
    };
  }, [trigger]);
  useEffect(() => {
    if (attempted.current || !items || !ready) return;
    const unread = items.filter((p) => p.unread);
    const first = unread[0];
    const quiet = () =>
      !active.current &&
      !document.hidden &&
      document.hasFocus() &&
      !trigger.current?.closest("[inert]") &&
      !document.activeElement?.closest(
        "textarea,input,select,[contenteditable=true]",
      ) &&
      !document.querySelector(
        '[role="dialog"],[role="menu"],[aria-modal="true"],.workspace-agent-handle[data-busy]',
      );
    if (skip || !first || first.shown || first.level === "dot" || !quiet()) {
      attempted.current = true;
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      attempted.current = true;
      if (!quiet()) return;
      try {
        const { claimed } = await api(endpoint, {
          accountId: account,
          method: "POST",
          body: { action: "show", ids: unread.map((p) => p.id) },
        });
        if (!cancelled && claimed && quiet()) callback.current(unread);
      } catch {
        /* An unconfirmed display must never interrupt the user. */
      }
    }, 550);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [account, items, ready, skip, trigger]);
}
