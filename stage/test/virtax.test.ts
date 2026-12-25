import assert from "node:assert/strict";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { connect } from "virtax";
import { control } from "virtax/testing";
import { stream, VirtaxMachines } from "../src/virtax.ts";
import { ALONE } from "../src/wire.ts";

const options = { image: "parallax.example/doom:1", name: "test", cpus: 1, memory: 512 * 1024 * 1024 };

async function setup(t: TestContext) {
  const fake = await control();
  t.after(() => fake.close());
  const sign = () => connect({ endpoint: "api.virtax.example", apiKey: "key" });
  const open = async () => new VirtaxMachines(await sign(), options);
  const { machines, points, disks } = fake.state as Record<string, Map<string, Record<string, any>>>;
  return { machines: await open(), open, sign, there: { machines: machines!, points: points!, disks: disks! } };
}

test("a copy carries on from a point, has no network, and is told over its first connection that it is alone", async (t) => {
  const { machines, there } = await setup(t);
  const source = await machines.stream();
  const copy = await machines.copy(source);
  assert.equal(there.machines.size, 2);
  for (const machine of there.machines.values()) assert.deepEqual(machine.shape.devices.map((device: object) => Object.keys(device).filter((key) => key === "net")), [[]]);
  // The fake machine says back what it hears.
  const tunnel = await machines.connect(copy);
  const [heard] = await once(tunnel, "data");
  assert.deepEqual(heard, ALONE);
  tunnel.destroy();
  await machines.close();
});

test("players who jump together share a capture, and nothing is left at the end", async (t) => {
  const { machines, there } = await setup(t);
  const source = await machines.stream();
  const before = new Set(there.points.keys());
  const copies = await Promise.all([machines.copy(source), machines.copy(source), machines.copy(source)]);
  assert.equal(new Set(copies).size, 3);
  assert.equal([...there.points.keys()].filter((point) => !before.has(point)).length, 1);
  for (const copy of copies) await machines.remove(copy);
  assert.equal(there.machines.size, 1);
  await machines.close();
  assert.deepEqual([there.machines.size, there.points.size, there.disks.size], [0, 0, 0]);
});

test("the stream moves to a new machine, and copies of the old one stay", async (t) => {
  const { machines, there } = await setup(t);
  const old = await machines.stream();
  const copy = await machines.copy(old);
  while (!machines.worn(old)) await machines.remove(await machines.copy(old));
  const next = await machines.stream();
  assert.equal(machines.worn(next), false);
  const last = machines.copy(old);
  await machines.remove(old);
  const latest = await last;
  assert.deepEqual(new Set(there.machines.keys()), new Set([copy, latest, next]));
  await machines.remove(copy);
  await machines.remove(latest);
  // Points are removed behind the callers' backs.
  for (let tries = 0; there.points.size > 1 && tries < 50; tries++) await sleep(20);
  assert.deepEqual([there.machines.size, there.points.size], [1, 1]);
  await machines.close();
});

test("a copy that does not start is removed", async (t) => {
  const { sign, there } = await setup(t);
  const client = await sign();
  const machines = new VirtaxMachines(client, options);
  const source = await machines.stream();
  Object.defineProperty(client.machine, "until", { value: async () => Promise.reject(new Error("it does not start")) });
  await assert.rejects(machines.copy(source), /it does not start/);
  assert.equal(there.machines.size, 1);
  await machines.close();
});

test("a new stage removes what one of its name left behind", async (t) => {
  const { machines, open, there } = await setup(t);
  await machines.copy(await machines.stream());
  const next = await open();
  await next.stream();
  assert.equal(there.machines.size, 1);
  await next.close();
});

test("the tunnel carries bytes both ways and closes", async (t) => {
  const { machines } = await setup(t);
  const tunnel = await machines.connect(await machines.stream());
  tunnel.write("hello");
  const [echoed] = await once(tunnel, "data");
  assert.equal(String(echoed), "hello");
  tunnel.destroy();
  await once(tunnel, "close");
  await machines.close();
});

test("a tunnel whose other end closes is closed here too, so that the relay connects again", async () => {
  let closed = false;
  const tunnel = stream({ output: (async function* () { yield new Uint8Array([1]); })(), write: async () => {}, end: async () => {}, close: async () => void (closed = true) });
  tunnel.resume();
  await once(tunnel, "close", { signal: AbortSignal.timeout(500) });
  assert.ok(closed);
});
