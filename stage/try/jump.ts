/**
 * Tries what only a real cluster can answer, and prints it: is a copy the same computer at the same second, how long
 * does a jump take, does its picture work, and what happens past virtax's 64 layers.
 *
 *   VIRTAX_API=... VIRTAX_API_KEY=... IMAGE=... node try/jump.ts [jumps] [copies at once]
 */
import { writeFile, mkdir } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { connect, id } from "virtax";
import { Feed, type Viewer } from "../src/feed.ts";
import { VirtaxMachines } from "../src/virtax.ts";
import type { Screen } from "../src/wire.ts";

const jumps = Number(process.argv[2] ?? 70);
const atOnce = Number(process.argv[3] ?? 4);
const out = process.env.OUT ?? "out";
await mkdir(out, { recursive: true });

const client = await connect();
const machines = new VirtaxMachines(await connect(), {
  image: process.env.IMAGE!,
  credentials: process.env.IMAGE_USER ? { username: process.env.IMAGE_USER, password: process.env.IMAGE_PASSWORD ?? "" } : undefined,
  name: "try",
  cpus: 1,
  memory: Number(process.env.MEMORY_MIB ?? 512) * 1024 * 1024,
  lasts: 600_000,
});
const failures: string[] = [];
const say = (what: string, value: unknown) => console.log(`${what}: ${JSON.stringify(value)}`);
const check = (what: string, holds: boolean) => {
  say(what, holds ? "yes" : "NO");
  if (!holds) failures.push(what);
};

async function inside(machine: string, script: string): Promise<string> {
  const ran = await client.machine.exec(id.machine(machine), ["sh", "-c", script]);
  if (ran.code !== 0) throw new Error(`${script}: ${new TextDecoder().decode(ran.errors)}`);
  return new TextDecoder().decode(ran.output).trim();
}

/** Watches a machine for a while: what came, and when the first picture did. */
async function watch(machine: string, milliseconds: number, file?: string) {
  const from = performance.now();
  const seen = { frames: 0, bytes: 0, first: 0, screen: undefined as Screen | undefined };
  const video: Buffer[] = [];
  const feed = new Feed(() => machines.connect(machine));
  const viewer: Viewer = {
    waiting: 0,
    hello: (screen) => void (seen.screen = screen),
    frame: (bytes) => {
      seen.first ||= performance.now() - from;
      seen.frames++;
      seen.bytes += bytes.length;
      video.push(bytes);
    },
    over: () => {},
  };
  feed.watch(viewer);
  await sleep(milliseconds);
  feed.close();
  // Each frame has its kind and its time, 9 bytes, before the video itself.
  if (file) await writeFile(`${out}/${file}`, Buffer.concat(video.map((bytes) => bytes.subarray(9))));
  return { frames: seen.frames, kilobytes: Math.round(seen.bytes / 1024), first: Math.round(seen.first), screen: seen.screen };
}

const percentile = (values: number[], at: number) => Math.round([...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * at))]!);

/** Ends the whole try when it hangs, with what the cluster says of everything in it. */
const deadline = setTimeout(async () => {
  console.error("no end after the time it was given; the cluster has:");
  const soon = AbortSignal.timeout(10_000);
  soon.onabort = () => process.exit(2);
  for (const list of [client.disk.list(), client.machine.list(), client.point.list()]) {
    for (const thing of await list) console.error(JSON.stringify(thing));
  }
  process.exit(2);
}, Number(process.env.DEADLINE_SECONDS ?? 600) * 1000);

try {
  let from = performance.now();
  const source = await machines.stream();
  say("stream's machine made in ms", Math.round(performance.now() - from));
  for (let tries = 0; (await watch(source, 1000)).frames === 0; tries++) if (tries > 30) throw new Error("the stream has no picture");
  await sleep(5000);
  say("the stream, 3 s", await watch(source, 3000, "stream.h264"));

  // A process that counts, only in memory. A copy has the same process, and its count goes on from there.
  await inside(source, "nohup sh -c 'n=0; while true; do n=$((n+1)); echo $n > /dev/shm/count; sleep 0.1; done' >/dev/null 2>&1 & echo $! > /dev/shm/counter");
  await sleep(2000);
  const look = "cat /dev/shm/counter /dev/shm/count; pgrep -f chocolate-doom | head -1; cat /proc/sys/kernel/random/boot_id";
  const before = (await inside(source, look)).split("\n");
  from = performance.now();
  const copy = await machines.copy(source);
  say("first jump in ms", Math.round(performance.now() - from));
  const [counter, count, doom, boot] = (await inside(copy, look)).split("\n");
  say("before, in the stream", before);
  say("after, in the copy", [counter, count, doom, boot]);
  check("the copy has the stream's processes", counter === before[0] && doom === before[2]);
  check("the count goes on from that second", Number(count) >= Number(before[1]) && Number(count) < Number(before[1]) + 100);
  const picture = await watch(copy, 3000, "copy.h264");
  say("the copy, 3 s", picture);
  check("the copy has a picture", picture.frames > 0);
  check("the stream goes on", (await watch(source, 2000)).frames > 0);
  await machines.remove(copy);

  const took: number[] = [];
  const there: string[] = [];
  let refused: string | undefined;
  for (let n = 0; n < jumps && !refused; n++) {
    from = performance.now();
    try {
      there.push(await machines.copy(source));
      took.push(performance.now() - from);
    } catch (error) {
      refused = `jump ${n + 1}: ${(error as Error).message}`;
    }
    // The first copy stays, so that its layers cannot be merged.
    if (there.length > atOnce) await machines.remove(there.splice(1, 1)[0]!);
  }
  say("jumps in a row", took.length);
  if (took.length) say("a jump in ms: median, 95%, longest", [percentile(took, 0.5), percentile(took, 0.95), percentile(took, 1)]);
  check(`${jumps} jumps with one copy held throughout${refused ? ` (${refused})` : ""}`, !refused);

  const all = await Promise.all(there.map((machine) => watch(machine, 5000)));
  say(`${there.length} copies watched at once, 5 s`, all.map(({ frames, kilobytes, first }) => ({ frames, kilobytes, first })));
  check("every copy has a picture", all.every(({ frames }) => frames > 0));

  // Without the budget: captures one after another, while a copy holds the layers of the first.
  const points = [];
  let ended = "no end within 80";
  for (let n = 1; n <= 80; n++) {
    try {
      const point = await client.machine.capture(id.machine(source), { labels: { parallax: "try" } });
      points.push(await client.waitForReady(point, { signal: AbortSignal.timeout(15_000) }));
    } catch (error) {
      ended = `capture ${n}: ${(error as Error).message}`;
      break;
    }
  }
  say("captures without a budget, a copy held", ended);
} catch (error) {
  console.error(error);
  failures.push(String(error));
} finally {
  clearTimeout(deadline);
  await machines.close().catch((error: unknown) => failures.push(`not all was removed: ${error}`));
  await client.close();
}
say("failures", failures);
process.exitCode = failures.length ? 1 : 0;
