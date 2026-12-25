import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { Moments } from "../src/moments.ts";

function setup(most = 56) {
  const state = { captured: 0, forgotten: [] as number[], fails: false };
  const moments = new Moments<number>({
    capture: async () => {
      await turn();
      if (state.fails) throw new Error("no capture");
      return state.captured++;
    },
    forget: async (point) => void state.forgotten.push(point),
    most,
  });
  return { state, moments };
}

test("clicks during a capture share it, and a later one gets its own", async () => {
  const { moments } = setup();
  const together = await Promise.all([moments.take(), moments.take(), moments.take()]);
  assert.deepEqual(together.map(({ point }) => point), [0, 0, 0]);
  assert.equal((await moments.take()).point, 1);
});

test("a machine is captured only so often, is worn before that, and later clicks start from the last capture", async () => {
  const { state, moments } = setup(8);
  const worn = [];
  const points = [];
  for (let n = 0; n < 10; n++) {
    // Every copy leaves at once: that gives no capture back.
    const { point, release } = await moments.take();
    release();
    points.push(point);
    worn.push(moments.worn);
  }
  assert.equal(worn.indexOf(true), 5);
  assert.deepEqual(points, [0, 1, 2, 3, 4, 5, 6, 7, 7, 7]);
  assert.equal(state.captured, 8);
});

test("a moment is forgotten once no copy of it is left, and the latest stays", async () => {
  const { state, moments } = setup();
  const [first, second, third] = [await moments.take(), await moments.take(), await moments.take()];
  second.release();
  third.release();
  await turn();
  assert.deepEqual(state.forgotten, [1]);
  first.release();
  first.release();
  await turn();
  assert.deepEqual(state.forgotten, [1, 0]);
});

test("a retired machine ends its last capture first, and keeps no moment but those that have copies", async () => {
  const { state, moments } = setup();
  const kept = await moments.take();
  (await moments.take()).release();
  const under = moments.take();
  await moments.retire();
  assert.equal(state.captured, 3);
  (await under).release();
  await turn();
  assert.deepEqual(state.forgotten.sort(), [1, 2]);
  await assert.rejects(moments.take(), /cannot be captured/);
  kept.release();
  await turn();
  assert.deepEqual(state.forgotten, [1, 2, 0]);
});

test("a capture that fails is told to everyone who shared it, and the next click tries again", async () => {
  const { state, moments } = setup();
  state.fails = true;
  const both = await Promise.allSettled([moments.take(), moments.take()]);
  assert.deepEqual(both.map(({ status }) => status), ["rejected", "rejected"]);
  state.fails = false;
  assert.equal((await moments.take()).point, 0);
});
