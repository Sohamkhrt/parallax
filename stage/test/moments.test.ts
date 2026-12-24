import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { Moments } from "../src/moments.ts";

const MINUTE = 60_000;

function setup(layers: number, lasts = 10 * MINUTE) {
  const state = { now: 0, captured: 0, forgotten: [] as number[], fails: false };
  const moments = new Moments<number>({
    capture: async () => {
      await turn();
      if (state.fails) throw new Error("no capture");
      return state.captured++;
    },
    forget: async (point) => void state.forgotten.push(point),
    budget: { layers, lasts },
    now: () => state.now,
  });
  return { state, moments };
}

test("clicks during a capture share it, and a later one gets its own", async () => {
  const { state, moments } = setup(56);
  const together = await Promise.all([moments.take(), moments.take(), moments.take()]);
  assert.deepEqual(together.map(({ point }) => point), [0, 0, 0]);
  state.now += 1;
  assert.equal((await moments.take()).point, 1);
});

test("an hour of clicks every second stays within the layers, and nobody starts far back", async () => {
  const { state, moments } = setup(56);
  const copies: { until: number; release: () => void }[] = [];
  let taken = 0;
  let last = -1;
  let oldest = 0;
  for (; state.now < 60 * MINUTE; state.now += 1000) {
    while (copies[0] && copies[0].until <= state.now) copies.shift()!.release();
    const { point, release } = await moments.take();
    if (point !== last) [last, taken] = [point, state.now];
    oldest = Math.max(oldest, state.now - taken);
    copies.push({ until: state.now + 10 * MINUTE, release });
    assert.ok(moments.layers <= 56, `${moments.layers} layers after ${state.now / 1000} s`);
  }
  assert.ok(oldest <= 30_000, `a copy started ${oldest / 1000} s back`);
  assert.ok(state.captured > 200, `${state.captured} captures`);
});

test("a moment is forgotten once no copy of it or of an older one is left", async () => {
  const { state, moments } = setup(56);
  const first = await moments.take();
  state.now = 1;
  const second = await moments.take();
  state.now = 2;
  await moments.take();
  second.release();
  await turn();
  assert.deepEqual(state.forgotten, []);
  assert.equal(moments.layers, 3);
  first.release();
  first.release();
  await turn();
  assert.deepEqual(state.forgotten, [0, 1]);
  assert.equal(moments.layers, 1);
});

test("a capture that fails is told to everyone who shared it, and the next click tries again", async () => {
  const { state, moments } = setup(56);
  state.fails = true;
  const both = await Promise.allSettled([moments.take(), moments.take()]);
  assert.deepEqual(both.map(({ status }) => status), ["rejected", "rejected"]);
  assert.equal(moments.layers, 0);
  state.fails = false;
  assert.equal((await moments.take()).point, 0);
});
