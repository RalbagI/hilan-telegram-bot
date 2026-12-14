FROM rust:1.93-bookworm AS rust
FROM node:24-bookworm-slim AS build
COPY --from=rust /usr/local/cargo /usr/local/cargo
COPY --from=rust /usr/local/rustup /usr/local/rustup
ENV PATH=/usr/local/cargo/bin:$PATH CARGO_HOME=/usr/local/cargo RUSTUP_HOME=/usr/local/rustup PLAYWRIGHT_BROWSERS_PATH=/opt/chromium
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates build-essential pkg-config libssl-dev python3 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY scripts ./scripts
COPY integrations ./integrations
RUN node scripts/install-hilan.mjs /opt/provider
FROM node:24-bookworm-slim
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/chromium HILAN_TOOLS=/opt/provider/hilan/tools HILAN_BOT_DATA=/state HILAN_BOT_KEY=/keys/state.key
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /opt/provider/hilan/tools/shaon /opt/provider/hilan/tools/shaon
COPY --from=build /opt/provider/hilan/tools/documents /opt/provider/hilan/tools/documents
COPY --from=build /opt/chromium /opt/chromium
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates util-linux && /opt/provider/hilan/tools/documents/node_modules/.bin/playwright install-deps chromium && rm -rf /var/lib/apt/lists/* && install -d -o node -g node -m 700 /state /keys && touch /state/.init /keys/.init && chown node:node /state/.init /keys/.init && chmod 755 /opt/provider/hilan/tools/shaon
COPY src ./src
USER node
ENTRYPOINT ["node","src/cli.mjs"]
CMD ["run"]
