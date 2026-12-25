/** What the relay and the screen program inside a machine say to each other: `length: u32 | kind: u8 | body`. */

const HELLO = 1;
const VIDEO = 2;

/** Longest message a machine may send. A keyframe of a busy screen is far below it. */
const LONGEST = 8 * 1024 * 1024;

export type Screen = { width: number; height: number; fps: number };

/** A frame as a browser gets it: `key: u8 | micros: u64 | Annex B bytes`. */
export type Frame = { key: boolean; bytes: Buffer };

export type Said = { hello: Screen } | { frame: Frame };

/** Cuts a stream of bytes into messages, however the network cut it. */
export class Reader {
  #held: Buffer[] = [];
  #size = 0;

  *read(chunk: Buffer): Generator<Said> {
    this.#held.push(chunk);
    this.#size += chunk.length;
    while (this.#size >= 4) {
      const length = this.#peek(4).readUInt32BE(0);
      if (length < 1 || length > LONGEST) throw new Error(`a message of ${length} bytes from a machine`);
      if (this.#size < 4 + length) return;
      const whole = this.#peek(4 + length);
      this.#held = whole.length > 4 + length ? [whole.subarray(4 + length)] : [];
      this.#size -= 4 + length;
      const body = whole.subarray(5, 4 + length);
      if (whole[4] === HELLO) yield { hello: screen(JSON.parse(body.toString("utf8"))) };
      else if (whole[4] === VIDEO && body.length > 9) yield { frame: { key: body[0] === 1, bytes: body } };
      else throw new Error(`an unknown message of kind ${whole[4]} from a machine`);
    }
  }

  /** The held bytes in one piece, at least `size` of them; pieces are joined only when they have to be. */
  #peek(size: number): Buffer {
    if (this.#held[0]!.length < size) this.#held = [Buffer.concat(this.#held)];
    return this.#held[0]!;
  }
}

function screen(said: unknown): Screen {
  const { width, height, fps } = said as Record<string, unknown>;
  if (![width, height, fps].every((n) => Number.isInteger(n) && (n as number) > 0)) throw new Error("a machine did not say its screen's size");
  return { width, height, fps } as Screen;
}

/** The length of each thing a player may ask, its kind counted: key, pointer, button, and let go of everything. */
const ASKS = new Map([[16, 6], [17, 5], [18, 3], [20, 1]]);

/** Whether a browser's message is one that a player may send on to a machine. */
export function isInput(message: Buffer): boolean {
  return message.length > 0 && ASKS.get(message[0]!) === message.length;
}

/** A key by its X keysym, pressed or let go, as a player's browser would send it. */
export function key(keysym: number, down: boolean): Buffer {
  const message = Buffer.from([16, down ? 1 : 0, 0, 0, 0, 0]);
  message.writeUInt32BE(keysym, 2);
  return packed(message);
}

export function packed(message: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(message.length);
  return Buffer.concat([length, message]);
}

export const KEYFRAME = packed(Buffer.from([19]));
/** Lets go of every other client of the machine, and of the keys they hold. */
export const ALONE = packed(Buffer.from([21]));
