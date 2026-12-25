/** A captured second of a stream's machine. */
type Moment<Point> = {
  point: Promise<Point>;
  /** Copies made of it that are still there, those being made counted. */
  copies: number;
};

/**
 * Decides when to capture one of the stream's machines.
 *
 * Each capture leaves a layer under the machine's memory, and virtax allows 64. It merges old layers, but none that
 * another machine has, and a copy has every layer that was there when it was captured. So while anybody plays, next to
 * nothing is merged. The machine's disk gets a layer from each capture too, and those are never merged. So a machine is
 * captured only so many times, and the stage moves the stream to a new one before that: see `worn`.
 *
 * Whoever clicks while a capture is under way shares it. Every other click gets a capture of its own, until there are
 * none left. From then on clicks start from the last one: a little back in time, but at once.
 */
export class Moments<Point> {
  readonly #capture: () => Promise<Point>;
  readonly #forget: (point: Point) => Promise<void>;
  readonly #most: number;
  readonly #moments = new Set<Moment<Point>>();
  #latest: Moment<Point> | undefined;
  #under: Moment<Point> | undefined;
  #captures = 0;
  #retired = false;

  constructor(options: { capture: () => Promise<Point>; forget: (point: Point) => Promise<void>; most: number }) {
    this.#capture = options.capture;
    this.#forget = options.forget;
    this.#most = options.most;
  }

  /** Whether so many captures were made that it is time for another machine. A quarter is left for the time it takes. */
  get worn(): boolean {
    return this.#captures >= this.#most * 0.75;
  }

  /** A point to make one copy from. Call `release` once that copy is gone, or was never made. */
  async take(): Promise<{ point: Point; release: () => void }> {
    let moment = this.#under;
    if (!moment) moment = this.#captures < this.#most && !this.#retired ? this.#new() : this.#latest;
    if (!moment) throw new Error("the machine cannot be captured any more");
    const from = moment;
    from.copies++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      from.copies--;
      this.#settle();
    };
    try {
      return { point: await from.point, release };
    } catch (error) {
      release();
      throw error;
    }
  }

  /** No more captures. Ends once none is under way, so that the machine can go. */
  async retire(): Promise<void> {
    this.#retired = true;
    await this.#under?.point.catch(() => {});
    this.#latest = undefined;
    this.#settle();
  }

  #new(): Moment<Point> {
    // One that fails counts too: it may have left its layer.
    this.#captures++;
    const moment: Moment<Point> = { point: this.#capture(), copies: 0 };
    this.#under = moment;
    this.#moments.add(moment);
    moment.point.then(
      () => {
        this.#under = undefined;
        if (!this.#retired) this.#latest = moment;
        this.#settle();
      },
      () => {
        this.#under = undefined;
        this.#moments.delete(moment);
      },
    );
    return moment;
  }

  /** Lets go of the moments that no copy needs. The latest stays, for a click that may not capture. */
  #settle(): void {
    for (const moment of this.#moments) {
      if (moment.copies > 0 || moment === this.#latest || moment === this.#under) continue;
      this.#moments.delete(moment);
      moment.point.then(this.#forget).catch((error: unknown) => console.error("a point was not removed:", error));
    }
  }
}
