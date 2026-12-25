# Parallax

A livestream where any viewer can grab the controller. One click gives them their own copy of the running computer, from that moment, while the stream goes on. Built for the virtax holiday hackathon; everything here was written during it.

[Watch the 2-minute demo](docs/demo.mp4)

What a player gets is the machine itself, not a video or a saved game: the same processes, the same memory, at the second they clicked. Doom does not know that it was copied. Their copy cannot reach a network, and it is removed when they leave or after ten minutes.

## What it does on virtax

Measured by `stage/try/` on GitHub's hosted runners, with two processors and a machine of 512 MiB:

| | |
| --- | --- |
| Click to the copy's first picture, 1 copy running | 0.6 s (median of 20) |
| The same with 4 copies running | 0.7 s |
| The same with 10 copies running | 2.3 s, and the video drops frames: the two processors are full |
| Jumps in a row while one copy is held | 70, none refused |
| Captures with one copy held and nothing done about it | 60, and the next never becomes ready |
| 75 minutes with three players coming and going (machine of 256 MiB) | 559 jumps, none refused or without a picture; longest jump 2.6 s; the stream moved machines and never ended |

The last line is why the stream changes machines. While anybody plays, virtax can merge next to nothing of the stream's memory, and each capture also keeps 64 MiB of the storage pool for as long as the stream's machine or a copy of it is there, even when nothing was written to the disk. A first version, which only spread its captures out, stopped working after 412 jumps in an hour. Now the stream moves to a new machine after 42 captures (`moments.ts`).

A capture holds the stream's machine still, and everyone who watches sees that: 0.15 to 0.7 s for each jump over seven recorded runs, longer the busier the processors are. On the one kind of processor that had both sizes, a machine of 256 MiB stood still for less time than one of 512, so 256 is the default.

## Parts

| Part | What it does |
| --- | --- |
| `screen/` | Rust. Runs inside every machine: reads the X display, encodes H.264, and types what the player types. The first client of a copy tells it so, and it lets go of the connections and keys it was copied with. |
| `stage/src/` | TypeScript on Node. The relay (`feed.ts`), the copies and their time limits (`stage.ts`), and the web server. `machines.ts` is all it asks of the platform under it. |
| `stage/src/moments.ts` | Decides when to capture. Each capture leaves a layer under the machine's memory and one under its disk. virtax allows 64 in memory and merges none that a copy still has, so a machine is captured at most 56 times. Before that the stage moves the stream to a new machine, and whoever plays stays where they are. |
| `machine/` | The image of the machine: a display, a program and the screen program. It has no network. `terminal` is a shell that someone types in until a player presses a key. With `doom` the stream plays recorded games of Freedoom, which dsda-doom works out as a game, so a copy can go on with one from where it is. |
| `stage/web/` | The page, and at `/wall` the stream with every copy beside it. It decodes with WebCodecs. |
| `cluster/up` | Installs virtax on the computer it runs on, as a cluster of one. |
| `stage/try/` | What only a real cluster can answer: `jump.ts` times the machines, `play.ts` plays the whole site in a browser, `tape.ts` records what a stage sends, `soak.ts` keeps players coming for hours. `.github/workflows/virtax.yml` runs them on GitHub's runners. |

One video is encoded per machine, whatever the number of viewers. A viewer that joins gets a fresh keyframe; a crowd that joins together shares one. A viewer whose network falls behind skips to the next keyframe and holds nobody up.

## Try it without virtax

Needs Rust, Node 22.18 or later, Xvfb, dsda-doom and freedoom.

```sh
(cd screen && cargo build --release)
cd stage && npm ci && npm start    # http://localhost:8080
```

Without virtax nothing can be copied. A jump starts Doom anew, and it goes on playing by itself.

## Run it on virtax

```sh
docker build -f machine/Dockerfile -t <registry>/parallax-doom . && docker push <registry>/parallax-doom
cd stage && npm ci && VIRTAX_API=... VIRTAX_API_KEY=... IMAGE=<registry>/parallax-doom npm start
```

The other program is a Linux terminal. Build it with `--build-arg PROGRAM=terminal --build-arg SIZE=804x620`, and start the stage with `HANDOVER_KEYSYM=` and `HINT="Type. It is your computer now."`.

`NAME`, `CPUS` and `MEMORY_MIB` set the machine. virtax holds a machine's writes back while its host has less than 20 GiB of free disk. At the start and the end the stage removes every machine and point labelled `parallax=<NAME>`.

## Tests

`cargo test` in `screen/`, `npm test` and `npm run check` in `stage/`.

Settings of the stage: `PORT`, `MOST_COPIES`, `COPY_SECONDS`, `IDLE_SECONDS`, `HANDOVER_KEYSYM`, `HINT`, `PROGRAM`, `SIZE`, `SCREEN`. Settings of the screen program: `SCREEN_LISTEN`, `SCREEN_FPS`, `SCREEN_BITRATE`.

`HANDOVER_KEYSYM` is the X keysym of a key that the stage holds down in each new copy, for a program that plays by itself until someone takes over. It is J for Doom. Set it to nothing for a program that needs none.
