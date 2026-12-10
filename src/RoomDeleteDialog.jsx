import React, { useRef, useState } from "react";
import { Modal } from "./canvas/Panels.jsx";

export default function RoomDeleteDialog({ room, onConfirm, onClose }) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function remove() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await onConfirm();
    } catch (failure) {
      setError(failure.message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal
      title="删除整个项目？"
      onClose={() => {
        if (!pending.current) onClose();
      }}
    >
      <p className="room-delete-description">
        「{room.name}
        」的画布、待办和附件将永久删除。所有成员都会失去访问权限，此操作无法撤销。
      </p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="modal-actions">
        <button
          type="button"
          className="button secondary"
          disabled={busy}
          onClick={onClose}
        >
          取消
        </button>
        <button
          type="button"
          className="button danger-button"
          disabled={busy}
          onClick={remove}
        >
          {busy ? "删除中…" : "删除整个项目"}
        </button>
      </div>
    </Modal>
  );
}
