import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import UserAvatar from "./UserAvatar.jsx";
import { AppearanceButton, AppearanceSurface } from "./ui/Appearance.jsx";
import WebUpdates from "./ui/WebUpdates.jsx";
import {
  ArrowRight,
  Plus,
  Users,
  LayoutDashboard,
  Link2,
  X,
  LoaderCircle,
  Pencil,
  Trash2,
} from "lucide-react";
import {
  api,
  inviteLink,
  setActiveAccount,
  announceAccountChange,
} from "./api.js";
import CanvasWorkspace from "./CanvasWorkspace.jsx";
import { DialogSurface } from "./canvas/Panels.jsx";
import DesktopFrame, { DesktopOpeningState } from "./desktop/DesktopFrame.jsx";
import DesktopIslandWorkspace from "./desktop/DesktopIslandWorkspace.jsx";
import AgentConnection from "./desktop/AgentConnection.jsx";
import { getDesktopBridge } from "./desktop/bridge.js";
import AuthScreen from "./auth/AuthScreen.jsx";
import ProfileSettings from "./auth/ProfileSettings.jsx";
import McpConsent from "./auth/McpConsent.jsx";
import RoomNameDialog from "./RoomNameDialog.jsx";
import RoomDeleteDialog from "./RoomDeleteDialog.jsx";
import OpeningPreparation from "./opening/OpeningPreparation.jsx";
import {
  APP_PATH,
  appRoomPath,
  normalizeLegacyRoomLocation,
} from "./navigation.js";
import "./auth/auth.css";

export default function App() {
  const desktop = getDesktopBridge();
  const [desktopMode, setDesktopMode] = useState(() =>
    desktop && new URL(location.href).searchParams.get("room")
      ? "opening"
      : "setup",
  );
  return desktop ? (
    <DesktopFrame mode={desktopMode}>
      <AppContent desktop={desktop} onDesktopMode={setDesktopMode} />
    </DesktopFrame>
  ) : (
    <AppContent />
  );
}

function AppContent({ desktop, onDesktopMode }) {
  const consentUrl = new URL(location.href);
  const consentRoute = consentUrl.pathname === "/mcp/consent";
  const consentHandle = consentUrl.searchParams.get("handle") || "";
  const [session, setSession] = useState(null),
    [rooms, setRooms] = useState([]);
  const [room, setRoom] = useState(null),
    [error, setError] = useState("");
  const [busy, setBusy] = useState(true),
    [dialog, setDialog] = useState(null);
  const [roomName, setRoomName] = useState("新的协作画布");
  const [joinText, setJoinText] = useState("");
  const [initializing, setInitializing] = useState(true);
  const [connectionError, setConnectionError] = useState("");
  const identity = useRef(null);
  const epoch = useRef(0);
  const roomWrites = useRef(new Map());
  const [invite, setInvite] = useState("");
  const [renameTarget, setRenameTarget] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [desktopOpening, setDesktopOpening] = useState(
    !!desktop && !!consentUrl.searchParams.get("room"),
  );
  const [openingRoom, setOpeningRoom] = useState(null);
  const [updateGuide, setUpdateGuide] = useState(null);
  useEffect(() => {
    onDesktopMode?.(
      room && session?.user ? "island" : desktopOpening ? "opening" : "setup",
    );
    if (desktop && !(room && session?.user) && (!desktop.agentConnection || !initializing || session))
      Promise.resolve(
        desktop.setContext?.({
          accountId: null,
          roomId: null,
          ...(desktop.agentConnection && session?.user?.id
            ? { signedInAccountId: session.user.id }
            : {}),
        }),
      ).catch(() => {});
  }, [room?.id, session?.user?.id, initializing, desktopOpening, desktop, onDesktopMode]);
  const mergeRoomRead = (item, before) => {
    const written = roomWrites.current.get(item.id);
    if (written?.deleted) return null;
    // Only supersede reads that were already running when a save completed.
    return written && written !== before.get(item.id)
      ? { ...item, name: written.name }
      : item;
  };
  const refresh = async () => {
    const started = epoch.current;
    const before = new Map(roomWrites.current);
    const result = await api("/api/rooms", {
      isCurrentSession: () => started === epoch.current,
    });
    if (started === epoch.current)
      setRooms(
        result.rooms.map((item) => mergeRoomRead(item, before)).filter(Boolean),
      );
  };
  const enter = async (id, { replace = false, guide = null } = {}) => {
    const started = epoch.current;
    const before = new Map(roomWrites.current);
    const result = await api(`/api/rooms/${encodeURIComponent(id)}`, {
      isCurrentSession: () => started === epoch.current,
    });
    if (started !== epoch.current) return;
    const next = mergeRoomRead(result.room, before);
    if (!next) return;
    setUpdateGuide(guide && { roomId: id, postId: guide });
    setRoom(next);
    history[replace ? "replaceState" : "pushState"](null, "", appRoomPath(id));
  };
  const forgetRoom = (id) => {
    roomWrites.current.set(id, { deleted: true });
    setRooms((items) => items.filter((item) => item.id !== id));
    setDeleteTarget((item) => (item?.id === id ? null : item));
    setRenameTarget((item) => (item?.id === id ? null : item));
    if (new URL(location.href).searchParams.get("room") === id) {
      setDesktopOpening(false);
      setRoom(null);
      setInvite("");
      history.replaceState(null, "", APP_PATH);
    }
  };
  const authenticated = async (result) => {
    const started = ++epoch.current;
    roomWrites.current.clear();
    identity.current = result.user.id;
    setActiveAccount(result.user.id);
    setSession(result);
    setError("");
    setBusy(true);
    try {
      // OAuth's dedicated protected page must never consume room/invite input.
      if (consentRoute) return;
      const url = new URL(location.href);
      const id = url.searchParams.get("room"),
        token = new URLSearchParams(url.hash.slice(1)).get("invite");
      await refresh();
      if (started !== epoch.current) return;
      if (id && token) {
        await api(`/api/rooms/${encodeURIComponent(id)}/join`, {
          method: "POST",
          body: { invite: token },
          isCurrentSession: () => started === epoch.current,
        });
        if (started !== epoch.current) return;
        history.replaceState(null, "", appRoomPath(id));
      }
      if (id && token) await refresh();
      if (started !== epoch.current) return;
      if (id) await enter(id, { replace: true });
    } catch (err) {
      if (started === epoch.current) setError(err.message);
    } finally {
      if (started === epoch.current) setBusy(false);
    }
  };
  useEffect(() => {
    normalizeLegacyRoomLocation();
    let cancelled = false;
    let preparing = true;
    void (async () => {
      try {
        const result = await api("/api/session", {
          isCurrentSession: () => !cancelled,
        });
        if (cancelled) return;
        setSession(result);
        if (result.user) await authenticated(result);
      } catch (err) {
        if (!cancelled) setConnectionError(err.message);
      } finally {
        preparing = false;
        if (!cancelled) {
          setInitializing(false);
          setBusy(false);
        }
      }
    })();
    const expired = () => {
      epoch.current++;
      roomWrites.current.clear();
      identity.current = null;
      setActiveAccount(null);
      setRoom(null);
      setRooms([]);
      setSession(null);
      setDialog(null);
      setInvite("");
      setRenameTarget(null);
      setDeleteTarget(null);
    };
    const switched = (event) => {
      if (event.key === "qingdan.account-change") {
        expired();
        location.reload();
      }
    };
    const roomDeleted = (event) => {
      if (event.detail?.account === identity.current)
        forgetRoom(event.detail.room);
    };
    const focus = async () => {
      if (cancelled || preparing) return;
      const started = epoch.current;
      try {
        const result = await api("/api/session", {
          isCurrentSession: () => !cancelled && started === epoch.current,
        });
        if (
          !cancelled &&
          started === epoch.current &&
          (result.user?.id || null) !== identity.current
        ) {
          expired();
          location.reload();
        } else if (!cancelled && started === epoch.current) {
          setSession(
            (previous) =>
              previous && { ...previous, features: result.features },
          );
        }
      } catch {
        /* An offline tab keeps its own account draft until reconnection. */
      }
    };
    window.addEventListener("storage", switched);
    window.addEventListener("qingdan-session-expired", expired);
    window.addEventListener("qingdan-room-deleted", roomDeleted);
    window.addEventListener("focus", focus);
    return () => {
      cancelled = true;
      epoch.current++;
      window.removeEventListener("storage", switched);
      window.removeEventListener("qingdan-session-expired", expired);
      window.removeEventListener("qingdan-room-deleted", roomDeleted);
      window.removeEventListener("focus", focus);
    };
  }, []);
  const logout = async () => {
    const started = epoch.current;
    await api("/api/auth/logout", { method: "POST", body: {} });
    if (started !== epoch.current) {
      announceAccountChange({ refreshCurrent: true });
      return;
    }
    epoch.current++;
    roomWrites.current.clear();
    identity.current = null;
    setActiveAccount(null);
    setRoom(null);
    setRooms([]);
    setSession(null);
    setDialog(null);
    setInvite("");
    setRenameTarget(null);
    setDeleteTarget(null);
    setError("");
    history.replaceState(null, "", APP_PATH);
    announceAccountChange();
  };
  const act = async (action, openingId = null) => {
    const started = epoch.current;
    setOpeningRoom(openingId);
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (err) {
      if (started === epoch.current) setError(err.message);
    } finally {
      if (started === epoch.current) {
        setBusy(false);
        setOpeningRoom(null);
      }
    }
  };
  const createRoom = async (name, active = () => true) => {
    const started = epoch.current;
    const result = await api("/api/rooms", {
      method: "POST",
      body: { name },
      isCurrentSession: () => started === epoch.current && active(),
    });
    if (started !== epoch.current || !active()) return false;
    setInvite(inviteLink(result.room.id, result.invite));
    setRoom(result.room);
    setDialog(null);
    history.pushState(null, "", appRoomPath(result.room.id));
    return true;
  };
  const create = async (event) => {
    event.preventDefault();
    await act(() => createRoom(roomName));
  };
  const join = async (event) => {
    event.preventDefault();
    const started = epoch.current;
    await act(async () => {
      let url;
      try {
        url = new URL(joinText);
      } catch {
        throw new Error("请粘贴完整的画布邀请链接。");
      }
      if (url.origin !== location.origin)
        throw new Error("此邀请属于另一个站点，请直接在浏览器中打开该链接。");
      const id = url.searchParams.get("room"),
        token = new URLSearchParams(url.hash.slice(1)).get("invite");
      if (!id || !token) throw new Error("链接缺少画布或邀请信息。");
      await api(`/api/rooms/${encodeURIComponent(id)}/join`, {
        method: "POST",
        body: { invite: token },
        isCurrentSession: () => started === epoch.current,
      });
      if (started !== epoch.current) return;
      await enter(id);
      if (started !== epoch.current) return;
      setDialog(null);
    });
  };
  const renderedEpoch = epoch.current;
  const isCurrentSession = () =>
    epoch.current === renderedEpoch && identity.current === session?.user.id;
  const roomRenamed = (renamed) => {
    if (
      epoch.current !== renderedEpoch ||
      identity.current !== session?.user.id ||
      roomWrites.current.get(renamed.id)?.deleted
    )
      return;
    roomWrites.current.set(renamed.id, { name: renamed.name });
    setRooms((items) =>
      items.map((item) =>
        item.id === renamed.id ? { ...item, name: renamed.name } : item,
      ),
    );
    setRoom((current) =>
      current?.id === renamed.id ? { ...current, name: renamed.name } : current,
    );
  };
  if (initializing)
    return desktopOpening ? (
      <DesktopOpeningState />
    ) : (
      <OpeningPreparation status="loading">
        <div className="loading-screen">
          <LoaderCircle className="spin" />
          <p>正在连接轻单…</p>
        </div>
      </OpeningPreparation>
    );
  if (desktopOpening && !(room && session?.user))
    return (
      <DesktopOpeningState
        error={
          busy
            ? ""
            : connectionError ||
              error ||
              (!session?.user
                ? "当前账号未连接，请回到网页重新打开悬浮窗。"
                : "未能打开当前画布，请重试。")
        }
        onRetry={() => location.reload()}
      />
    );
  if (!session?.user)
    return (
      <OpeningPreparation
        status={connectionError ? "error" : "ready"}
        error={connectionError}
      >
        <AuthScreen
          legacyRoomCount={session?.legacyRoomCount}
          onAuthenticated={authenticated}
          connectionError={connectionError}
          onRetry={() => location.reload()}
        />
      </OpeningPreparation>
    );
  if (consentRoute)
    return (
      <McpConsent
        handle={consentHandle}
        user={session.user}
        sessionEpoch={renderedEpoch}
        isCurrentSession={isCurrentSession}
        onFinish={(redirect) => {
          if (!isCurrentSession()) return;
          history.replaceState(null, "", APP_PATH);
          // Native-app callbacks can leave this tab open; render the normal home.
          void act(refresh);
          location.assign(redirect);
        }}
      />
    );
  const Workspace = desktop ? DesktopIslandWorkspace : CanvasWorkspace;
  if (room && session.user)
    return (
      <Workspace
        key={`${session.user.id}/${room.id}`}
        room={room}
        user={session.user}
        initialInvite={invite}
        updateGuide={updateGuide?.roomId === room.id ? updateGuide.postId : null}
        agentEnabled={session.features?.agent === true}
        webAgent={session.features?.webAgent === true}
        compactOpening={desktopOpening}
        onRoomRenamed={roomRenamed}
        onCreateRoom={createRoom}
        onLeave={() => {
          setDesktopOpening(false);
          setRoom(null);
          setInvite("");
          history.pushState(null, "", APP_PATH);
          void act(refresh);
        }}
      />
    );
  return (
    <RoomDirectory
      key={session.user.id}
      account={session.user.id}
      rooms={rooms}
      refreshing={busy}
      className="home"
      open={dialog === "appearance"}
      onClose={() => setDialog(null)}
    >
      <OpeningPreparation
        status={busy ? "loading" : error ? "error" : "ready"}
        error={error}
      />
      <header className="home-nav">
        <a className="brand" href={APP_PATH}>
          <span className="brand-mark" />
          <span>轻单</span>
          <small>协作画布</small>
        </a>
        <AppearanceButton
          disabled={busy}
          onClick={() => setDialog("appearance")}
        />
        {!desktop && (
          <WebUpdates
            account={session.user.id}
            ready={!busy && !error && !dialog && !renameTarget && !deleteTarget}
            rooms={rooms}
            onEnter={(id, guide) => void act(() => enter(id, { guide }), id)}
          />
        )}
        <button
          className="profile-button"
          onClick={() => setDialog("profile")}
          disabled={!session || busy}
        >
          <UserAvatar
            userId={session?.user.id}
            avatarVersion={session?.user.avatarVersion}
            name={session?.user.name || "连接中"}
          />
          {session?.user.name || "连接中"}
        </button>
      </header>
      <main className="home-main">
        {desktop && session?.user && (
          <AgentConnection key={session.user.id} bridge={desktop} />
        )}
        <div className="home-heading">
          <div>
            <div className="eyebrow">一起，把想法变成行动</div>
            <h1>
              你的协作空间<span className="heading-dot">.</span>
            </h1>
            <p>一张画布，放下想法、清单和图片。邀请同伴，让事情一起向前。</p>
          </div>
          <div className="home-actions">
            <button
              className="secondary"
              onClick={() => {
                setDialog("join");
                setError("");
              }}
              disabled={!session || busy}
            >
              <Link2 size={16} />
              加入画布
            </button>
            <button
              className="primary"
              onClick={() => {
                setDialog("create");
                setError("");
              }}
              disabled={!session || busy}
            >
              <Plus size={17} />
              新建画布
            </button>
          </div>
        </div>
        {error && (
          <div className="message error" role="alert">
            {error}
            <button onClick={() => location.reload()}>重新连接</button>
          </div>
        )}
        <div className="section-caption">
          <LayoutDashboard size={15} />
          <span>我的画布</span>
          <span className="count">{rooms.length}</span>
        </div>
        {busy && !session ? (
          <div className="empty-state">
            <LoaderCircle className="spin" />
            <p>正在连接协作空间…</p>
          </div>
        ) : (
          <div className="room-grid">
            {rooms.map((item, index) => (
              <div
                className="room-card-item"
                key={item.id}
                data-room-id={item.id}
              >
                <button
                  className="room-card"
                  disabled={busy}
                  aria-busy={busy && openingRoom === item.id}
                  onClick={() => void act(() => enter(item.id), item.id)}
                >
                  <div className={`room-preview preview-${index % 3}`}>
                    <div className="preview-paper">
                      <i />
                      <i />
                      <i />
                    </div>
                    <div className="preview-note">
                      一起完成
                      <br />
                      <span>小小的计划，大大的可能。</span>
                    </div>
                    <span className="preview-check">✓</span>
                  </div>
                  <div className="room-card-body">
                    <h2>{item.name}</h2>
                    <div>
                      <span>
                        <Users size={13} />
                        {busy && openingRoom === item.id
                          ? "正在打开…"
                          : item.role === "owner"
                            ? "我创建的"
                            : "我参与的"}
                      </span>
                      <ArrowRight size={17} />
                    </div>
                  </div>
                </button>
                {item.role === "owner" && (
                  <div className="room-card-actions">
                    <button
                      className="room-rename-button icon-button"
                      aria-label={`修改项目名称：${item.name}`}
                      title="修改项目名称"
                      aria-haspopup="dialog"
                      disabled={busy}
                      onClick={() => setRenameTarget(item)}
                    >
                      <Pencil size={16} />
                    </button>
                    <button
                      type="button"
                      className="room-delete-button"
                      aria-label={`删除项目：${item.name}`}
                      aria-haspopup="dialog"
                      disabled={busy}
                      onClick={() => setDeleteTarget(item)}
                    >
                      <Trash2 size={15} aria-hidden="true" />
                      删除
                    </button>
                  </div>
                )}
              </div>
            ))}
            <button
              className="room-card new-room-card"
              disabled={!session || busy}
              onClick={() => setDialog("create")}
            >
              <span className="new-room-icon">
                <Plus size={26} />
              </span>
              <h2>给想法一个地方</h2>
              <p>创建第一张画布，开始一起记录</p>
            </button>
          </div>
        )}
      </main>
      {renameTarget && (
        <RoomNameDialog
          key={renameTarget.id}
          room={renameTarget}
          accountId={session.user.id}
          onRenamed={roomRenamed}
          onClose={() => setRenameTarget(null)}
        />
      )}
      {deleteTarget && (
        <RoomDeleteDialog
          key={deleteTarget.id}
          room={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onConfirm={async () => {
            await api(`/api/rooms/${encodeURIComponent(deleteTarget.id)}`, {
              method: "DELETE",
              accountId: session.user.id,
              isCurrentSession,
            });
            if (isCurrentSession()) forgetRoom(deleteTarget.id);
          }}
        />
      )}
      {dialog && dialog !== "appearance" && (
        <div
          className="dialog-backdrop"
          onClick={(event) =>
            event.target === event.currentTarget && setDialog(null)
          }
        >
          <DialogSurface
            className="dialog"
            onClose={() => setDialog(null)}
            aria-label={
              dialog === "create"
                ? "新建画布"
                : dialog === "join"
                  ? "加入画布"
                  : "账号设置"
            }
          >
            <button
              className="dialog-close icon-button"
              aria-label="关闭"
              onClick={() => setDialog(null)}
            >
              <X size={20} />
            </button>
            {dialog === "create" && (
              <form onSubmit={create} aria-busy={busy}>
                <div className="eyebrow">新的开始</div>
                <h2>新建协作画布</h2>
                <p>从一个名字开始，内容慢慢填满。</p>
                <label>
                  画布名称
                  <input
                    autoFocus
                    value={roomName}
                    onChange={(e) => setRoomName(e.target.value)}
                    maxLength={80}
                    required
                  />
                </label>
                <button className="primary wide" disabled={busy}>
                  {busy ? "创建中…" : "创建画布"}
                  <ArrowRight size={16} />
                </button>
              </form>
            )}
            {dialog === "join" && (
              <form onSubmit={join} aria-busy={busy}>
                <h2>加入同伴的画布</h2>
                <p>粘贴收到的邀请链接，即可开始协作。</p>
                <label>
                  邀请链接
                  <textarea
                    autoFocus
                    value={joinText}
                    onChange={(e) => setJoinText(e.target.value)}
                    required
                    placeholder="https://…/?room=…#invite=…"
                  />
                </label>
                <button className="primary wide" disabled={busy}>
                  {busy ? "正在加入…" : "加入画布"}
                  <ArrowRight size={16} />
                </button>
              </form>
            )}
            {dialog === "profile" && (
              <ProfileSettings
                key={session.user.id}
                user={session.user}
                sessionEpoch={renderedEpoch}
                isCurrentSession={isCurrentSession}
                onUpdate={(result, { sessionChanged = false } = {}) => {
                  if (
                    epoch.current === renderedEpoch &&
                    identity.current === result.user.id
                  ) {
                    if (sessionChanged) epoch.current++;
                    setSession(result);
                  }
                }}
                onLogout={logout}
              />
            )}
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
          </DialogSurface>
        </div>
      )}
    </RoomDirectory>
  );
}

// The opening gate remounts App on browser Back. Keep the anchor per account
// and tab, and re-resolve it after the directory refresh changes the card order.
function RoomDirectory({ account, rooms, refreshing, ...props }) {
  const ref = useRef(null);
  const restoring = useRef(true);
  const key = "qingdan.home.position:" + account;
  useLayoutEffect(() => {
    if (!restoring.current || !rooms.length) return;
    restoring.current = refreshing;
    const list = ref.current;
    try {
      const saved = JSON.parse(sessionStorage.getItem(key));
      if (!saved) return;
      const anchor = Array.from(list.querySelectorAll("[data-room-id]")).find(
        (card) => card.dataset.roomId === saved.id,
      );
      if (anchor)
        list.scrollTop += anchor.getBoundingClientRect().top - saved.top;
      else list.scrollTop = saved.scrollTop;
    } catch {
      // Storage may be disabled. Scrolling still works.
    }
  }, [key, rooms, refreshing]);
  // Save on departure only. A rooms update may already have reordered the
  // DOM before React runs layout cleanup, invalidating the original offset.
  useLayoutEffect(() => {
    const list = ref.current;
    return () => {
      const card = Array.from(list.querySelectorAll("[data-room-id]")).find(
        (item) => item.getBoundingClientRect().bottom > 0,
      );
      try {
        if (!list.scrollTop || !card) sessionStorage.removeItem(key);
        else
          sessionStorage.setItem(
            key,
            JSON.stringify({
              id: card.dataset.roomId,
              top: card.getBoundingClientRect().top,
              scrollTop: list.scrollTop,
            }),
          );
      } catch {
        // The directory remains usable without tab storage.
      }
    };
  }, [key]);
  return (
    <AppearanceSurface
      {...props}
      ref={ref}
      account={account}
      data-room-directory=""
    />
  );
}
