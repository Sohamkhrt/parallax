/**
 * Plays the whole site on a real cluster in a real browser, takes pictures of it, and looks at what is left afterwards.
 * Needs a built stage, Chrome, and playwright-core, which is not among the stage's own dependencies.
 *
 *   VIRTAX_API=... VIRTAX_API_KEY=... IMAGE=... node try/play.ts [players]
 */
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { connect, id } from "virtax";

const terminal = process.env.PROGRAM === "terminal";
const players = Number(process.argv[2] ?? 4);
const out = process.env.OUT ?? "out";
const site = "http://localhost:8080";
await mkdir(out, { recursive: true });

const failures: string[] = [];
const say = (what: string, value: unknown) => console.log(`${what}: ${JSON.stringify(value)}`);
const check = (what: string, holds: boolean) => {
  say(what, holds ? "yes" : "NO");
  if (!holds) failures.push(what);
};

const name = "play";
const client = await connect();
const mine = { labels: { parallax: name } };
const stage = spawn(process.execPath, ["src/server.ts"], {
  env: { ...process.env, NAME: name, IDLE_SECONDS: "5" },
  stdio: ["ignore", "inherit", "inherit"],
});
const ended = new Promise((resolve) => stage.once("exit", resolve));
const deadline = setTimeout(() => {
  console.error("no end after the time it was given");
  stage.kill("SIGKILL");
  process.exit(2);
}, Number(process.env.DEADLINE_SECONDS ?? 300) * 1000);

const wanted = "playwright-core";
const { chromium } = await import(wanted);
const browser = await chromium.launch({ channel: "chrome", args: ["--no-sandbox"] });
try {
  while (!(await fetch(site).then(({ ok }) => ok, () => false))) {
    if (stage.exitCode !== null) throw new Error("the stage ended");
    await sleep(500);
  }
  const open = async (path: string) => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.on("pageerror", (error: Error) => failures.push(`page error: ${error.message}`));
    await page.goto(site + path);
    return page;
  };
  /** What a canvas shows, as one number, to see whether it changes. */
  const shown = (page: any, canvas: string) =>
    page.evaluate((canvas: string) => {
      const c = document.getElementById(canvas) as HTMLCanvasElement;
      return c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data.reduce((sum, byte) => (sum * 31 + byte) | 0, 0);
    }, canvas);

  /**
   * How long dsda-doom's bar in the lower left corner is, in pixels. It grows for as long as a
   * recording is played, and after that it stays as it is or is painted over, which counts as 0.
   */
  const bar = (page: any, canvas: string): Promise<number> =>
    page.evaluate((canvas: string) => {
      const c = document.getElementById(canvas) as HTMLCanvasElement;
      const row = c.getContext("2d")!.getImageData(0, c.height - 4, c.width, 1).data;
      const like = (at: number) => [0, 1, 2].every((of) => Math.abs(row[at * 4 + of]! - row[of]!) < 60);
      if (row[0]! + row[1]! + row[2]! < 450) return 0;
      let long = 0;
      while (long < c.width && like(long)) long++;
      return long;
    }, canvas);

  const took: number[] = [];
  const pages: any[] = [];
  const steer = ["ArrowUp", "ArrowLeft", "ArrowRight", "KeyA"];
  for (let n = 0; n < players; n++) {
    const page = await open("/");
    await page.waitForSelector("#jump:enabled", { timeout: 30_000 });
    if (n === 0) {
      await sleep(3000);
      await page.screenshot({ path: `${out}/1-stream.png` });
    }
    await page.click("#jump");
    await page.waitForSelector("[data-at=copy]", { timeout: 30_000 });
    took.push(Number(await page.evaluate(() => document.documentElement.dataset.took)));
    if (n === 0 && !terminal) {
      // Nobody presses anything, so from here on the marine stands still, unlike the stream's.
      for (const picture of ["2-jumped", "2-jumped-1s", "2-jumped-3s"]) {
        await page.screenshot({ path: `${out}/${picture}.png` });
        await sleep(picture === "2-jumped" ? 1000 : 2000);
      }
      const [copy, live] = [await bar(page, "mine"), await bar(page, "live")];
      await sleep(6000);
      const [copyNow, liveNow] = [await bar(page, "mine"), await bar(page, "live")];
      say("the recording's bar in the copy and in the stream, then 6 s later", [copy, live, copyNow, liveNow]);
      check("the recording has stopped in the copy and goes on in the stream", (copyNow === 0 || Math.abs(copyNow - copy) <= 1) && liveNow >= live + 3);
    }
    if (terminal) await page.keyboard.press("Control+C");
    else await page.keyboard.down(steer[n % steer.length]);
    pages.push(page);
  }
  say("click to picture in the browser, ms", took);
  await sleep(2000);
  const [before, live] = [await shown(pages[0], "mine"), await shown(pages[0], "live")];
  // Whoever types in the terminal rests for up to four seconds, and a copy of it waits for its player.
  await sleep(terminal ? 6000 : 1000);
  if (!terminal) check("the copy moves", before !== (await shown(pages[0], "mine")));
  check("the stream moves on", live !== (await shown(pages[0], "live")));
  await pages[0].screenshot({ path: `${out}/3-playing.png` });

  if (terminal) {
    const inside = async (machine: string, script: string) => {
      const ran = await client.machine.exec(id.machine(machine), ["/bin/sh", "-c", script]);
      return new TextDecoder().decode(ran.output).trim();
    };
    const [page] = pages;
    // Whatever was half typed goes first.
    await page.keyboard.press("Control+C");
    await page.keyboard.type("clear; touch /mine; ls -d /mine\n", { delay: 40 });
    await sleep(1500);
    // A command starts on the machine's disk, and the programs run on their own file system above it: see machine/start.
    const have = [];
    for (const { id: machine } of await client.machine.list(mine)) have.push(await inside(machine, "ls -d /proc/$(pgrep -x parallax-screen)/root/mine 2>/dev/null"));
    check(`what a player writes is in their copy alone (${have.filter(Boolean).length} of ${have.length})`, have.filter(Boolean).length === 1);
  }

  const machines = await client.machine.list(mine);
  check("one machine for the stream and one for each player", machines.length === players + 1);
  for (const { id: machine } of machines) {
    // The first line of each is a heading. Without a route, no address but its own can be reached.
    const ran = await client.machine.exec(id.machine(machine), ["sh", "-c", "tail -n +2 /proc/net/route; grep -v ' lo$' /proc/net/ipv6_route"]);
    const routes = new TextDecoder().decode(ran.output).trim();
    check(`machine ${machine} has no way out (${routes})`, routes === "");
  }

  if (terminal) {
    const [page] = pages;
    await page.keyboard.type("rm -rf /usr/bin /home /etc; ls /etc\n", { delay: 40 });
    await sleep(2500);
    await page.screenshot({ path: `${out}/5-wrecked.png` });
    const live = await shown(page, "live");
    await sleep(4000);
    check("the stream goes on when a copy is wrecked", live !== (await shown(page, "live")));
  }

  const wall = await open("/wall");
  await sleep(4000);
  check("the wall shows every copy", (await wall.locator("#wall > div").count()) === players + 1);
  await wall.screenshot({ path: `${out}/4-wall.png` });
  await wall.close();

  await pages[0].close();
  await sleep(8000);
  check("a player who leaves takes their copy with them", (await client.machine.list(mine)).length === players);
} catch (error) {
  console.error(error);
  failures.push(String(error));
}
await browser.close();
stage.kill("SIGTERM");
await ended;
const left = await Promise.all([client.machine.list(mine), client.point.list(mine), client.disk.list()]);
say("machines, points and disks left at the end", left.map((list) => list.length));
check("nothing that runs or was captured is left", left[0].length + left[1].length === 0);
await client.close();
clearTimeout(deadline);
say("failures", failures);
process.exitCode = failures.length ? 1 : 0;
