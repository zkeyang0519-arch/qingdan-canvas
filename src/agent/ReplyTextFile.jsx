import React, { useState } from "react";
import { Download, FileText } from "lucide-react";
import { downloadBlob } from "../canvas/backup.js";
import "./reply-text-file.css";

export function replyFileName(fence) {
  if (fence[0].startsWith(" ")) return null;
  const match = /^(csv|tsv|txt|md|json)[ \t]+file="([^"]+)"$/i.exec(
    fence[2].trim(),
  );
  if (!match) return null;
  const [, format, name] = match;
  const dot = name.lastIndexOf(".");
  if (
    dot <= 0 ||
    name.slice(dot + 1).toLowerCase() !== format.toLowerCase() ||
    name.length > 255 ||
    name.trim() !== name ||
    /[<>:"/\\|?*\p{Cc}\p{Cf}]/u.test(name)
  )
    return null;
  const stem = name.split(".")[0].trimEnd();
  if (
    /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|(?:com|lpt)[1-9¹²³])$/i.test(
      stem,
    )
  )
    return null;
  return name;
}

export default function ReplyTextFile({ name, source, streaming }) {
  const [failed, setFailed] = useState(false);
  function save() {
    try {
      downloadBlob(
        new Blob([source], { type: "text/plain;charset=utf-8" }),
        name,
      );
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  return (
    <figure className="agent-reply-file">
      <figcaption>
        <span>
          <FileText size={15} aria-hidden="true" />
          {name}
        </span>
        <button
          type="button"
          aria-label={`保存 ${name}`}
          disabled={streaming}
          onClick={save}
        >
          <Download size={14} aria-hidden="true" />
          保存文件
        </button>
      </figcaption>
      <details>
        <summary>预览内容</summary>
        <pre tabIndex={0} aria-label={`${name} 的内容`}>
          <code>{source}</code>
        </pre>
      </details>
      {failed && <p role="status">保存失败，可以展开预览后复制内容。</p>}
    </figure>
  );
}
