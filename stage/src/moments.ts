/** A captured second of the stream, and who still depends on it. */
type Moment<Point> = {
  point: Promise<Point>;
  taken: number;
  /** Copies made of it that are still there, those being made counted. */
  copies: number;
  /** When the last of those copies has to be gone. */
  until: number;
};

export type Budget = {
  /** Captures that the stream's machine can carry while copies of them are there. */
  layers: number;
  /** How long a copy lives, in milliseconds. */
  lasts: number;
};

/**
 * Decides when to capture the stream.
 *
 * Each capture leaves a layer under the memory of the stream's machine, and virtax allows 64. It merges old layers,
 * but none that another machine still has, and a copy has every layer that was there when it was captured. So the
 * oldest copy holds back its own layer and all that came after it.
 *
 * Whoever clicks while a capture is under way shares it. Beyond that every click gets a capture of its own while half
 * of the layers are free. After that, what is left is spread over the time until the oldest copy has to be gone, and
 * a click in between starts from the last capture: a little back in time, but at once.
 */
export class Moments<Point> {
  readonly #capture: () => Promise<Point>;
  readonly #forget: (point: Point) => Promise<void>;
  readonly #budget: Budget;
  readonly #now: () => number;
  /** From the oldest that is still held to the latest; those in between are there because their layers are. */
  readonly #moments: Moment<Point>[] = [];
  #capturing = false;

  constructor(options: { capture: () => Promise<Point>; forget: (point: Point) => Promise<void>; budget: Budget; now?: () => number }) {
    this.#capture = options.capture;
    this.#forget = options.forget;
    this.#budget = options.budget;
    this.#now = options.now ?? (() => performance.now());
  }

  /** Layers that cannot be merged now. */
  get layers(): number {
    return this.#moments.length;
  }

  /** A point to make one copy from. Call `release` once that copy is gone, or was never made. */
  async take(): Promise<{ point: Point; release: () => void }> {
    const now = this.#now();
    let moment = this.#moments.at(-1);
    if (!moment || (!this.#capturing && now - moment.taken >= this.#gap(now))) moment = this.#new(now);
    moment.copies++;
    moment.until = now + this.#budget.lasts;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      moment.copies--;
      this.#settle();
    };
    try {
      return { point: await moment.point, release };
    } catch (error) {
      release();
      throw error;
    }
  }

  /** How far apart captures have to be, in milliseconds. */
  #gap(now: number): number {
    const left = this.#budget.layers - this.#moments.length;
    if (left > this.#budget.layers / 2) return 0;
    if (left <= 0) return Infinity;
    return Math.max(0, this.#moments[0]!.until - now) / left;
  }

  #new(now: number): Moment<Point> {
    const moment: Moment<Point> = { point: this.#capture(), taken: now, copies: 0, until: now };
    this.#capturing = true;
    moment.point.then(
      () => {
        this.#capturing = false;
        this.#settle();
      },
      () => {
        this.#capturing = false;
        const at = this.#moments.indexOf(moment);
        if (at >= 0) this.#moments.splice(at, 1);
        this.#settle();
      },
    );
    this.#moments.push(moment);
    return moment;
  }

  /** Lets go of the oldest moments that no copy needs. The latest stays, for a click that may not capture. */
  #settle(): void {
    while (this.#moments.length > 1 && this.#moments[0]!.copies === 0) {
      const { point } = this.#moments.shift()!;
      point.then(this.#forget).catch((error: unknown) => console.error("a point was not removed:", error));
    }
  }
}
