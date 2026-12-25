# The machine that everyone watches, and that is copied when someone jumps in. Build it from the repository's root:
#   docker build -f machine/Dockerfile -t parallax-doom .
#   docker build -f machine/Dockerfile --build-arg PROGRAM=terminal --build-arg SIZE=804x620 -t parallax-terminal .
FROM rust:1-trixie AS screen
WORKDIR /screen
COPY screen .
RUN cargo build --release --locked

FROM debian:trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends dsda-doom fonts-dejavu-core freedoom libstdc++6 procps python3-minimal xterm xvfb \
 && rm -rf /var/lib/apt/lists/*
COPY --from=screen /screen/target/release/parallax-screen /usr/local/bin/
COPY machine/start machine/doom machine/terminal machine/typist /usr/local/bin/
ARG PROGRAM=doom SIZE=640x480
ENV PROGRAM=$PROGRAM SIZE=$SIZE
CMD ["/bin/sh", "-c", "exec start \"$PROGRAM\""]
