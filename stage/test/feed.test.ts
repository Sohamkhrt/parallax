import assert from "node:assert/strict";
import { Duplex } from "node:stream";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Feed, type Viewer } from "../src/feed.ts";
import { Reader, isInput, packed, type Screen } from "../src/wire.ts";

const hello = (width = 640) => packed(Buffer.concat([Buffer.from([1]), Buffer.from(JSON.stringify({ width, height: 400, fps: 35 }))]));
const video = (key: boolean, mark: number) => packed(Buffer.concat([Buffer.from([2, key ? 1 : 0]), Buffer.alloc(8), Buffer.from([mark])]));

/** A machine's end of a connection: what it is sent, and a way to say things. */
function machine() {
  const got: Buffer[] = [];
  const stream = new Duplex({ read() {}, write: (chunk: Buffer, _encoding, done) => (got.push(chunk), done()) });
  return { stream, got, say: (...all: Buffer[]) => void stream.push(Buffer.concat(all)), keyframes: () => got.filter((b) => b[4] === 19).length };
}

function browser(): Viewer & { marks: number[]; screens: Screen[]; ended: boolean; waiting: number } {
  return {
    marks: [],
    screens: [],
    ended: false,
    waiting: 0,
    hello(screen) { this.screens.push(screen); },
    frame(bytes) { this.marks.push(bytes.at(-1)!); },
    over() { this.ended = true; },
  };
}

test("messages are read however the network cuts them", () => {
  const all = Buffer.concat([hello(), video(true, 1), video(false, 2)]);
  for (const size of [1, 3, 7, all.length]) {
    const reader = new Reader();
    const said = [];
    for (let at = 0; at < all.length; at += size) said.push(...reader.read(all.subarray(at, at + size)));
    assert.deepEqual(said.map((one) => ("frame" in one ? [one.frame.key, one.frame.bytes.at(-1)] : one.hello.width)), [640, [true, 1], [false, 2]]);
  }
});

test("a machine that says nonsense is refused", () => {
  assert.throws(() => [...new Reader().read(Buffer.from([0xff, 0xff, 0xff, 0xff, 0]))]);
  assert.throws(() => [...new Reader().read(packed(Buffer.from([9, 9])))]);
});

test("a browser may send input and nothing else", () => {
  assert.ok(isInput(Buffer.from([16, 1, 0, 0, 0xff, 0x53])));
  assert.ok(!isInput(Buffer.from([16, 1])));
  assert.ok(!isInput(Buffer.from([19])));
  assert.ok(!isInput(Buffer.alloc(0)));
});

test("a viewer starts at a keyframe, and a crowd shares one", async () => {
  const { stream, say, keyframes } = machine();
  const feed = new Feed(async () => stream);
  const [first, second] = [browser(), browser()];
  feed.watch(first);
  feed.watch(second);
  await sleep(20);
  assert.equal(keyframes(), 1);
  say(hello(), video(false, 1), video(true, 2), video(false, 3));
  await sleep(20);
  assert.deepEqual([first.marks, second.marks], [[2, 3], [2, 3]]);
  assert.equal(first.screens.length, 1);
  feed.close();
  assert.ok(first.ended && second.ended);
});

test("a viewer that falls behind waits for a keyframe, and the others do not", async () => {
  const { stream, say } = machine();
  const feed = new Feed(async () => stream);
  const [slow, quick] = [browser(), browser()];
  feed.watch(slow);
  feed.watch(quick);
  say(hello(), video(true, 1));
  await sleep(20);
  slow.waiting = 1e9;
  say(video(false, 2));
  await sleep(20);
  slow.waiting = 0;
  say(video(false, 3), video(true, 4), video(false, 5));
  await sleep(20);
  assert.deepEqual(slow.marks, [1, 4, 5]);
  assert.deepEqual(quick.marks, [1, 2, 3, 4, 5]);
  feed.close();
});

test("a lost connection is made again, and nobody gets a frame before its keyframe", async () => {
  const ends = [machine(), machine()];
  let at = 0;
  const feed = new Feed(async () => ends[at++]!.stream);
  const one = browser();
  feed.watch(one);
  ends[0]!.say(hello(), video(true, 1));
  await sleep(20);
  ends[0]!.stream.destroy();
  await sleep(120);
  ends[1]!.say(hello(), video(false, 2), video(true, 3));
  await sleep(20);
  assert.deepEqual(one.marks, [1, 3]);
  feed.close();
});
