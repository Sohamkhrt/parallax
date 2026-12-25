import { keysym } from "./keys.ts";

type Screen = { width: number; height: number; fps: number };
export type Count = { watching: number; playing: number; most: number; copies: string[] };

/** Shows one machine's screen on a canvas, and sends what the player does when the machine is theirs. */
export class Player {
  readonly canvas: HTMLCanvasElement;
  readonly #url: string;
  readonly #on: { count?(count: Count): void; first?(): void; over?(): void };
  #socket: WebSocket | undefined;
  #decoder: VideoDecoder | undefined;
  #codec = "";
  #shown = 0;
  #time = 0;
  #closed = false;
  #stop = new AbortController();

  constructor(path: string, canvas: HTMLCanvasElement, on: { count?(count: Count): void; first?(): void; over?(): void } = {}) {
    this.#url = Object.assign(new URL(path, location.href), { protocol: location.protocol === "https:" ? "wss:" : "ws:" }).href;
    this.canvas = canvas;
    this.#on = on;
    this.#open();
  }

  get shown(): number {
    return this.#shown;
  }

  close(): void {
    this.#closed = true;
    this.#stop.abort();
    this.#socket?.close();
    this.#drop();
  }

  #open(): void {
    const socket = new WebSocket(this.#url);
    socket.binaryType = "arraybuffer";
    this.#socket = socket;
    socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
      if (typeof data === "string") this.#told(JSON.parse(data) as Screen | Count);
      else this.#frame(new Uint8Array(data));
    };
    socket.onclose = ({ code, wasClean }) => {
      if (this.#closed) return;
      this.#drop();
      // A copy that is over is refused when asked for again; the stream itself only ever goes away for a moment.
      if (code === 4000 || (!wasClean && !this.#url.endsWith("/live"))) this.#on.over?.();
      else setTimeout(() => this.#closed || this.#open(), 500);
    };
  }

  #told(told: Screen | Count): void {
    if ("watching" in told) return this.#on.count?.(told);
    // Setting a size, also the same one, clears the picture. The stream says its size again when it moves to a new machine.
    if (this.canvas.width !== told.width) this.canvas.width = told.width;
    if (this.canvas.height !== told.height) this.canvas.height = told.height;
    document.documentElement.style.setProperty("--aspect", String(told.width / told.height));
  }

  #frame(message: Uint8Array<ArrayBuffer>): void {
    const key = message[0] === 1;
    const micros = Number(new DataView(message.buffer).getBigUint64(1));
    const data = message.subarray(9);
    if (key) {
      const codec = codecOf(data);
      // The time starts over when the stream moves to a new machine.
      if (codec && (micros < this.#time || codec !== this.#codec || this.#decoder?.state !== "configured")) this.#configure(codec);
    }
    this.#time = micros;
    if (this.#decoder?.state !== "configured") return;
    this.#decoder.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: micros, data }));
  }

  #configure(codec: string): void {
    this.#drop();
    const context = this.canvas.getContext("2d", { alpha: false })!;
    this.#decoder = new VideoDecoder({
      output: (frame) => {
        context.drawImage(frame, 0, 0);
        frame.close();
        if (this.#shown++ === 0) this.#on.first?.();
      },
      // A new connection starts at a keyframe, which is all that a broken decoder needs.
      error: () => this.#socket?.close(),
    });
    this.#decoder.configure({ codec, optimizeForLatency: true });
    this.#codec = codec;
  }

  #drop(): void {
    if (this.#decoder && this.#decoder.state !== "closed") this.#decoder.close();
    this.#decoder = undefined;
  }

  /** From now on keys, and the pointer over the picture, go to the machine. */
  control(): void {
    const { signal } = this.#stop;
    const { canvas } = this;
    const key = (down: boolean) => (event: KeyboardEvent) => {
      const sym = keysym(event.code);
      // The browser's own shortcuts stay the browser's, and buttons on the page stay reachable by keyboard.
      if (sym === undefined || event.metaKey || (event.target as Element).closest?.("button, a")) return;
      event.preventDefault();
      if (!event.repeat) this.#send(16, down ? 1 : 0, sym >>> 24, (sym >>> 16) & 255, (sym >>> 8) & 255, sym & 255);
    };
    addEventListener("keydown", key(true), { signal });
    addEventListener("keyup", key(false), { signal });
    const letGo = () => this.#send(20);
    addEventListener("blur", letGo, { signal });
    canvas.addEventListener("pointermove", (event) => {
      const box = canvas.getBoundingClientRect();
      const x = Math.round(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * (canvas.width - 1));
      const y = Math.round(Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)) * (canvas.height - 1));
      this.#send(17, x >> 8, x & 255, y >> 8, y & 255);
    }, { signal });
    const button = (down: boolean) => (event: PointerEvent) => {
      if (down) canvas.setPointerCapture(event.pointerId);
      this.#send(18, down ? 1 : 0, event.button + 1);
    };
    canvas.addEventListener("pointerdown", button(true), { signal });
    canvas.addEventListener("pointerup", button(false), { signal });
    canvas.addEventListener("contextmenu", (event) => event.preventDefault(), { signal });
  }

  #send(...bytes: number[]): void {
    if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(new Uint8Array(bytes));
  }
}

/** The codec's name, read from the parameters that every keyframe starts with. */
function codecOf(data: Uint8Array): string | undefined {
  for (let at = 0; at + 6 < data.length; at++) {
    if (data[at] === 0 && data[at + 1] === 0 && data[at + 2] === 1 && (data[at + 3]! & 31) === 7) {
      return "avc1." + [...data.subarray(at + 4, at + 7)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    }
  }
  return undefined;
}
