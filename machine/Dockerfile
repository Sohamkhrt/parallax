# The machine that everyone watches, and that is copied when someone jumps in. Build it from the repository's root:
#   docker build -f machine/Dockerfile -t parallax-doom .
FROM rust:1-trixie AS screen
WORKDIR /screen
COPY screen .
RUN cargo build --release --locked

FROM debian:trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends chocolate-doom freedoom libstdc++6 procps xvfb \
 && rm -rf /var/lib/apt/lists/*
COPY --from=screen /screen/target/release/parallax-screen /usr/local/bin/
COPY machine/start /usr/local/bin/start
ENV SIZE=640x480
CMD ["/usr/local/bin/start", "/usr/games/chocolate-doom", "-iwad", "/usr/share/games/doom/freedoom1.wad", "-window", "-geometry", "640x480", "-nograbmouse"]
