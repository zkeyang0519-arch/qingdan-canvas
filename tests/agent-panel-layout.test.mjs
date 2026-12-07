import test from "node:test";
import assert from "node:assert/strict";
import {
  adjustPanel,
  fitPanel,
  panelBounds,
  validPanelLayout,
} from "../src/agent/panel-layout.js";

const start = { width: 408, height: 504, right: 18, top: 220 };
const bounds = panelBounds(1440, 900, true);

test("轻单助手四条边和四个角缩放时固定对边，拖过边界也不翻转", () => {
  for (const edge of ["n", "s", "w", "e", "nw", "ne", "sw", "se"]) {
    for (const distance of [-5000, -80, 80, 5000]) {
      const box = adjustPanel(start, edge, distance, distance, bounds);
      assert.deepEqual(fitPanel(box, bounds), box, edge);
      if (edge.includes("e")) {
        assert.equal(box.right + box.width, start.right + start.width);
      } else assert.equal(box.right, start.right);
      if (edge.includes("n")) {
        assert.equal(box.top + box.height, start.top + start.height);
      } else assert.equal(box.top, start.top);
    }
  }
  assert.deepEqual(adjustPanel(start, "sw", -160, 84, bounds), {
    ...start,
    width: 568,
    height: 588,
  });
});

test("移动助手限制在可见区域，缩小浏览器再恢复时保留原尺寸", () => {
  const moved = adjustPanel(start, "move", -5000, 5000, bounds);
  assert.equal(moved.right + moved.width, 1440 - 12);
  assert.equal(moved.top + moved.height, 900 - 12);
  const fitted = fitPanel(moved, panelBounds(720, 480, true));
  assert.equal(fitted.top, 64);
  assert.equal(fitted.height, 404);
  assert.deepEqual(fitPanel(moved, bounds), moved);
  const full = { width: 684, height: 386, right: 18, top: 76 };
  assert.deepEqual(fitPanel(full, panelBounds(720, 480, false)), full);
});

test("手机底部助手只改高度，软键盘出现后仍在可见区域", () => {
  const phone = panelBounds(390, 844, true);
  const sheet = fitPanel(start, phone);
  assert.deepEqual(sheet, { width: 390, height: 504, right: 0, top: 340 });
  const taller = adjustPanel(sheet, "n", 45, -125, phone);
  assert.equal(taller.height, 629);
  assert.equal(taller.top + taller.height, 844);
  assert.deepEqual(fitPanel(taller, panelBounds(390, 317, true)), {
    width: 390,
    height: 293,
    right: 0,
    top: 24,
  });
});

test("助手布局可还原，忽略缺字段、负数或无效的本机记录", () => {
  assert.equal(validPanelLayout(start), true);
  assert.equal(validPanelLayout(null), true);
  for (const value of [
    {},
    undefined,
    "old",
    { ...start, height: 0 },
    { ...start, width: Infinity },
    { ...start, top: -1 },
  ]) {
    assert.equal(validPanelLayout(value), false);
  }
});
