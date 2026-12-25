import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { connect as dial } from "node:net";
import type { Duplex } from "node:stream";
import type { MachineId, Machines } from "./machines.ts";

/**
 * Stands in for virtax on a computer without it: each "machine" is a display, a program and a screen program.
 *
 * Its `copy` is not a copy. It starts the program anew, because an ordinary process cannot be copied with its
 * display. It is here to work on the video, the input and the page, and it says nothing about jumping in.
 * The key that hands the program over comes before the program is up, so here a copy goes on playing by itself.
 */
export class LocalMachines implements Machines {
  readonly #screen: string;
  readonly #program: readonly string[];
  readonly #size: string;
  readonly #running = new Map<MachineId, ChildProcess[]>();
  #next = 0;

  constructor(options: { screen: string; program: readonly string[]; size: string }) {
    this.#screen = options.screen;
    this.#program = options.program;
    this.#size = options.size;
  }

  stream(): Promise<MachineId> {
    return this.#start();
  }

  copy(_source: MachineId): Promise<MachineId> {
    return this.#start();
  }

  worn(_source: MachineId): boolean {
    return false;
  }

  connect(machine: MachineId): Promise<Duplex> {
    return new Promise((resolve, reject) => {
      const socket = dial({ host: "127.0.0.1", port: port(Number(machine)), noDelay: true });
      socket.once("connect", () => resolve(socket)).once("error", reject);
    });
  }

  async remove(machine: MachineId): Promise<void> {
    for (const child of this.#running.get(machine)?.reverse() ?? []) child.kill();
    this.#running.delete(machine);
  }

  async close(): Promise<void> {
    await Promise.all([...this.#running.keys()].map((machine) => this.remove(machine)));
  }

  async #start(): Promise<MachineId> {
    const number = this.#next++;
    const machine = String(number);
    const display = `:${200 + number}`;
    const env = { ...process.env, DISPLAY: display, SCREEN_LISTEN: `127.0.0.1:${port(number)}`, SDL_AUDIODRIVER: "dummy" };
    const run = (command: string, args: readonly string[]) => {
      const child = spawn(command, args, { env, stdio: "ignore" });
      child.on("error", (error) => console.error(`${command}: ${error.message}`));
      return child;
    };
    const children = [run("Xvfb", [display, "-screen", "0", `${this.#size}x24`, "-nolisten", "tcp"])];
    this.#running.set(machine, children);
    const socket = `/tmp/.X11-unix/X${200 + number}`;
    for (let tries = 0; !existsSync(socket); tries++) {
      if (tries > 200) throw new Error(`the display ${display} did not start`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const [command, ...args] = this.#program;
    children.push(run(command!, args), run(this.#screen, []));
    return machine;
  }
}

const port = (number: number) => 17000 + number;
