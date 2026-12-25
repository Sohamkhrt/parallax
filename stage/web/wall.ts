import { Player } from "./player.ts";

const wall = document.getElementById("wall")!;
const count = document.getElementById("count")!;
const copies = new Map<string, { player: Player; tile: HTMLElement }>();

function show(label?: string) {
  const tile = document.createElement("div");
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-label", label ?? "A copy that someone plays");
  tile.append(canvas);
  if (label) tile.append(Object.assign(document.createElement("p"), { textContent: label }));
  wall.append(tile);
  return { tile, canvas };
}

function add(name: string): void {
  const { tile, canvas } = show();
  copies.set(name, { tile, player: new Player(`/watch/${name}`, canvas, { over: () => remove(name) }) });
}

function remove(name: string): void {
  copies.get(name)?.player.close();
  copies.get(name)?.tile.remove();
  copies.delete(name);
}

const stream = show("The stream");
new Player("/live", stream.canvas, {
  count: ({ copies: now, playing, most }) => {
    for (const name of copies.keys()) if (!now.includes(name)) remove(name);
    for (const name of now) if (!copies.has(name)) add(name);
    // The stream takes four places. As many columns as make the wall about as wide as a screen is.
    wall.style.setProperty("--columns", String(Math.max(3, Math.ceil(Math.sqrt((now.length + 4) * 1.4)))));
    count.textContent = `${playing} of ${most} playing`;
  },
});
