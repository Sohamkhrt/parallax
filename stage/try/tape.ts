/**
 * Writes down what a running stage sends to its viewers and when, while players jump in one after another and play. The
 * tape can be shown again later without slowing down the machines that it was taken from.
 *
 *   node try/tape.ts <file> [players]     with a stage on SITE, http://localhost:8080 when that is not set
 *
 * A tape is a row of `milliseconds: u32 | channel: u8 | text: u8 | length: u32 | message`. Channel 0 is the stream and
 * the others are the copies in turn. Channel 255 has what happened: a click, and the copy that came of it.
 */
import { createWriteStream } from "node:fs";
import { cpus } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";

const site = process.env.SITE ?? "http://localhost:8080";
const [file, count] = [process.argv[2]!, Number(process.argv[3] ?? 4)];
const tape = createWriteStream(file);
const from = performance.now();

function note(channel: number, message: Buffer, text: boolean): void {
  const head = Buffer.alloc(10);
  head.writeUInt32BE(Math.round(performance.now() - from), 0);
  head[4] = channel;
  head[5] = text ? 1 : 0;
  head.writeUInt32BE(message.length, 6);
  tape.write(head);
  tape.write(message);
}
/** When each frame of the stream came. */
const came: number[] = [];
const happened = (what: object) => note(255, Buffer.from(JSON.stringify(what)), true);

async function watch(path: string, channel: number): Promise<WebSocket> {
  const socket = new WebSocket(site.replace(/^http/, "ws") + path);
  await new Promise<void>((resolve, reject) => {
    socket.on("error", reject);
    socket.on("message", (message: Buffer, binary) => {
      note(channel, message, !binary);
      if (binary && channel === 0) came.push(performance.now());
      if (binary) resolve();
    });
  });
  return socket;
}

const [LEFT, UP, RIGHT, DOWN, CONTROL] = [0xff51, 0xff52, 0xff53, 0xff54, 0xffe3];
type Step = [seconds: number, ...keys: number[]];
/** What each player does over and over. */
const PLAYS: Step[][] = [
  [[1.2, CONTROL], [0.5, RIGHT, CONTROL], [1.4, UP, CONTROL], [0.35, LEFT, CONTROL], [1, UP]],
  [[0.9, LEFT], [2, UP, CONTROL], [0.4, RIGHT], [1.5, UP]],
  [[1.5, DOWN, CONTROL], [0.6, RIGHT, CONTROL], [1.6, UP, CONTROL]],
  [[2.4, RIGHT, CONTROL], [1.8, UP], [0.7, LEFT, CONTROL]],
];

async function play(socket: WebSocket, steps: Step[], until: number): Promise<void> {
  const key = (keysym: number, down: boolean) => {
    const message = Buffer.from([16, down ? 1 : 0, 0, 0, 0, 0]);
    message.writeUInt32BE(keysym, 2);
    socket.send(message);
  };
  await sleep(1200);
  // Doom's own words for "cannot be hurt" and "every weapon". The copy is theirs, and so is what they do to it.
  for (const letter of "iddqdidkfa") {
    key(letter.charCodeAt(0), true);
    await sleep(45);
    key(letter.charCodeAt(0), false);
    await sleep(45);
  }
  for (let n = 0; performance.now() < until; n++) {
    const [seconds, ...keys] = steps[n % steps.length]!;
    for (const each of keys) key(each, true);
    await sleep(seconds * 1000);
    for (const each of keys) key(each, false);
  }
}

/** What each player types into their copy of the terminal. The first one takes everything away from it. */
const TYPED = [
  "\x03clear\necho this copy is mine > /mine; cat /mine\nrm -rf /usr/bin /etc /home\nls /\n",
  "\x03clear\nwhile true; do echo -n '/\\'; sleep 0.01; done\n",
  "\x03clear\nfor i in 5 4 3 2 1; do echo $i; sleep 1; done; echo lift-off\nps aux | wc -l\n",
  "\x03clear\npython3 -c 'print(2 ** 4000)'\nuptime\n",
];
/** The keys that a letter takes on an American keyboard. */
const SHIFTED: Record<string, string> = { ">": ".", "*": "8", "(": "9", ")": "0", "$": "4", "|": "\\", '"': "'", "_": "-", ":": ";" };

async function type(socket: WebSocket, text: string): Promise<void> {
  const [ENTER, SHIFT] = [0xff0d, 0xffe1];
  const key = (keysym: number, down: boolean) => {
    const message = Buffer.from([16, down ? 1 : 0, 0, 0, 0, 0]);
    message.writeUInt32BE(keysym, 2);
    socket.send(message);
  };
  await sleep(1500);
  for (const letter of text) {
    const holds = letter === "\x03" ? CONTROL : letter in SHIFTED ? SHIFT : undefined;
    const keysym = letter === "\n" ? ENTER : letter === "\x03" ? 0x63 : (SHIFTED[letter] ?? letter).charCodeAt(0);
    if (holds) key(holds, true);
    key(keysym, true);
    await sleep(35);
    key(keysym, false);
    if (holds) key(holds, false);
    await sleep(letter === "\n" ? 900 : 35);
  }
}

const live = await watch("/live", 0);
await sleep(5000);
const until = performance.now() + 14_000 + count * 5000;
const playing: Promise<void>[] = [];
const sockets = [live];
for (let n = 1; n <= count; n++) {
  happened({ click: n });
  const click = performance.now();
  const { key, left } = (await (await fetch(`${site}/jump`, { method: "POST" })).json()) as { key: string; left: number };
  happened({ jumped: n, left });
  const socket = await watch(`/play/${key}`, n);
  sockets.push(socket);
  const picture = Math.round(performance.now() - click);
  playing.push(process.env.PROGRAM === "terminal" ? type(socket, TYPED[(n - 1) % TYPED.length]!) : play(socket, PLAYS[(n - 1) % PLAYS.length]!, until));
  // The first one is played alone for a while.
  await sleep(n === 1 ? 11_000 : 2500);
  // The terminal rests between two lines, so there this says nothing.
  // A capture holds the machine still, and everyone who watches the stream sees that.
  const gaps = came.slice(1).map((at, frame) => (at > click && came[frame]! < click + 1500 ? at - came[frame]! : 0));
  console.log(`jump ${n}: ${picture} ms to its picture, and the stream stood still for ${Math.round(Math.max(...gaps))} ms`);
}
await Promise.all(playing);
await sleep(Math.max(0, until - performance.now()));
for (const socket of sockets) socket.terminate();
await new Promise((resolve) => tape.end(resolve));
console.log(`on ${cpus().length} of ${cpus()[0]?.model}`);
console.log(`${Math.round((performance.now() - from) / 1000)} s on tape, ${Math.round(tape.bytesWritten / 1e6)} MB`);
