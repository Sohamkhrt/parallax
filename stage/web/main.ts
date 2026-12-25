import { Player } from "./player.ts";

const find = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const page = document.documentElement;
const [live, mine] = [find<HTMLCanvasElement>("live"), find<HTMLCanvasElement>("mine")];
const [jump, back] = [find<HTMLButtonElement>("jump"), find<HTMLButtonElement>("back")];
const [note, count, clock] = [find("note"), find("count"), find("clock")];

const WATCHING = "Everyone sees this one. Jump in and the next second is yours.";

if ("VideoDecoder" in window) {
  new Player("/live", live, {
    first: () => (jump.disabled = false),
    count: ({ watching, playing, most }) => {
      count.textContent = `${watching} watching, ${playing} of ${most} playing`;
    },
  });
} else {
  note.textContent = "This browser cannot show the stream. Open it in a current Chrome, Edge, Safari or Firefox.";
}

let copy: Player | undefined;
let ticking: number | undefined;

jump.onclick = async () => {
  jump.disabled = true;
  note.textContent = "Copying the machine\u2026";
  const from = performance.now();
  const answer = await fetch("/jump", { method: "POST" }).catch(() => undefined);
  if (!answer?.ok) {
    note.textContent = answer?.status === 503 ? "Every copy is taken. One frees up when a player leaves." : "That did not work. Try again.";
    jump.disabled = false;
    return;
  }
  const { key, left } = (await answer.json()) as { key: string; left: number };
  const until = performance.now() + left;
  copy = new Player(`/play/${key}`, mine, {
    first: () => {
      page.dataset.took = String(Math.round(performance.now() - from));
      page.dataset.at = "copy";
      note.textContent = "This one is yours. Nobody else can touch it.";
      back.focus();
      back.blur();
    },
    over: () => leave("Your time was up, so that copy is gone. The stream never stopped."),
  });
  copy.control();
  const tick = () => {
    const seconds = Math.max(0, Math.round((until - performance.now()) / 1000));
    clock.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} left`;
  };
  tick();
  ticking = window.setInterval(tick, 1000);
};

back.onclick = () => leave(WATCHING);

function leave(why: string): void {
  copy?.close();
  copy = undefined;
  clearInterval(ticking);
  delete page.dataset.at;
  note.textContent = why;
  jump.disabled = false;
}
