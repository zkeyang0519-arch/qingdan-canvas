import { validCrop } from "./wallpaper-crop.js";

export const colors = [
  ["松石", "#266c60"],
  ["苔绿", "#53763d"],
  ["海蓝", "#346ba2"],
  ["鸢尾", "#7456a5"],
  ["玫瑰", "#a84e70"],
  ["琥珀", "#a35e27"],
];

export const wallpapers = [
  { id: "paper", label: "纯色", accent: 0 },
  {
    id: "lake",
    label: "山湖晨雾",
    accent: 0,
    url: "/wallpapers/jade-lake.png",
  },
  {
    id: "spring",
    label: "春日花园",
    accent: 4,
    url: "/island/meadow/spring-v3.webp",
  },
  {
    id: "summer",
    label: "夏日林间",
    accent: 1,
    url: "/island/meadow/summer-v3.webp",
  },
  {
    id: "autumn",
    label: "秋日麦田",
    accent: 5,
    url: "/island/meadow/autumn-v3.webp",
  },
  {
    id: "winter",
    label: "冬日初雪",
    accent: 2,
    url: "/island/meadow/winter-v3.webp",
  },
];
export const initialAppearance = {
  scene: "lake",
  color: null,
  transparency: 31,
  blur: 20,
  contrast: false,
  photo: null,
  photoSource: null,
  photoCrop: null,
};
export const classicAppearance = { ...initialAppearance, scene: "paper" };
const hex = /^#[0-9a-f]{6}$/i;
const within = (v, a, b, defaultValue) =>
  Number.isInteger(v) && v >= a && v <= b ? v : defaultValue;
const isPhoto = (value) =>
  value instanceof Blob && /^image\/(jpeg|png|webp|avif)$/.test(value.type);
export function readAppearance(value) {
  const v = value || {};
  const photo = isPhoto(v.photo) ? v.photo : null;
  return {
    scene:
      wallpapers.some((w) => w.id === v.scene) ||
      (v.scene === "custom" && photo)
        ? v.scene
        : initialAppearance.scene,
    color: typeof v.color === "string" && hex.test(v.color) ? v.color : null,
    transparency: within(v.transparency, 0, 42, initialAppearance.transparency),
    blur: within(v.blur, 4, 40, initialAppearance.blur),
    contrast: v.contrast === true,
    photo,
    photoSource: photo && isPhoto(v.photoSource) ? v.photoSource : null,
    photoCrop: photo && validCrop(v.photoCrop) ? v.photoCrop : null,
  };
}

const channels = (color) =>
  color
    .slice(1)
    .match(/../g)
    .map((c) => parseInt(c, 16));
function luminance(rgb) {
  const [r, g, b] = rgb
    .map((v) => v / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrastRatio(a, b) {
  const l1 = luminance(channels(a)),
    l2 = luminance(channels(b));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
const toHex = (values) =>
  "#" + values.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
function readable(color, backdrop, min) {
  const rgb = channels(color);
  for (let step = 0; step < 100; step += 2) {
    const candidate = toHex(rgb.map((v) => v * (1 - step / 100)));
    if (contrastRatio(candidate, backdrop) >= min) return candidate;
  }
  return "#000000";
}
export function appearanceTokens(prefs, localUrl) {
  const scene = wallpapers.find((w) => w.id === prefs.scene);
  const photo = scene?.url || (prefs.scene === "custom" ? localUrl : null);
  const color = prefs.color ?? colors[scene?.accent ?? 0][1];
  const accent = readable(color, "#edf1ef", 4.5);
  const glass = prefs.scene !== "paper";
  const opacity = glass
    ? 1 -
      (prefs.contrast ? Math.min(12, prefs.transparency) : prefs.transparency) /
        100
    : 1;
  // Bound contrast against a pure black photo, without sampling or uploading it.
  // The wallpaper veil is at least 12% white, and the card base is pure white.
  const floor = Math.floor(255 * (opacity + (1 - opacity) * 0.12));
  const darkest = toHex([floor, floor, floor]);
  const meta = readable(prefs.contrast ? "#313d3b" : "#53645f", darkest, 4.5);
  return {
    mode: glass
      ? "glass"
      : prefs.color || prefs.contrast
        ? "tinted"
        : "classic",
    color,
    style: {
      "--qd-image": photo ? 'url("' + photo + '")' : "none",
      "--qd-color": color,
      "--qd-accent": accent,
      "--qd-ink": readable("#172421", darkest, 7),
      "--qd-meta": meta,
      "--qd-time": readable(accent, darkest, 4.5),
      "--qd-frost": opacity,
      "--qd-blur": prefs.blur + "px",
    },
  };
}
