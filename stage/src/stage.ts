import { randomBytes } from "node:crypto";
import { Feed } from "./feed.ts";
import type { MachineId, Machines } from "./machines.ts";

export class Full extends Error {}

/**
 * One player's copy. Its key is what lets a browser play it, and is told only to whoever jumped in. Its name is for
 * everyone, and lets them watch it.
 */
export type Take = { key: string; name: string; feed: Feed; until: number };

type Held = Take & { machine: MachineId; players: number; timer: NodeJS.Timeout; idle: NodeJS.Timeout | undefined };

export type Limits = {
  /** Copies at once, those still being made counted. */
  most: number;
  /** How long a copy lives, in milliseconds. */
  lasts: number;
  /** How long a copy stays when its player has left, in milliseconds. */
  idle: number;
};

/** The stream everyone watches, and the copies that players took of it. */
export class Stage {
  readonly #machines: Machines;
  readonly #limits: Limits;
  readonly #source: MachineId;
  readonly #takes = new Map<string, Held>();
  readonly live: Feed;
  #making = 0;

  static async open(machines: Machines, limits: Limits): Promise<Stage> {
    return new Stage(machines, limits, await machines.stream());
  }

  private constructor(machines: Machines, limits: Limits, source: MachineId) {
    this.#machines = machines;
    this.#limits = limits;
    this.#source = source;
    this.live = new Feed(() => machines.connect(source));
  }

  get playing(): number {
    return this.#takes.size;
  }

  get most(): number {
    return this.#limits.most;
  }

  async jump(): Promise<Take> {
    if (this.#takes.size + this.#making >= this.#limits.most) throw new Full("every copy is taken");
    this.#making++;
    try {
      const machine = await this.#machines.copy(this.#source);
      const key = randomBytes(16).toString("hex");
      const held: Held = {
        key,
        name: randomBytes(4).toString("hex"),
        machine,
        players: 0,
        feed: new Feed(() => this.#machines.connect(machine)),
        until: Date.now() + this.#limits.lasts,
        timer: setTimeout(() => void this.end(key), this.#limits.lasts),
        idle: undefined,
      };
      this.#takes.set(key, held);
      this.#abandoned(held);
      return held;
    } finally {
      this.#making--;
    }
  }

  /** The copy of this key, now that its player is here. Every call is matched by one of `left`. */
  play(key: string): Take | undefined {
    const held = this.#takes.get(key);
    if (!held) return undefined;
    held.players++;
    clearTimeout(held.idle);
    return held;
  }

  /** Says that a player left. A copy that nobody comes back to is removed, also when others still watch it. */
  left(key: string): void {
    const held = this.#takes.get(key);
    if (held && --held.players === 0) this.#abandoned(held);
  }

  /** The names of all copies, the oldest first. */
  get names(): string[] {
    return [...this.#takes.values()].map(({ name }) => name);
  }

  /** The picture of the copy of this name, for whoever only watches. */
  watch(name: string): Feed | undefined {
    for (const held of this.#takes.values()) if (held.name === name) return held.feed;
    return undefined;
  }

  #abandoned(held: Held): void {
    clearTimeout(held.idle);
    held.idle = setTimeout(() => void this.end(held.key), this.#limits.idle);
  }

  async end(key: string): Promise<void> {
    const held = this.#takes.get(key);
    if (!held) return;
    this.#takes.delete(key);
    clearTimeout(held.timer);
    clearTimeout(held.idle);
    held.feed.close();
    await this.#machines.remove(held.machine).catch((error: unknown) => console.error(`machine ${held.machine} was not removed:`, error));
  }

  async close(): Promise<void> {
    this.live.close();
    await Promise.all([...this.#takes.keys()].map((key) => this.end(key)));
    await this.#machines.close();
  }
}
