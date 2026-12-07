export const minCropScale = 0.12;
export const centeredCrop = { cx: 0.5, cy: 0.5, scale: 1 };
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

export function validCrop(crop) {
  return (
    !!crop &&
    ["cx", "cy", "scale"].every(
      (key) => Number.isFinite(crop[key]) && crop[key] >= 0 && crop[key] <= 1,
    ) &&
    crop.scale >= minCropScale
  );
}

// Store the centre and size relative to the original. The frame itself always
// uses the current workspace aspect, including after rotation or resizing.
export function cropRect(source, aspect, crop = centeredCrop) {
  const maxWidth = Math.min(source.width, source.height * aspect);
  const maxHeight = maxWidth / aspect;
  const width = maxWidth * clamp(crop.scale, minCropScale, 1);
  const height = width / aspect;
  const x = clamp(crop.cx * source.width - width / 2, 0, source.width - width);
  const y = clamp(
    crop.cy * source.height - height / 2,
    0,
    source.height - height,
  );
  return { x, y, width, height, maxWidth, maxHeight };
}
const normalized = (source, x, y, scale) => ({
  cx: x / source.width,
  cy: y / source.height,
  scale,
});
export function adjustCrop(source, aspect, crop, handle, dx, dy) {
  const r = cropRect(source, aspect, crop);
  if (handle === "move") {
    const x = clamp(r.x + dx, 0, source.width - r.width);
    const y = clamp(r.y + dy, 0, source.height - r.height);
    return normalized(source, x + r.width / 2, y + r.height / 2, crop.scale);
  }
  // Project the pointer movement onto the diagonal and keep the opposite
  // corner fixed. Independently clipping width and height would distort it.
  const sx = handle.includes("e") ? 1 : -1,
    sy = handle.includes("s") ? 1 : -1;
  const x = sx > 0 ? r.x : r.x + r.width,
    y = sy > 0 ? r.y : r.y + r.height;
  const limit = Math.min(
    1,
    (sx > 0 ? source.width - x : x) / r.maxWidth,
    (sy > 0 ? source.height - y : y) / r.maxHeight,
  );
  const delta =
    (sx * dx * r.maxWidth + sy * dy * r.maxHeight) /
    (r.maxWidth * r.maxWidth + r.maxHeight * r.maxHeight);
  const scale = clamp(
    crop.scale + delta,
    minCropScale,
    Math.max(minCropScale, limit),
  );
  return normalized(
    source,
    x + (sx * r.maxWidth * scale) / 2,
    y + (sy * r.maxHeight * scale) / 2,
    scale,
  );
}
