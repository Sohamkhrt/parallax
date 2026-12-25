/**
 * Tries what only a real cluster can answer, and prints it: is a copy the same computer at the same second, how long
 * does a jump take and which part of it, does its picture work, and what happens past virtax's 64 layers.
 *
 *   VIRTAX_API=... VIRTAX_API_KEY=... IMAGE=... node try/jump.ts [jumps] [copies at once]
 */
import { mkdir, statfs, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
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
const jumping = await connect();
/** How long each step of the jumps took, in milliseconds. */
const steps: Record<string, number[]> = {};
function timed<Of extends object>(of: Of, name: keyof Of & string) {
  const does = (of[name] as (...given: unknown[]) => Promise<unknown>).bind(of);
  const timing = async (...given: unknown[]) => {
    const from = performance.now();
    try {
      return await does(...given);
    } finally {
      (steps[name] ??= []).push(performance.now() - from);
    }
  };
  Object.defineProperty(of, name, { value: timing });
}
for (const name of ["capture", "create", "until", "exec"] as const) timed(jumping.machine, name);
timed(jumping.image, "point");
const machines = new VirtaxMachines(jumping, {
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

async function firstPicture(machine: string): Promise<void> {
  const from = performance.now();
  const feed = new Feed(() => machines.connect(machine));
  await new Promise<void>((resolve, reject) => {
    const late = setTimeout(() => reject(new Error("no picture in 15 s")), 15_000);
    feed.watch({ waiting: 0, hello: () => {}, frame: () => (clearTimeout(late), resolve()), over: () => {} });
  }).finally(() => feed.close());
  (steps.picture ??= []).push(performance.now() - from);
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
  say("computer", `${cpus().length} of ${cpus()[0]?.model}`);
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

  // The first copy stays throughout, so that its layers cannot be merged.
  const there = [await machines.copy(source)];
  let made = 0;
  let refused: string | undefined;
  for (const running of jumps ? [1, 4, atOnce] : []) {
    while (there.length < running && !refused) there.push(await machines.copy(source));
    const took: number[] = [];
    for (const name in steps) steps[name] = [];
    for (let n = 0; n < Math.ceil(jumps / 3) && !refused; n++) {
      const from = performance.now();
      try {
        const machine = await machines.copy(source);
        there.push(machine);
        await firstPicture(machine);
        took.push(performance.now() - from);
      } catch (error) {
        refused = `jump ${made + 1}: ${(error as Error).message}`;
        break;
      }
      made++;
      await machines.remove(there.splice(there.length > 2 ? 1 : -1, 1)[0]!);
    }
    if (took.length) say(`from click to picture in ms with ${running} copies running: median, 95%, longest`, [0.5, 0.95, 1].map((at) => percentile(took, at)));
    say("  its steps, median", Object.fromEntries(Object.entries(steps).map(([name, each]) => [name, each.length ? percentile(each, 0.5) : null])));
    const seen = await Promise.all(there.map((machine) => watch(machine, 5000)));
    say(`  ${there.length} copies watched at once, frames in 5 s`, seen.map(({ frames }) => frames));
    check(`every one of ${there.length} copies has a picture`, seen.every(({ frames }) => frames > 0));
  }
  check(`${made} jumps with one copy held throughout${refused ? ` (${refused})` : ""}`, !refused);
  for (const machine of there.splice(1)) await machines.remove(machine);

  // Without the budget: captures one after another, while a copy holds the layers of the first. With 0 jumps the
  // machine has few layers before this, so that what is counted is the limit.
  const each: number[] = [];
  let ended = "no end within 80";
  const free = async () => Math.round(Number(await statfs("/").then(({ bavail, bsize }) => bavail * bsize)) / 2 ** 30);
  say("free disk before, GiB", await free());
  for (let n = 1; n <= 80; n++) {
    const from = performance.now();
    const point = await client.machine.capture(id.machine(source), { labels: { parallax: "try" } });
    try {
      await client.waitForReady(point, { signal: AbortSignal.timeout(15_000) });
      each.push(performance.now() - from);
    } catch (error) {
      ended = `capture ${n}: ${(error as Error).message}`;
      say("the point that was not ready", (await client.point.list()).find(({ id }) => id === point.id));
      break;
    }
  }
  say("captures without a budget, a copy held", ended);
  say("each in ms", each.map(Math.round));
  say("free disk after, GiB", await free());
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
