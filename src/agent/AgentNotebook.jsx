import React from "react";
import "./agent-notebook.css";

export default function AgentNotebook() {
  return (
    <span className="capture-still" aria-hidden="true">
      <span className="capture-page-back" />
      <span className="capture-page">
        <i />
        <i />
        <i />
      </span>
      <span className="capture-pencil" />
    </span>
  );
}
