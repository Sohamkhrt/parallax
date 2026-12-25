import { Duplex } from "node:stream";
import { id, type Client, type Duplex as Tunnel, type OciMachine, type OciPoint } from "virtax";
import type { MachineId, Machines } from "./machines.ts";
import { Moments } from "./moments.ts";
import { ALONE } from "./wire.ts";

/** virtax allows a machine 64 layers of memory. The rest is for those it has without us. */
const CAPTURES = 56;
const SCREEN_PORT = 7000;

export type Options = {
  /** The image of the machine that everyone watches; see `machine/`. */
  image: string;
  /** Signs in to the image's registry, when it asks for that. */
  credentials?: { username: string; password: string } | undefined;
  /** What is made carries this as the label `parallax`, and what carries it is removed at the start: one per stage. */
  name: string;
  cpus: number;
  /** In bytes. */
  memory: number;
};

/**
 * The machines on virtax. None of them has a network: the picture and the input go through virtax's own channel into
 * the machine, so a player can reach nothing from the copy they were given.
 */
export class VirtaxMachines implements Machines {
  readonly #client: Client;
  readonly #options: Options;
  /** The machines that are or were the stream, and the captures of each. */
  readonly #sources = new Map<MachineId, Moments<OciPoint>>();
  readonly #release = new Map<MachineId, () => void>();
  #swept = false;

  constructor(client: Client, options: Options) {
    this.#client = client;
    this.#options = options;
  }

  async stream(): Promise<MachineId> {
    if (!this.#swept) await this.#sweep();
    this.#swept = true;
    const { image, credentials, cpus, memory } = this.#options;
    const from = await this.#client.image.oci(image, { ...this.#described("disk"), ...(credentials && { credentials }) });
    const made = await this.#client.machine.create({ ...this.#described("stream"), from, cpus, memory });
    try {
      const source = (await this.#client.machine.until(made, "running")) as OciMachine;
      this.#sources.set(
        made.id,
        new Moments({
          capture: () => this.#client.machine.capture(source, this.#described("moment")),
          forget: (point) => this.#client.point.remove(point),
          most: CAPTURES,
        }),
      );
      // The first capture takes all of the memory and those after it only what changed, so no player should wait for it.
      await this.remove(await this.copy(made.id));
    } catch (error) {
      await this.remove(made.id).catch((left: unknown) => console.error(`machine ${made.id} was not removed:`, left));
      throw error;
    }
    return made.id;
  }

  async copy(source: MachineId): Promise<MachineId> {
    const moments = this.#sources.get(source);
    if (!moments) throw new Error(`machine ${source} is not the stream`);
    const { point, release } = await moments.take();
    try {
      const from = await this.#client.image.point(point);
      let made: OciMachine;
      try {
        made = await this.#client.machine.create({ ...this.#described("copy"), from });
      } catch (error) {
        await this.#client.disk.remove(from.disk).catch(() => {});
        throw error;
      }
      try {
        await this.#client.machine.until(made, "running", { signal: AbortSignal.timeout(10_000) });
      } catch (error) {
        await this.#gone(made.id).catch((left: unknown) => console.error(`machine ${made.id} was not removed:`, left));
        throw error;
      }
      this.#release.set(made.id, release);
      return made.id;
    } catch (error) {
      release();
      throw error;
    }
  }

  worn(source: MachineId): boolean {
    return this.#sources.get(source)?.worn ?? false;
  }

  async connect(machine: MachineId): Promise<Duplex> {
    const screen = stream(await this.#client.machine.tunnel(id.machine(machine), SCREEN_PORT));
    // A copy still has the connections and the pressed keys of the machine it was copied from. It is told so here
    // because a command would have to start in the copy first, which takes longer than all the rest of a jump.
    if (this.#release.has(machine)) screen.write(ALONE);
    return screen;
  }

  async remove(machine: MachineId): Promise<void> {
    await this.#sources.get(machine)?.retire();
    this.#sources.delete(machine);
    await this.#gone(machine);
    // Only now: while the machine is there, it holds its layers.
    this.#release.get(machine)?.();
    this.#release.delete(machine);
  }

  async close(): Promise<void> {
    await this.#sweep();
    await this.#client.close();
  }

  async #gone(machine: string): Promise<void> {
    const gone = id.machine(machine);
    await this.#client.machine.stop(gone, { force: true, wait: true });
    await this.#client.machine.remove(gone, { disks: "boot" });
  }

  /** Removes all that this stage has made, and all that one of its name left when it did not end well. */
  async #sweep(): Promise<void> {
    const labels = { parallax: this.#options.name };
    const machines = await this.#client.machine.list({ labels });
    await Promise.all(machines.map(({ id }) => this.#gone(id)));
    const points = await this.#client.point.list({ labels });
    await Promise.all(points.map((point) => this.#client.point.remove(point)));
  }

  #described(what: string) {
    return { name: `${this.#options.name} ${what}`, labels: { parallax: this.#options.name } };
  }
}

/** virtax's tunnel as a stream of Node's. */
export function stream(tunnel: Tunnel): Duplex {
  const output = tunnel.output[Symbol.asyncIterator]();
  return new Duplex({
    allowHalfOpen: false,
    read() {
      output.next().then(
        ({ done, value }) => this.push(done ? null : Buffer.from(value.buffer, value.byteOffset, value.byteLength)),
        (error: Error) => this.destroy(error),
      );
    },
    write: (chunk: Buffer, _encoding, done) => void tunnel.write(chunk).then(() => done(), done),
    final: (done) => void tunnel.end().then(() => done(), done),
    destroy: (error, done) => void tunnel.close().then(() => done(error), () => done(error)),
  });
}
