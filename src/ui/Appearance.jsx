import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Check,
  Crop,
  Eye,
  ImagePlus,
  ImageUp,
  Palette,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { DialogSurface } from "../canvas/Panels.jsx";
import WallpaperCropper from "./WallpaperCropper.jsx";
import {
  wallpapers,
  colors,
  initialAppearance,
  classicAppearance,
  appearanceTokens,
} from "./appearance.js";
import {
  acceptedWallpapers,
  importWallpaper,
  loadAppearance,
  saveAppearance,
  watchAppearance,
} from "./appearance-store.js";
import "./appearance.css";

export function AppearanceButton({ onClick, disabled }) {
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      disabled={disabled}
      className="icon-button qd-appearance-trigger"
      title="外观与壁纸"
      aria-label="外观与壁纸"
      onClick={onClick}
    >
      <Palette size={17} />
    </button>
  );
}
function usePhotoURL(photo) {
  const [url, setURL] = useState(null);
  useLayoutEffect(() => {
    if (!photo) {
      setURL(null);
      return;
    }
    const link = URL.createObjectURL(photo);
    setURL(link);
    return () => URL.revokeObjectURL(link);
  }, [photo]);
  return url;
}

export function AppearanceSurface({
  account,
  open,
  onClose,
  children,
  ...attributes
}) {
  const [saved, setSaved] = useState(null);
  const [draft, setDraft] = useState(null);
  const [warning, setWarning] = useState("");
  const version = useRef(0);
  useEffect(() => {
    function reload() {
      const generation = ++version.current;
      loadAppearance(account)
        .then((v) => {
          if (generation === version.current) {
            setSaved(v);
            setWarning("");
          }
        })
        .catch(() => {
          if (generation !== version.current) return;
          setSaved((old) => old || initialAppearance);
          setWarning("未能读取本机外观设置，请检查浏览器的存储权限。");
        });
    }
    reload();
    const stop = watchAppearance(account, reload);
    return () => {
      version.current++;
      stop();
    };
  }, [account]);
  useEffect(() => {
    if (!open) setDraft(null);
  }, [open]);
  const value = (open && draft) || saved || initialAppearance;
  const preview = usePhotoURL(value.photo);
  const theme = useMemo(
    () => appearanceTokens(value, preview),
    [value, preview],
  );
  const commit = async () => {
    const generation = ++version.current;
    const result = await saveAppearance(account, value);
    if (generation === version.current) {
      setSaved(result);
      setWarning("");
      setDraft(null);
      onClose();
    }
  };
  return (
    <div
      {...attributes}
      data-qd-skin={theme.mode}
      data-qd-contrast={value.contrast || undefined}
      style={theme.style}
    >
      {children}
      {open && (
        <AppearanceEditor
          value={value}
          color={theme.color}
          photoURL={preview}
          loading={!saved}
          warning={warning}
          onChange={setDraft}
          onClose={onClose}
          onSave={commit}
        />
      )}
    </div>
  );
}

function AppearanceEditor({
  value,
  color,
  photoURL,
  onChange,
  onClose,
  onSave,
  loading,
  warning,
}) {
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState(false);
  const [cropping, setCropping] = useState(null);
  const file = useRef(null);
  const pending = useRef(0);
  const busy = reading || saving || loading;
  const photo = value.scene !== "paper";
  const custom = !colors.some(([, hex]) => hex === color);
  const change = (patch) => {
    setError("");
    onChange({ ...value, ...patch });
  };
  useEffect(
    () => () => {
      pending.current++;
    },
    [],
  );
  const upload = async (e) => {
    const item = e.currentTarget.files?.[0];
    e.currentTarget.value = "";
    if (!item) return;
    const id = ++pending.current;
    setReading(true);
    setError("");
    try {
      const blob = await importWallpaper(item);
      if (id === pending.current) setCropping({ source: blob });
    } catch (e) {
      if (id === pending.current) setError(e.message);
    } finally {
      if (id === pending.current) setReading(false);
    }
  };
  async function save() {
    if (busy) return;
    setSaving(true);
    try {
      await onSave();
    } catch {
      setPreview(false);
      setError("保存失败。请检查本机存储空间或浏览器权限，再试一次。");
      setSaving(false);
    }
  }
  const close = () => {
    if (!saving) onClose();
  };
  const range = (field, label, min, max, unit) => (
    <label className="qd-skin-range">
      <span>{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step="1"
        aria-label={label}
        disabled={!photo || (field === "transparency" && value.contrast)}
        value={
          field === "transparency" && value.contrast
            ? Math.min(12, value[field])
            : value[field]
        }
        onChange={(e) => change({ [field]: Number(e.target.value) })}
      />
      <output>
        {!photo
          ? "—"
          : (field === "transparency" && value.contrast
              ? Math.min(12, value[field])
              : value[field]) + unit}
      </output>
    </label>
  );
  if (cropping)
    return (
      <WallpaperCropper
        source={cropping.source}
        initial={cropping.initial}
        onCancel={() => setCropping(null)}
        onConfirm={(patch) => {
          change(patch);
          setCropping(null);
        }}
      />
    );
  return (
    <div
      className="qd-skin-shade"
      data-preview={preview || undefined}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <DialogSurface
        className="qd-skin-editor"
        aria-label="外观与壁纸"
        onClose={close}
      >
        <header hidden={preview}>
          <h2>
            <Palette size={18} />
            外观与壁纸
          </h2>
          <button
            className="qd-skin-reset"
            type="button"
            disabled={busy}
            onClick={() =>
              change({
                ...classicAppearance,
                photo: value.photo,
                photoSource: value.photoSource,
                photoCrop: value.photoCrop,
              })
            }
          >
            <RotateCcw size={13} />
            恢复原版
          </button>
          <button
            type="button"
            className="qd-skin-close"
            disabled={saving}
            onClick={close}
            title="放弃修改"
            aria-label="关闭外观设置"
          >
            <X size={18} />
          </button>
        </header>
        <fieldset disabled={busy} hidden={preview}>
          <div className="qd-skin-caption">
            <h3>壁纸</h3>
            <span>仅当前账号 · 保存在本机</span>
          </div>
          <div className="qd-skin-gallery" role="group" aria-label="壁纸">
            {wallpapers.map((w) => (
              <button
                key={w.id}
                type="button"
                aria-pressed={value.scene === w.id}
                className={"qd-skin-sample " + (!w.url ? "is-paper" : "")}
                onClick={() => change({ scene: w.id })}
              >
                {w.url && <img src={w.url} alt="" draggable="false" />}
                <span>{w.label}</span>
                {value.scene === w.id && (
                  <i>
                    <Check size={12} strokeWidth={3} />
                  </i>
                )}
              </button>
            ))}
          </div>
          <input
            type="file"
            hidden
            accept={acceptedWallpapers}
            ref={file}
            onChange={upload}
            aria-label="选择本机图片"
          />
          {value.photo ? (
            <div className="qd-skin-local">
              <button
                type="button"
                className="qd-skin-photo"
                aria-pressed={value.scene === "custom"}
                onClick={() => change({ scene: "custom" })}
              >
                {photoURL && <img src={photoURL} alt="" />}我的壁纸
                {value.scene === "custom" && <Check size={15} />}
              </button>
              <button
                type="button"
                aria-label="重新裁剪壁纸"
                title="重新裁剪壁纸"
                onClick={() =>
                  setCropping({
                    source: value.photoSource || value.photo,
                    initial: value.photoCrop,
                  })
                }
              >
                <Crop size={15} />
                裁剪
              </button>
              <button type="button" onClick={() => file.current.click()}>
                <ImageUp size={15} />
                更换
              </button>
              <button
                type="button"
                aria-label="移除本机壁纸"
                title="移除本机壁纸"
                onClick={() =>
                  change({
                    photo: null,
                    photoSource: null,
                    photoCrop: null,
                    scene: value.scene === "custom" ? "lake" : value.scene,
                  })
                }
              >
                <Trash2 size={15} />
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="qd-skin-upload"
              onClick={() => file.current.click()}
            >
              <ImagePlus size={16} />
              {reading ? "正在读取图片…" : "使用自己的图片"}
            </button>
          )}
          <div className="qd-skin-caption tone">
            <h3>主题色</h3>
            <button
              type="button"
              className="qd-skin-follow"
              aria-pressed={value.color === null}
              onClick={() => change({ color: null })}
            >
              {value.color === null && <Check size={13} />}跟随壁纸
            </button>
          </div>
          <div className="qd-skin-colors" role="group" aria-label="主题色">
            {colors.map(([label, hex]) => (
              <button
                key={hex}
                type="button"
                aria-label={label}
                title={label}
                aria-pressed={color === hex}
                style={{ "--chip": hex }}
                onClick={() => change({ color: hex })}
              >
                <span>
                  {color === hex && <Check size={15} strokeWidth={2.5} />}
                </span>
              </button>
            ))}
            <label
              className="qd-skin-picker"
              title="自定义主题色"
              style={custom ? { "--chip": color } : undefined}
              data-selected={custom || undefined}
            >
              <input
                type="color"
                value={color}
                aria-label="自定义主题色"
                onChange={(e) => change({ color: e.target.value })}
              />
            </label>
          </div>
          <div className="qd-skin-caption glass">
            <h3>毛玻璃</h3>
            <label className="qd-skin-read">
              <input
                type="checkbox"
                checked={value.contrast}
                onChange={(e) => change({ contrast: e.target.checked })}
              />
              增强对比
            </label>
          </div>
          {photo ? (
            <>
              {range("transparency", "卡片通透度", 0, 42, "%")}
              {range("blur", "背景模糊", 4, 40, " px")}
            </>
          ) : (
            <p className="qd-skin-muted">
              选择一张壁纸后，可调整卡片通透度和模糊程度。
            </p>
          )}
          {(error || warning) && (
            <p role="alert" className="qd-skin-error">
              {error || warning}
            </p>
          )}
        </fieldset>
        <footer>
          <button
            type="button"
            className="qd-skin-preview"
            disabled={busy}
            onClick={() => setPreview((v) => !v)}
          >
            <Eye size={15} />
            {preview ? "返回设置" : "查看全屏效果"}
          </button>
          <button type="button" disabled={saving} onClick={close}>
            取消
          </button>
          <button
            type="button"
            className="qd-skin-save"
            disabled={busy}
            onClick={save}
          >
            {saving ? "保存中…" : "应用"}
          </button>
        </footer>
      </DialogSurface>
    </div>
  );
}
