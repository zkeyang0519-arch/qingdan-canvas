import React from "react";
import { updateIsBusy } from "./update-ui.js";
import "./update-capsule.css";

const stages = {
  available: "准备下载更新",
  downloading: "正在下载更新",
  preparing: "正在准备更新",
  saving: "正在保存工作区",
  stopping: "正在结束本地服务",
  installing: "正在安装并重启",
};
export const hasUpdateCapsule = (state) => !!stages[state?.status];

export default function UpdateCapsule({ state, onMinimize }) {
  const percent =
    state.status === "downloading" && Number.isFinite(state.progress)
      ? Math.round(Math.min(100, Math.max(0, state.progress)))
      : null;
  return (
    <section
      className="desktop-update-capsule"
      aria-label="轻岛更新"
      data-measured={percent !== null}
    >
      <div
        className="island-update-ring"
        role="progressbar"
        aria-label={stages[state.status]}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
      >
        <svg viewBox="0 0 44 44" aria-hidden="true">
          <circle className="ring-track" cx="22" cy="22" r="18" />
          <circle
            className="ring-fill"
            cx="22"
            cy="22"
            r="18"
            pathLength="100"
            strokeDasharray={percent === null ? "27 73" : "100 100"}
            strokeDashoffset={percent === null ? 0 : 100 - percent}
          />
        </svg>
        {percent !== null && <span>{percent}%</span>}
      </div>
      <div className="update-capsule-label" role="status">
        <strong>{stages[state.status]}</strong>
        <small>{state.version ? "轻岛 " + state.version : "轻岛更新"}</small>
      </div>
      {!updateIsBusy(state) && (
        <button onClick={onMinimize} type="button" aria-label="收起更新进度">
          收起
        </button>
      )}
    </section>
  );
}
