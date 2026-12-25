import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { connect } from "virtax";
import { WebSocketServer, type WebSocket } from "ws";
import type { Feed, Viewer } from "./feed.ts";
import { LocalMachines } from "./local.ts";
import type { Machines } from "./machines.ts";
import { Full, Stage } from "./stage.ts";
import { VirtaxMachines } from "./virtax.ts";
import { isInput } from "./wire.ts";

const root = new URL("..", import.meta.url);
const FILES: Record<string, [string, string]> = {
  "/": ["web/index.html", "text/html; charset=utf-8"],
  "/wall": ["web/wall.html", "text/html; charset=utf-8"],
  "/wall.js": ["dist/wall.js", "text/javascript; charset=utf-8"],
  "/style.css": ["web/style.css", "text/css; charset=utf-8"],
  "/main.js": ["dist/main.js", "text/javascript; charset=utf-8"],
};

const number = (name: string, otherwise: number) => {
  const value = Number(process.env[name] ?? otherwise);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} is not a number above zero`);
  return value;
};

/** What the page says of the keys to whoever has a copy. */
const hint = (process.env.HINT ?? "Arrows move, A and D sidestep, Ctrl fires, Space opens doors.").replace(/[&<]/g, (c) => (c === "&" ? "&amp;" : "&lt;"));

const lasts = number("COPY_SECONDS", 600) * 1000;

/** On virtax when `VIRTAX_API` names one, and otherwise on this computer, where nothing can be copied. */
async function platform(): Promise<Machines> {
  if (process.env.VIRTAX_API) {
    const image = process.env.IMAGE;
    if (!image) throw new Error("IMAGE does not say which image the stream's machine is made of");
    return new VirtaxMachines(await connect(), {
      image,
      credentials: process.env.IMAGE_USER ? { username: process.env.IMAGE_USER, password: process.env.IMAGE_PASSWORD ?? "" } : undefined,
      name: process.env.NAME ?? "parallax",
      cpus: number("CPUS", 1),
      memory: number("MEMORY_MIB", 256) * 1024 * 1024,
      lasts,
    });
  }
  return new LocalMachines({
    screen: process.env.SCREEN ?? new URL("../screen/target/release/parallax-screen", root).pathname,
    program: (process.env.PROGRAM ?? new URL("../machine/doom", root).pathname).split(" "),
    size: process.env.SIZE ?? "640x480",
  });
}

const stage = await Stage.open(await platform(), {
  most: number("MOST_COPIES", 30),
  lasts,
  idle: number("IDLE_SECONDS", 20) * 1000,
  // J, which machine/doom listens to.
  handover: process.env.HANDOVER_KEYSYM === "" ? undefined : number("HANDOVER_KEYSYM", 0x6a),
});

const server = createServer((request, response) => {
  answer(request, response).catch((error: unknown) => {
    console.error(error);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  });
});

async function answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const { pathname } = new URL(request.url ?? "/", "http://stage");
  if (request.method === "POST" && pathname === "/jump") {
    try {
      const from = performance.now();
      const { key, until } = await stage.jump();
      return json(response, 201, { key, left: until - Date.now(), took: Math.round(performance.now() - from) });
    } catch (error) {
      if (error instanceof Full) return json(response, 503, { error: "full" });
      throw error;
    }
  }
  const file = request.method === "GET" ? FILES[pathname] : undefined;
  if (!file) return void response.writeHead(404).end();
  response.writeHead(200, { "content-type": file[1], "cache-control": "no-cache" });
  const content = await readFile(new URL(file[0], root));
  response.end(pathname === "/" ? content.toString().replace("{{hint}}", () => hint) : content);
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

/** Video does not get smaller by compressing it again, and a player's messages are a few bytes. */
const sockets = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 64 });

server.on("upgrade", (request, socket, head) => {
  const { pathname } = new URL(request.url ?? "/", "http://stage");
  const [, way, which] = /^\/(play|watch)\/([0-9a-f]+)$/.exec(pathname) ?? [];
  const take = way === "play" ? stage.play(which!) : undefined;
  const feed = pathname === "/live" ? stage.live : way === "watch" ? stage.watch(which!) : take?.feed;
  if (!feed) return void socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
  sockets.handleUpgrade(request, socket, head, (browser) => {
    const stop = feed.watch(viewer(browser));
    browser.on("error", () => {});
    browser.on("close", () => {
      stop();
      if (take) {
        take.feed.input(LET_GO);
        stage.left(take.key);
      }
    });
    if (take) onInput(browser, take.feed);
  });
});

const LET_GO = Buffer.from([20]);

function onInput(browser: WebSocket, feed: Feed): void {
  browser.on("message", (message: Buffer, binary) => {
    if (binary && isInput(message)) feed.input(message);
  });
}

function viewer(browser: WebSocket): Viewer {
  return {
    hello: (screen) => browser.send(JSON.stringify(screen)),
    frame: (bytes) => browser.send(bytes),
    get waiting() {
      return browser.bufferedAmount;
    },
    over: () => browser.close(4000, "over"),
  };
}

/** Tells every page how many watch and play. */
const counting = setInterval(() => {
  const count = JSON.stringify({ watching: stage.live.viewers, playing: stage.playing, most: stage.most, copies: stage.names });
  for (const browser of sockets.clients) if (browser.readyState === browser.OPEN) browser.send(count);
}, 1000);

const listen = number("PORT", 8080);
server.listen(listen, () => console.log(`http://localhost:${listen}`));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    clearInterval(counting);
    server.close();
    for (const browser of sockets.clients) browser.terminate();
    void stage.close().then(() => process.exit(0));
  });
}
