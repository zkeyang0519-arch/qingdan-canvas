import React from "react";
import { X } from "lucide-react";

export default function AgentPanelFrame({
  id,
  compact,
  expanded,
  label = "项目助手",
  className = "",
  heading,
  actions,
  onClose,
  children,
}) {
  return (
    <section
      id={id}
      role="dialog"
      aria-label={label}
      className={`workspace-agent-panel ${className}`.trimEnd()}
      data-expanded={expanded || undefined}
      data-capture={compact || undefined}
    >
      <header className="workspace-agent-heading">
        <div className="capture-identity">{heading}</div>
        <div className="workspace-agent-actions">
          {actions}
          <button
            type="button"
            aria-label="收起助手"
            title="收起助手 (Esc)"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>
      </header>
      {children}
    </section>
  );
}
