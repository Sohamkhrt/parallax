/**
 * Keeps players coming and going on a running stage, and prints every few minutes what could grow: memory, disk, and
 * what the cluster has.
 *
 *   VIRTAX_API=... VIRTAX_API_KEY=... node try/soak.ts <minutes> <process id of the stage>
 */
import { readFile, statfs } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { connect } from "virtax";
import WebSocket from "ws";

const site = "http://localhost:8080";
const [minutes, stage] = [Number(process.argv[2]), process.argv[3]!];
const client = await connect();
const until = performance.now() + minutes * 60_000;
let took: number[] = [];
let [jumps, refused, unseen, frames] = [0, 0, 0, 0];

const live = new WebSocket(`${site.replace("http", "ws")}/live`);
let [frame, still] = [performance.now(), 0];
live.on("message", (_message, binary) => {
  if (!binary) return;
  frames++;
  still = Math.max(still, performance.now() - frame);
  frame = performance.now();
});
let ended = false;
live.on("close", () => (ended = true));

async function player(): Promise<void> {
  while (performance.now() < until) {
    const click = performance.now();
    const answer = await fetch(`${site}/jump`, { method: "POST" });
    const answered = performance.now() - click;
    if (answer.ok) {
      const { key } = (await answer.json()) as { key: string };
      const socket = new WebSocket(`${site.replace("http", "ws")}/play/${key}`);
      const seen = await new Promise<boolean>((resolve) => {
        setTimeout(() => resolve(false), 15_000);
        socket.on("message", (_message, binary) => binary && resolve(true));
        socket.on("error", () => resolve(false));
      });
      jumps++;
      const all = performance.now() - click;
      if (seen) took.push(all);
      else unseen++;
      if (all > 5000) console.log(JSON.stringify({ slow: new Date().toISOString(), answered: Math.round(answered), all: Math.round(all) }));
      await sleep(5000 + Math.random() * 30_000);
      socket.terminate();
    } else refused++;
    await sleep(1000 + Math.random() * 4000);
  }
}

const line = (text: string, name: string) => Number(new RegExp(`${name}:\\s+(\\d+)`).exec(text)?.[1] ?? NaN) / 1024;
async function look(): Promise<void> {
  const { bavail, bsize } = await statfs("/");
  const [machines, points, disks, pool] = await Promise.all([client.machine.list(), client.point.list(), client.disk.list(), client.cluster.pool()]);
  const sorted = took.sort((a, b) => a - b);
  took = [];
  console.log(JSON.stringify({
    minute: Math.round(minutes - (until - performance.now()) / 60_000),
    jumps, refused, unseen,
    median: Math.round(sorted[sorted.length >> 1] ?? 0), longest: Math.round(sorted.at(-1) ?? 0),
    frames, still: Math.round(still),
    stageMiB: Math.round(line(await readFile(`/proc/${stage}/status`, "utf8"), "VmRSS")),
    freeMemoryMiB: Math.round(line(await readFile("/proc/meminfo", "utf8"), "MemAvailable")),
    freeDiskGiB: Math.round((bavail * bsize) / 2 ** 30),
    poolMiB: Math.round(pool.volumes.reduce((sum, { used }) => sum + Number(used), 0) / 2 ** 20),
    machines: machines.length, points: points.length, disks: disks.length,
  }));
  [frames, still] = [0, 0];
}

const playing = [player(), player(), player()];
await look();
while (performance.now() < until) {
  await sleep(Math.min(until - performance.now(), 5 * 60_000));
  await look();
}
await Promise.all(playing);
// With every copy gone, what is still there is what the jumps left behind.
await sleep(30_000);
await look();
console.log(JSON.stringify({ jumps, refused, unseen, streamEnded: ended }));
process.exitCode = ended || refused || unseen ? 1 : 0;
live.terminate();
await client.close();
