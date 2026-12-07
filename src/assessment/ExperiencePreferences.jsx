import React, { useState } from "react";
import { BookOpen, Trash2 } from "lucide-react";
import { Button } from "../agent/ui/button.jsx";
import { Switch } from "../agent/ui/switch.jsx";
import "../agent/ui/theme.css";
import { configureLibrary } from "./device.js";
import { useLibrary } from "./useAssessment.js";
import "./assessment.css";

export default function ExperiencePreferences({ account, compact = false }) {
  const { ready, enabled, count, error } = useLibrary(account);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [managing, setManaging] = useState(false);
  const [message, setMessage] = useState("");
  const change = async (action) => {
    setBusy(true);
    setMessage("");
    try {
      await configureLibrary(account, action);
      setConfirm(false);
      if (action === "clear")
        setMessage("本账号保存在当前浏览器的经验记录已清空。");
    } catch (e) {
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  };
  if (!account) return null;
  return (
    <section
      className="qd-experience"
      data-compact={compact || undefined}
      aria-label="个人经验库"
    >
      <div className="qd-experience-header">
        <BookOpen size={17} aria-hidden="true" />
        <div>
          <strong>个人经验库</strong>
          <p>
            {enabled
              ? "仅本机 · 每天最多提示一次"
              : "开启后，可在本机保留评分和复盘"}
          </p>
        </div>
        {compact && ready && count > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-expanded={managing}
            onClick={() => {
              setManaging(!managing);
              setConfirm(false);
            }}
          >
            {managing ? "收起" : "管理"}
          </Button>
        )}
        <Switch
          className="qd-experience-switch"
          checked={enabled}
          aria-label="个人经验库"
          disabled={busy || !ready}
          onCheckedChange={(next) => change(next ? "enable" : "disable")}
        />
      </div>
      {!compact && (
        <p>
          {enabled
            ? "只在当前浏览器和账号下使用。复盘可以跳过，记录不含待办原文。清除站点数据会移除记录。"
            : "开启后从新记录开始，每天最多提醒一次。关闭后暂停使用和新增，原有记录会保留。"}
        </p>
      )}
      {(!compact || managing) && ready && count > 0 && (
        <div className="qd-experience-actions">
          {confirm ? (
            <>
              <span>
                清空本账号在此浏览器的全部 {count} 条记录？待办不受影响。
              </span>
              <Button
                size="sm"
                variant="ghost"
                type="button"
                onClick={() => setConfirm(false)}
              >
                取消
              </Button>
              <Button
                size="sm"
                variant="destructive"
                type="button"
                disabled={busy}
                className="danger"
                onClick={() => change("clear")}
              >
                确认清空
              </Button>
            </>
          ) : (
            <>
              <span>本机共 {count} 条记录</span>
              <Button
                size="sm"
                variant="ghost"
                type="button"
                disabled={busy}
                onClick={() => setConfirm(true)}
              >
                <Trash2 size={13} />
                清空本机记录
              </Button>
            </>
          )}
        </div>
      )}
      {(message || error) && <p role="status">{message || error}</p>}
    </section>
  );
}
