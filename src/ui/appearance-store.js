import { readAppearance } from "./appearance.js";
const name = "qingdan-appearance";
const fileTypes = ["image/png", "image/jpeg", "image/webp", "image/avif"];
export const acceptedWallpapers = fileTypes.join(",");

// Keep both the photo and its preferences outside the shared room and backup
// stores. A single record also makes replacing a wallpaper atomic.
function access(account, value) {
  const writing = value !== undefined;
  return new Promise((resolve, reject) => {
    if (!account) {
      reject(new Error("请先登录。"));
      return;
    }
    if (typeof indexedDB === "undefined") {
      const key = name + ":" + account;
      if (writing) {
        if (value.photo) throw Error("当前浏览器不支持保存本地壁纸。");
        localStorage.setItem(key, JSON.stringify(value));
        resolve(value);
      } else
        resolve(
          readAppearance(JSON.parse(localStorage.getItem(key) || "null")),
        );
      return;
    }
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore("preferences");
    request.onerror = () => reject(request.error);
    request.onblocked = () =>
      reject(Error("本机外观设置暂时不可用，请关闭其他轻单页面后重试。"));
    request.onsuccess = () => {
      const db = request.result;
      try {
        const tx = db.transaction(
          "preferences",
          writing ? "readwrite" : "readonly",
        );
        const store = tx.objectStore("preferences");
        const operation = writing
          ? store.put(value, account)
          : store.get(account);
        tx.onabort = () => reject(tx.error);
        tx.oncomplete = () =>
          resolve(writing ? value : readAppearance(operation.result));
      } catch (e) {
        reject(e);
      } finally {
        db.close();
      }
    };
  });
}
export const loadAppearance = (account) => access(account);
export async function saveAppearance(account, preferences) {
  const saved = await access(account, readAppearance(preferences));
  try {
    localStorage.setItem(
      name + ":" + account + ":changed",
      crypto.randomUUID(),
    );
  } catch {}
  return saved;
}
export function watchAppearance(account, listener) {
  const changed = (e) => {
    if (e.key === name + ":" + account + ":changed") listener();
  };
  window.addEventListener("storage", changed);
  return () => window.removeEventListener("storage", changed);
}
export async function importWallpaper(file) {
  if (!fileTypes.includes(file?.type))
    throw Error("请选择 JPG、PNG、WebP 或 AVIF 图片。");
  if (!file.size || file.size > 20 * 1024 * 1024)
    throw Error("请选择不超过 20 MB 的有效图片。");
  const url = URL.createObjectURL(file);
  const image = new Image();
  try {
    image.src = url;
    try {
      await image.decode();
    } catch {
      throw Error("无法读取这张图片，请换一张试试。");
    }
    const w = image.naturalWidth,
      h = image.naturalHeight;
    if (!w || !h || w * h > 64000000)
      throw Error("图片像素过大，请缩小后重试。");
    return await renderWallpaper(image, { x: 0, y: 0, width: w, height: h });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function renderWallpaper(image, rect) {
  const { x, y, width: w, height: h } = rect;
  const scale = Math.min(1, 2560 / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("浏览器暂时无法处理图片。");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, x, y, w, h, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve) =>
    canvas.toBlob(resolve, "image/webp", 0.91),
  );
  if (!blob) throw Error("无法处理这张图片，请换一张试试。");
  return blob;
}
