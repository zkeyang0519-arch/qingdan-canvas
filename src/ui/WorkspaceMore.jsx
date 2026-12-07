import React, { useState } from "react";
import {
  Download,
  Ellipsis,
  HelpCircle,
  LoaderCircle,
  Trash2,
} from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../components/ui/popover.jsx";
import { AuthorAvatarToggle } from "../canvas/TaskAuthors.jsx";
import "./workspace-more.css";

export default function WorkspaceMore({
  showAuthors,
  exporting,
  onBackup,
  onPanel,
}) {
  const [open, setOpen] = useState(false);
  const run = (action) => {
    setOpen(false);
    action();
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="icon-button workspace-more-trigger"
          aria-label="更多功能"
          title="更多功能"
        >
          {exporting ? (
            <LoaderCircle size={17} className="spin" />
          ) : (
            <Ellipsis size={19} />
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent className="workspace-more" aria-label="更多功能">
        {showAuthors && (
          <>
            <AuthorAvatarToggle />
            <hr />
          </>
        )}
        <button type="button" onClick={() => run(() => onPanel("trash"))}>
          <Trash2 />
          回收站
        </button>
        <button
          type="button"
          onClick={() => run(onBackup)}
          disabled={exporting}
        >
          <Download />
          {exporting ? "正在打包备份" : "导出备份"}
        </button>
        <hr />
        <button type="button" onClick={() => run(() => onPanel("help"))}>
          <HelpCircle />
          帮助
        </button>
      </PopoverContent>
    </Popover>
  );
}
