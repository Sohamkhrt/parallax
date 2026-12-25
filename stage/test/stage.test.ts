import assert from "node:assert/strict";
import { Duplex } from "node:stream";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { Machines } from "../src/machines.ts";
import { Full, Stage } from "../src/stage.ts";

function fake() {
  let next = 0;
  const there = new Set<string>();
  const start = async () => {
    const id = String(next++);
    await sleep(5);
    there.add(id);
    return id;
  };
  const machines: Machines = {
    stream: start,
    copy: start,
    worn: () => false,
    connect: async () => new Duplex({ read() {}, write: (_chunk, _encoding, done) => done() }),
    remove: async (id) => void there.delete(id),
    close: async () => there.clear(),
  };
  return { machines, there };
}

const viewer = { hello() {}, frame() {}, over() {}, waiting: 0 };

test("copies being made count against the most there may be", async () => {
  const { machines, there } = fake();
  const stage = await Stage.open(machines, { most: 2, lasts: 1000, idle: 1000 });
  const jumps = await Promise.allSettled([stage.jump(), stage.jump(), stage.jump()]);
  assert.deepEqual(jumps.map((jump) => jump.status), ["fulfilled", "fulfilled", "rejected"]);
  assert.ok((jumps[2] as PromiseRejectedResult).reason instanceof Full);
  assert.equal(there.size, 3);
  await stage.close();
  assert.equal(there.size, 0);
});

test("a copy ends when its time is up, also while it is played", async () => {
  const { machines, there } = fake();
  const stage = await Stage.open(machines, { most: 2, lasts: 60, idle: 1000 });
  const { key } = await stage.jump();
  stage.play(key)!.feed.watch(viewer);
  await sleep(90);
  assert.equal(stage.play(key), undefined);
  assert.equal(there.size, 1);
  await stage.close();
});

test("a copy that nobody plays is removed, and one that is played stays", async () => {
  const { machines } = fake();
  const stage = await Stage.open(machines, { most: 3, lasts: 1000, idle: 40 });
  const [never, stays, leaves] = [await stage.jump(), await stage.jump(), await stage.jump()];
  stage.play(stays.key)!.feed.watch(viewer);
  const stop = stage.play(leaves.key)!.feed.watch(viewer);
  stop();
  stage.left(leaves.key);
  await sleep(80);
  assert.deepEqual([never, stays, leaves].map(({ key }) => stage.play(key) !== undefined), [false, true, false]);
  await stage.close();
});

test("a copy whose player left is removed, also while the wall shows it", async () => {
  const { machines, there } = fake();
  const stage = await Stage.open(machines, { most: 2, lasts: 1000, idle: 40 });
  const { key, name } = await stage.jump();
  assert.deepEqual(stage.names, [name]);
  assert.notEqual(name, key);
  stage.play(key);
  stage.watch(name)!.watch(viewer);
  stage.left(key);
  await sleep(80);
  assert.equal(stage.watch(name), undefined);
  assert.equal(there.size, 1);
  await stage.close();
});

test("a copy is handed to its player once, also when its connection is made again", async () => {
  const { machines } = fake();
  const wrote: [string, string][] = [];
  const made: Duplex[] = [];
  machines.connect = async (machine) => {
    const screen = new Duplex({ read() {}, write: (chunk: Buffer, _encoding, done) => (wrote.push([machine, chunk.toString("hex")]), done()) });
    made.push(screen);
    return screen;
  };
  const stage = await Stage.open(machines, { most: 1, lasts: 2000, idle: 2000, handover: 0x6a });
  await stage.jump();
  await sleep(20);
  made[1]!.destroy();
  await sleep(300);
  assert.equal(made.length, 3);
  assert.deepEqual(wrote, [["1", "0000000610010000006a"]]);
  await stage.close();
});

test("the stream moves to a new machine when its own is worn, and whoever watches or plays stays", async (t) => {
  const { machines, there } = fake();
  machines.worn = (source) => source === "0";
  // Each machine sends pictures that say which one it is.
  machines.connect = async (machine) => {
    const picture = Buffer.concat([Buffer.from([0, 0, 0, 11, 2, 1]), Buffer.alloc(8), Buffer.from([Number(machine)])]);
    const timer = setInterval(() => screen.push(picture), 5);
    const screen: Duplex = new Duplex({ read() {}, write: (_chunk, _encoding, done) => done(), destroy: (error, done) => (clearInterval(timer), done(error)) });
    return screen;
  };
  const stage = await Stage.open(machines, { most: 3, lasts: 5000, idle: 5000 });
  t.after(() => stage.close());
  const seen = new Set<number>();
  let over = false;
  stage.live.watch({ waiting: 0, hello() {}, frame: (bytes) => void seen.add(bytes.at(-1)!), over: () => void (over = true) });
  await stage.jump();
  await stage.jump();
  await sleep(600);
  assert.deepEqual([...seen], [0, 2]);
  assert.equal(over, false);
  assert.deepEqual([...there].sort(), ["1", "2", "3"]);
  await stage.close();
  assert.equal(there.size, 0);
});
