import type { Duplex } from "node:stream";
import { KEYFRAME, Reader, packed, type Frame, type Screen } from "./wire.ts";

/** Whoever watches a machine: a browser's socket, or a test. */
export interface Viewer {
  hello(screen: Screen): void;
  frame(bytes: Buffer): void;
  /** Bytes given to it that the network has not taken yet. */
  readonly waiting: number;
  /** The machine is gone for good. */
  over(): void;
}

/** A viewer with more than this waiting gets no more frames until it has caught up and can start at a keyframe. */
const BEHIND = 512 * 1024;
/** Keyframes are large, and everyone watching gets them: a crowd that arrives together shares one. */
const KEYFRAME_EVERY = 250;
const AGAIN = [50, 100, 200, 500, 1000];

/** One machine's screen: one connection to it, one encoded video, any number of viewers. */
export class Feed {
  readonly #connect: () => Promise<Duplex>;
  readonly #viewers = new Map<Viewer, { started: boolean }>();
  #stream: Duplex | undefined;
  #screen: Screen | undefined;
  #askedAt = -Infinity;
  #asking: NodeJS.Timeout | undefined;
  #again: NodeJS.Timeout | undefined;
  #failures = 0;
  #closed = false;

  constructor(connect: () => Promise<Duplex>) {
    this.#connect = connect;
    void this.#open();
  }

  get viewers(): number {
    return this.#viewers.size;
  }

  watch(viewer: Viewer): () => void {
    if (this.#closed) {
      viewer.over();
      return () => {};
    }
    this.#viewers.set(viewer, { started: false });
    if (this.#screen) viewer.hello(this.#screen);
    this.#keyframe();
    return () => void this.#viewers.delete(viewer);
  }

  /** Connects anew, to wherever `connect` leads now. Whoever watches goes on watching. */
  move(): void {
    this.#stream?.destroy();
  }

  /** Sends a player's input on to the machine. */
  input(message: Buffer): void {
    this.#stream?.write(packed(message));
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    clearTimeout(this.#asking);
    clearTimeout(this.#again);
    this.#stream?.destroy();
    for (const viewer of this.#viewers.keys()) viewer.over();
    this.#viewers.clear();
  }

  async #open(): Promise<void> {
    let stream: Duplex;
    try {
      stream = await this.#connect();
    } catch {
      return this.#retry();
    }
    if (this.#closed) return void stream.destroy();
    const reader = new Reader();
    this.#stream = stream;
    stream.on("data", (chunk: Buffer) => {
      try {
        for (const said of reader.read(chunk)) {
          this.#failures = 0;
          if ("frame" in said) this.#frame(said.frame);
          else this.#hello(said.hello);
        }
      } catch (error) {
        stream.destroy(error as Error);
      }
    });
    stream.on("error", () => {});
    stream.once("close", () => {
      this.#stream = undefined;
      // The next connection's first frame starts anew, so nobody may be given one before it.
      for (const state of this.#viewers.values()) state.started = false;
      this.#retry();
    });
  }

  #retry(): void {
    if (this.#closed) return;
    this.#again = setTimeout(() => void this.#open(), AGAIN[Math.min(this.#failures++, AGAIN.length - 1)]);
  }

  #hello(screen: Screen): void {
    this.#screen = screen;
    for (const viewer of this.#viewers.keys()) viewer.hello(screen);
  }

  #frame(frame: Frame): void {
    for (const [viewer, state] of this.#viewers) {
      if (viewer.waiting > BEHIND) {
        state.started = false;
        continue;
      }
      if (!state.started && !frame.key) {
        this.#keyframe();
        continue;
      }
      state.started = true;
      viewer.frame(frame.bytes);
    }
  }

  #keyframe(): void {
    if (this.#asking) return;
    const wait = Math.max(0, this.#askedAt + KEYFRAME_EVERY - performance.now());
    this.#asking = setTimeout(() => {
      this.#asking = undefined;
      this.#askedAt = performance.now();
      this.#stream?.write(KEYFRAME);
    }, wait);
  }
}
