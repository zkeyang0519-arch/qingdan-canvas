import test from "node:test";
import assert from "node:assert/strict";
import {
  adjustCrop,
  centeredCrop,
  cropRect,
  validCrop,
} from "../src/ui/wallpaper-crop.js";
import { readAppearance } from "../src/ui/appearance.js";
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, a + " ≠ " + b);
test("壁纸选框初始最大且居中，横屏、竖屏和四个角缩放始终保持窗口比例", () => {
  for (const source of [
    { width: 2048, height: 1920 },
    { width: 200, height: 1900 },
    { width: 1300, height: 240 },
  ]) {
    for (const ratio of [16 / 9, 390 / 844, 1, 2.4]) {
      const full = cropRect(source, ratio);
      near(full.x * 2 + full.width, source.width);
      near(full.y * 2 + full.height, source.height);
      near(Math.max(full.width / source.width, full.height / source.height), 1);
      for (const edge of ["nw", "ne", "se", "sw", "move"]) {
        for (const dx of [40, -40, 1e5, -1e5]) {
          const original = { ...centeredCrop, scale: 0.6 };
          const next = adjustCrop(source, ratio, original, edge, dx, dx / 2);
          assert.ok(validCrop(next));
          const from = cropRect(source, ratio, original),
            to = cropRect(source, ratio, next);
          near(to.width / to.height, ratio);
          assert(
            to.x >= 0 &&
              to.y >= 0 &&
              to.x + to.width <= source.width + 1e-7 &&
              to.y + to.height <= source.height + 1e-7,
          );
          if (edge === "move") near(from.width, to.width);
          else {
            near(
              from.x + (edge.includes("w") ? from.width : 0),
              to.x + (edge.includes("w") ? to.width : 0),
            );
            near(
              from.y + (edge.includes("n") ? from.height : 0),
              to.y + (edge.includes("n") ? to.height : 0),
            );
          }
        }
      }
    }
  }
});
test("保存裁剪来源，兼容未裁剪的历史壁纸，移除和无效参数不保留选框", () => {
  const photo = new Blob(["cropped"], { type: "image/webp" }),
    photoSource = new Blob(["original"], { type: "image/webp" });
  const settings = {
    scene: "custom",
    photo,
    photoSource,
    photoCrop: centeredCrop,
  };
  assert.equal(readAppearance(settings).photoSource, photoSource);
  assert.equal(readAppearance({ scene: "custom", photo }).photo, photo);
  assert.equal(readAppearance({ ...settings, photo: null }).photoSource, null);
  assert.equal(
    readAppearance({ ...settings, photoCrop: { cx: 0.5, cy: 2, scale: -1 } })
      .photoCrop,
    null,
  );
});
