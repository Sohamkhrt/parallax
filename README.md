# Parallax

A livestream where any viewer can grab the controller. One click gives them their own copy of the running computer, from that moment, while the stream goes on. Built for the virtax holiday hackathon; everything here was written during it.

**Not there yet:** the part that copies machines with virtax (`stage/src/virtax.ts`) has only met the fake cluster of virtax's SDK, never a real one. Without virtax the stage starts the program anew (`stage/src/local.ts`), which is enough to work on video, input and the page.

## Parts

| Part | What it does |
| --- | --- |
| `screen/` | Rust. Runs inside every machine: reads the X display, encodes H.264, and types what the player types. The first client of a copy tells it so, and it lets go of the connections and keys it was copied with. |
| `stage/src/` | TypeScript on Node. The relay (`feed.ts`), the copies and their time limits (`stage.ts`), and the web server. `machines.ts` is all it asks of the platform under it. |
| `stage/src/moments.ts` | Decides when to capture. A machine's memory can have 64 layers and each capture adds one that cannot be merged while a copy of it is there, so clicks share captures, and share more as layers run out. |
| `machine/` | The image of the machine: a display, Doom and the screen program. It has no network. |
| `stage/web/` | The page. It decodes with WebCodecs. |

One video is encoded per machine, whatever the number of viewers. A viewer that joins gets a fresh keyframe; a crowd that joins together shares one. A viewer whose network falls behind skips to the next keyframe and holds nobody up.

## Try it without virtax

Needs Rust, Node 22.18 or later, Xvfb, dsda-doom and freedoom.

```sh
(cd screen && cargo build --release)
cd stage && npm ci && npm start    # http://localhost:8080
```

## Run it on virtax

```sh
docker build -f machine/Dockerfile -t <registry>/parallax-doom . && docker push <registry>/parallax-doom
cd stage && npm ci && VIRTAX_API=... VIRTAX_API_KEY=... IMAGE=<registry>/parallax-doom npm start
```

`NAME`, `CPUS` and `MEMORY_MIB` set the machine. At the start and the end the stage removes every machine and point labelled `parallax=<NAME>`.

## Tests

`cargo test` in `screen/`, `npm test` and `npm run check` in `stage/`.

Settings of the stage: `PORT`, `MOST_COPIES`, `COPY_SECONDS`, `IDLE_SECONDS`, `HANDOVER_KEYSYM`, `PROGRAM`, `SIZE`, `SCREEN`. Settings of the screen program: `SCREEN_LISTEN`, `SCREEN_FPS`, `SCREEN_BITRATE`.
