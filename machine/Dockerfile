# The machine that everyone watches, and that is copied when someone jumps in. Build it from the repository's root:
#   docker build -f machine/Dockerfile -t parallax-doom .
FROM rust:1-trixie AS screen
WORKDIR /screen
COPY screen .
RUN cargo build --release --locked

FROM debian:trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends dsda-doom freedoom libstdc++6 procps xvfb \
 && rm -rf /var/lib/apt/lists/*
COPY --from=screen /screen/target/release/parallax-screen /usr/local/bin/
COPY machine/start machine/doom /usr/local/bin/
ENV SIZE=640x480
CMD ["/usr/local/bin/start", "/usr/local/bin/doom"]
