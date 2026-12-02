import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import OpeningGate from "./opening/OpeningGate.jsx";
import { desktopPreviewSelected } from "./desktop/online-launch.js";
import "./canvas/canvas.css";
import "./canvas/todoTools.css";
import "./app.css";
import "./ops/operations.css";
import "./ui/luma.css";
import "./ui/interaction-feedback.css";

// Remember download-page selection before login/room navigation rewrites the URL.
document.documentElement.dataset.qingdanBuildVersion =
  document.querySelector('meta[name="qingdan-build-version"]')?.content ||
  "development";
desktopPreviewSelected();

createRoot(document.getElementById("root")).render(
  <OpeningGate>
    <App />
  </OpeningGate>,
);
