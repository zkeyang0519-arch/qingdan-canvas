import test from "node:test";
import assert from "node:assert/strict";
import {
  completionFlightTransforms,
  completionPoseAt,
  completionTiming,
  completionTravelAt,
  createCompletionMotion,
} from "../src/canvas/taskCompletionMotion.js";
import { fadeSlide } from "../src/ui/fade-slide.js";

test("完成动画从原行落到目标行，多个任务同时落入时可以跟随移动的目标", () => {
  const fromRect = { x: 20, y: 320, width: 400, height: 60 };
  const toRect = { x: 640, y: 100, width: 240, height: 54 };
  const motion = createCompletionMotion({ fromRect, toRect, visible: true });
  const frames = completionFlightTransforms(motion);
  assert.deepEqual(completionPoseAt(motion, 0), { x: 0, y: 0, scaleX: 1, scaleY: 1 });
  assert.equal(frames.length, motion.duration / 10 + 1);
  assert.equal(completionTravelAt(completionTiming.confirmed), 0);
  assert.equal(completionTravelAt(completionTiming.arrived), 1);
  for (const time of [90, 240, 400, motion.duration]) {
    const base = completionPoseAt(motion, time);
    const shifted = completionPoseAt(motion, time, { ...toRect, y: 140 });
    assert.ok(Math.abs(shifted.y - base.y - 40 * completionTravelAt(time)) < 1e-8);
  }
  assert.deepEqual(completionPoseAt(motion, motion.duration), {
    x: 620, y: -220, scaleX: 0.6, scaleY: 0.9,
  });
});

test("减少动态效果或标签页隐藏时，助手立即结束退出，不遗留透明度和位置", () => {
  let reduced = true;
  let finished = 0;
  const cleared = [];
  const node = {
    style: { removeProperty: (name) => cleared.push(name) },
    animate: () => assert.fail("不应启动动画"),
  };
  globalThis.window = { matchMedia: () => ({ matches: reduced }) };
  globalThis.document = { hidden: false };
  try {
    for (const hidden of [false, true]) {
      document.hidden = hidden;
      reduced = !hidden;
      fadeSlide(node, { offset: -6, duration: 0.12, exit: true }, () => finished++);
    }
    assert.equal(finished, 2);
    assert.deepEqual(cleared, ["opacity", "translate", "opacity", "translate"]);
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
});
