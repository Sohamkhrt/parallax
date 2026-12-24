# Parallax

A livestream where any viewer can grab the controller. One click gives them their own copy of the running computer, from that moment, while the stream goes on. Built for the virtax holiday hackathon; everything here was written during it.

**Not there yet:** jumping in does not copy a machine so far. Without virtax the stage starts the program anew (`stage/src/local.ts`), which is enough to work on video, input and the page.

## Parts

| Part | What it does |
| --- | --- |
| `screen/` | Rust. Runs inside every machine: reads the X display, encodes H.264, and types what the player types. Told with SIGUSR1 that its machine is a copy, it lets go of the connections and keys it was copied with. |
| `stage/src/` | TypeScript on Node. The relay (`feed.ts`), the copies and their time limits (`stage.ts`), and the web server. `machines.ts` is all it asks of the platform under it. |
| `stage/web/` | The page. It decodes with WebCodecs. |

One video is encoded per machine, whatever the number of viewers. A viewer that joins gets a fresh keyframe; a crowd that joins together shares one. A viewer whose network falls behind skips to the next keyframe and holds nobody up.

## Try it without virtax

Needs Rust, Node 22.18 or later, Xvfb, chocolate-doom and freedoom.

```sh
(cd screen && cargo build --release)
cd stage && npm ci && npm start    # http://localhost:8080
```

Tests: `cargo test` in `screen/`, `npm test` and `npm run check` in `stage/`.

Settings of the stage: `PORT`, `MOST_COPIES`, `COPY_SECONDS`, `IDLE_SECONDS`, `PROGRAM`, `SIZE`, `SCREEN`. Settings of the screen program: `SCREEN_LISTEN`, `SCREEN_FPS`, `SCREEN_BITRATE`.
