import test from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import {
  initialAppearance,
  classicAppearance,
  readAppearance,
  appearanceTokens,
  contrastRatio,
  colors,
  wallpapers,
} from "../src/ui/appearance.js";
import {
  importWallpaper,
  loadAppearance,
  saveAppearance,
} from "../src/ui/appearance-store.js";

test("每张内置壁纸有匹配的主题色，手选颜色可覆盖，原版保留旧外观", () => {
  for (const scene of wallpapers) {
    const prefs = { ...initialAppearance, scene: scene.id };
    const theme = appearanceTokens(prefs, null);
    assert.equal(theme.color, colors[scene.accent][1]);
    assert.equal(theme.mode, scene.url ? "glass" : "classic");
    if (scene.url) assert(theme.style["--qd-image"].includes(scene.url));
    assert.equal(
      appearanceTokens({ ...prefs, color: "#346ba2" }).color,
      "#346ba2",
    );
  }
  assert.equal(
    appearanceTokens({ ...classicAppearance, color: "#346ba2" }).mode,
    "tinted",
  );
  assert.equal(appearanceTokens(classicAppearance).style["--qd-image"], "none");
});

test("最大通透度和任意亮度主题色都保住标题、时间和按钮的对比度", () => {
  for (const color of [
    ...colors.map((row) => row[1]),
    "#ffffff",
    "#000000",
    "#ffe981",
    "#00ff00",
    "#0000ff",
  ]) {
    for (const transparency of [0, 12, 31, 42]) {
      const { style } = appearanceTokens({
        ...initialAppearance,
        color,
        transparency,
      });
      const floor = Math.floor(
        255 * (1 - (0.88 * transparency) / 100),
      ).toString(16);
      for (const bg of ["#" + floor.repeat(3), "#ffffff"]) {
        assert(contrastRatio(style["--qd-ink"], bg) >= 7);
        assert(contrastRatio(style["--qd-meta"], bg) >= 4.5);
        assert(contrastRatio(style["--qd-time"], bg) >= 4.5);
      }
      assert(contrastRatio(style["--qd-accent"], "#ffffff") >= 4.5);
    }
  }
  assert.equal(
    appearanceTokens({ ...initialAppearance, transparency: 42, contrast: true })
      .style["--qd-frost"],
    0.88,
  );
});

test("无效设置、非图片和缺失的本机图片不会产生任意外部网址", async () => {
  assert.deepEqual(
    readAppearance({
      scene: "custom",
      photo: "https://invalid.test",
      color: "url(x)",
      transparency: 100,
      blur: -1,
    }),
    initialAppearance,
  );
  assert.deepEqual(
    readAppearance({
      scene: "x",
      photo: new Blob(["<svg/>"], { type: "image/svg+xml" }),
    }),
    initialAppearance,
  );
  await assert.rejects(
    importWallpaper(new Blob(["text"], { type: "text/plain" })),
    /请选择/,
  );
  await assert.rejects(
    importWallpaper({ type: "image/png", size: 21 * 1024 * 1024 }),
    /20 MB/,
  );
});

test("壁纸与设置保存在同一笔本机记录，按账号隔离，移除后不再保留图片", async (t) => {
  const previous = globalThis.indexedDB;
  globalThis.indexedDB = new IDBFactory();
  t.after(() => {
    if (previous === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = previous;
  });
  const photo = new Blob(["example"], { type: "image/webp" });
  const custom = {
    ...initialAppearance,
    photo,
    scene: "custom",
    blur: 35,
    color: "#7956ad",
  };
  await saveAppearance("alice", custom);
  const own = await loadAppearance("alice");
  assert.equal(own.scene, "custom");
  assert.equal(own.blur, 35);
  assert.equal(await own.photo.text(), "example");
  assert.deepEqual(await loadAppearance("bob"), initialAppearance);
  await saveAppearance("alice", classicAppearance);
  assert.deepEqual(await loadAppearance("alice"), classicAppearance);
  await assert.rejects(saveAppearance("", custom), /登录/);
});
