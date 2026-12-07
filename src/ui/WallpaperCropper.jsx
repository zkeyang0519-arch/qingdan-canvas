import React, { useLayoutEffect, useRef, useState } from "react";
import { Check, Crop, RotateCcw, X } from "lucide-react";
import { DialogSurface } from "../canvas/Panels.jsx";
import { renderWallpaper } from "./appearance-store.js";
import {
  adjustCrop,
  centeredCrop,
  cropRect,
  minCropScale,
} from "./wallpaper-crop.js";
import "./wallpaper-crop.css";

export default function WallpaperCropper({
  source,
  initial,
  onConfirm,
  onCancel,
}) {
  const stage = useRef(null),
    img = useRef(null),
    bounds = useRef(null),
    gesture = useRef(null);
  const [crop, setCrop] = useState(initial || centeredCrop);
  const [natural, setNatural] = useState(null),
    [size, setSize] = useState(null);
  const [saving, setSaving] = useState(false),
    [error, setError] = useState("");
  useLayoutEffect(() => {
    const url = URL.createObjectURL(source);
    img.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [source]);
  useLayoutEffect(() => {
    const measure = () => {
      const root = stage.current.closest("[data-qd-skin]");
      const backdrop = root?.classList.contains("cloud-canvas") ? root : null;
      gesture.current = null;
      setSize({
        width: stage.current.clientWidth,
        height: stage.current.clientHeight,
        screenW: backdrop?.clientWidth || window.innerWidth,
        screenH: backdrop?.clientHeight || window.innerHeight,
      });
    };
    measure();
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : null;
    observer?.observe(stage.current);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  const ratio = size ? size.screenW / size.screenH : 1;
  const fit =
    natural && size
      ? Math.min(size.width / natural.width, size.height / natural.height)
      : 0;
  const frame = natural && fit ? cropRect(natural, ratio, crop) : null;
  const start = (e) => {
    if (
      !frame ||
      saving ||
      e.button !== 0 ||
      e.isPrimary === false ||
      gesture.current
    )
      return;
    e.preventDefault();
    const handle = e.target.closest("[data-corner]")?.dataset.corner || "move";
    const box = bounds.current.getBoundingClientRect();
    const x = (e.clientX - box.x) / fit,
      y = (e.clientY - box.y) / fit;
    let initial = crop;
    if (!e.target.closest(".qd-crop-frame")) {
      initial = adjustCrop(
        natural,
        ratio,
        crop,
        "move",
        x - frame.x - frame.width / 2,
        y - frame.y - frame.height / 2,
      );
      setCrop(initial);
    }
    e.currentTarget.setPointerCapture?.(e.pointerId);
    gesture.current = {
      handle,
      crop: initial,
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
    };
  };
  const move = (e) => {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    setCrop(
      adjustCrop(
        natural,
        ratio,
        g.crop,
        g.handle,
        (e.clientX - g.x) / fit,
        (e.clientY - g.y) / fit,
      ),
    );
  };
  function finish(e, cancel = false) {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    if (cancel) setCrop(g.crop);
    else move(e);
    gesture.current = null;
  }
  const key = (e) => {
    const steps = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    if (!steps[e.key] || saving) return;
    e.preventDefault();
    const [x, y] = steps[e.key],
      step = (e.shiftKey ? 12 : 2) / fit;
    setCrop(adjustCrop(natural, ratio, crop, "move", x * step, y * step));
  };
  const confirm = async () => {
    if (!frame || saving) return;
    setSaving(true);
    try {
      const photo = await renderWallpaper(img.current, frame);
      onConfirm({
        scene: "custom",
        photo,
        photoSource: source,
        photoCrop: crop,
      });
    } catch (e) {
      setError(e.message);
      setSaving(false);
    }
  };
  return (
    <div className="qd-crop-shade">
      <DialogSurface
        className="qd-crop-editor"
        aria-label="裁剪壁纸"
        onClose={() => {
          if (!saving) onCancel();
        }}
      >
        <header>
          <h2>
            <Crop size={18} />
            裁剪壁纸
          </h2>
          <span>{size && size.screenW + " × " + size.screenH}</span>
          <button
            type="button"
            aria-label="取消裁剪"
            disabled={saving}
            onClick={onCancel}
          >
            <X size={18} />
          </button>
        </header>
        <p>拖动选框选择位置，拖动四角等比缩放。选框比例跟随轻单窗口。</p>
        <div className="qd-crop-stage" ref={stage}>
          <div
            className="qd-crop-source"
            ref={bounds}
            style={
              fit
                ? { width: natural.width * fit, height: natural.height * fit }
                : { width: 0, height: 0 }
            }
            onPointerDown={start}
            onPointerMove={move}
            onPointerUp={(e) => finish(e)}
            onLostPointerCapture={(e) => finish(e, true)}
            onPointerCancel={(e) => finish(e, true)}
          >
            <img
              alt="完整壁纸预览"
              ref={img}
              draggable="false"
              onLoad={(e) =>
                setNatural({
                  width: e.currentTarget.naturalWidth,
                  height: e.currentTarget.naturalHeight,
                })
              }
              onError={() => setError("这张图片暂时无法读取，请重新选择。")}
            />
            {frame && (
              <div
                className="qd-crop-frame"
                role="group"
                aria-label="壁纸取景框，方向键可微调位置"
                tabIndex={0}
                onKeyDown={key}
                style={{
                  left: frame.x * fit,
                  top: frame.y * fit,
                  width: frame.width * fit,
                  height: frame.height * fit,
                }}
              >
                {["nw", "ne", "sw", "se"].map((corner) => (
                  <span key={corner} aria-hidden="true" data-corner={corner} />
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="qd-crop-controls">
          <label>
            选框大小
            <input
              type="range"
              aria-label="选框大小"
              min={minCropScale * 100}
              max={100}
              value={Math.round(crop.scale * 100)}
              disabled={!frame || saving}
              onChange={(e) =>
                setCrop({ ...crop, scale: Number(e.target.value) / 100 })
              }
            />
            <output>{Math.round(crop.scale * 100)}%</output>
          </label>
          <button
            type="button"
            disabled={saving}
            onClick={() => setCrop(centeredCrop)}
          >
            <RotateCcw size={14} />
            重置
          </button>
        </div>
        {error && (
          <p className="qd-crop-error" role="alert">
            {error}
          </p>
        )}
        <footer>
          <button type="button" disabled={saving} onClick={onCancel}>
            取消
          </button>
          <button
            className="qd-crop-confirm"
            type="button"
            onClick={confirm}
            disabled={!frame || saving}
          >
            <Check size={15} />
            {saving ? "处理中…" : "确认裁剪"}
          </button>
        </footer>
      </DialogSurface>
    </div>
  );
}
