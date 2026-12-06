# TinyWebUI with remote embedding support and uv for custom MCP servers.
# The light image uses Alpine and omits uv.
#   docker build -t tinywebui .
#   docker build -f Dockerfile.lexical -t tinywebui:light .
# The page: Vite builds web/ into dist/. Its own stage, so the dev
# dependencies it needs never reach the image. Not --omit=optional: Vite's
# bundler ships its native binary as an optional dependency. The page is the
# same bytes on every CPU, so it builds once, natively, not under emulation.
FROM --platform=$BUILDPLATFORM node:22.23.3-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY shared ./shared
COPY web ./web
RUN npm run build:web

FROM node:22.23.3-slim AS build
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts \
 && find node_modules -type f \( -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' -o -name '*.map' \) -delete

COPY bin ./bin
COPY server ./server
COPY shared ./shared
COPY --from=web /app/dist ./dist


FROM node:22.23.3-slim

# ca-certificates: MCP servers need system TLS roots.
# npm, corepack, Yarn and Node's C headers come with the base image and
# nothing here uses them. Deleting them does not shrink the image (they stay
# in the base layer), but scanners stop flagging what they bundle.
RUN apt-get update \
 && apt-get upgrade -y \
 && apt-get install -y --no-install-recommends ca-certificates python3 python3-venv bubblewrap zip unzip chromium fonts-dejavu-core fonts-noto-core \
 && python3 -m venv --system-site-packages /opt/pylibs \
 && /opt/pylibs/bin/pip install --no-cache-dir --default-timeout=120 --retries 5 pymupdf==1.25.5 pillow==11.2.1 openpyxl==3.1.5 reportlab==4.4.1 pypdf==5.6.0 playwright==1.52.0 \
 && chmod -R a-w /opt/pylibs \
 && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
            /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg /usr/local/include \
 && mkdir -p /data /config \
 && chown node:node /data

WORKDIR /app
ENV NODE_ENV=production \
    TINYWEBUI_CONFIG=/data/tinywebui.config.json \
    TINYWEBUI_DB=/data/tinywebui.db

COPY --from=build /app /app
COPY server/tools/peyk_browser.py /opt/pylibs/peyk_browser.py
# uv runs explicitly configured MCP servers; its packages and Python are kept in /data.
COPY --from=ghcr.io/astral-sh/uv:0.12.0 /uv /uvx /usr/local/bin/
ENV UV_CACHE_DIR=/data/uv/cache \
    UV_PYTHON_INSTALL_DIR=/data/uv/python

USER node
VOLUME ["/data"]
EXPOSE 7777

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:7777/readyz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

# node:sqlite is stable in all but name on Node 22; its warning on every start is noise.
ENTRYPOINT ["node", "--disable-warning=ExperimentalWarning", "bin/tinywebui.ts"]
CMD ["start", "--host", "0.0.0.0", "--port", "7777"]
