<div align="center">

# TinyWebUI

### Read aloud

Set the read aloud model in Settings → Model defaults (for example `cx/speak`) and grant the `read-aloud` feature to the relevant roles. It uses the default chat connection and key; an optional endpoint and write-only key override them. A different endpoint does not receive the chat connection's key. Answers are sent to the speech provider in chunks; code, citations and URLs are omitted. Answers over 12,000 characters are refused.

<a href="https://tinysuite.dev">
  <img src="assets/tinywebui-full-logo.png" alt="TinyWebUI" width="240" />
</a>

**A small, local-first chat workspace for any OpenAI-compatible model, with MCP tools.**

Part of [TinySuite](https://tinysuite.dev), with native per-user memory available.

[![Website](https://img.shields.io/badge/tinysuite.dev-home-000000?logo=googlechrome&logoColor=white)](https://tinysuite.dev)
[![npm version](https://img.shields.io/npm/v/tinywebui.svg)](https://www.npmjs.com/package/tinywebui)
[![npm downloads](https://img.shields.io/npm/dm/tinywebui.svg?label=downloads%2Fmonth)](https://www.npmjs.com/package/tinywebui)
[![Tests](https://github.com/TinySuiteHQ/TinyWebUI/actions/workflows/test.yml/badge.svg)](https://github.com/TinySuiteHQ/TinyWebUI/actions/workflows/test.yml)
[![License: AGPL-3.0-or-later](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue.svg)](LICENSE)
[![Node ≥ 22.13](https://img.shields.io/badge/node-%E2%89%A5%2022.13-339933.svg)](https://nodejs.org)
[![Release](https://img.shields.io/github/v/release/TinySuiteHQ/TinyWebUI?label=release)](https://github.com/TinySuiteHQ/TinyWebUI/releases)
[![Last Commit](https://img.shields.io/github/last-commit/TinySuiteHQ/TinyWebUI)](https://github.com/TinySuiteHQ/TinyWebUI/commits/main)
[![Discord](https://img.shields.io/badge/Discord-Join%20community-5865F2?logo=discord&logoColor=white)](https://discord.gg/mFFKF9bf5e)
![MCP Client](https://img.shields.io/badge/MCP-client-blue)

<a href="https://tinysuite.dev/products/tinywebui/">Watch the 100-second walkthrough</a> (setup, chat, web search and memory; web search requires a separately configured MCP server).

**[Read the documentation → tinysuite.dev/docs/tinywebui](https://tinysuite.dev/docs/tinywebui/)**

</div>

---

TinyWebUI is the chat interface of [TinySuite](https://tinysuite.dev), a set of small, local-first tools for AI agents. Bring an endpoint (OpenRouter, OpenAI, Groq, Ollama, vLLM, LM Studio, or anything else that speaks the OpenAI API), pick a model and a system prompt, and start working. Chats and tool output live in SQLite; library files live on disk or in configured Cloudflare R2 storage. There is no hosted backend, and `npx tinywebui` needs no build step: the page ships prebuilt.

Connect MCP servers explicitly to add tools; none is bundled, and web search in normal chat needs a server you run yourself (Deep Research has its own, see below). Native memory is available separately and is off by default.

## Highlights

- **Durable conversations.** Edit, retry, rewind, fork, search past chats by topic or date, and group them into projects with instructions of their own. Double-click or double-tap the active chat title to rename it inline. Deleting a chat from the sidebar opens a confirmation with an option to delete its library files, selected by default. Clear the checkbox to keep the files, or click outside the confirmation to cancel. A running turn belongs to the server, so you can reload and come back to it.
- **Steer a turn while it runs.** Press Enter to reach the model at the next safe point (between tool calls, or when the answer being written ends), or Alt+Enter to hold a follow-up. Settings → Appearance can make Enter wait for the answer to finish instead.
- **MCP over stdio, Streamable HTTP or SSE.** Calls that can change something wait for your approval.
- **Attachments and files.** Text and source files, PDFs, DOCX and images, in Space or a project library. Study packs can show figures, math, cards and interactive quizzes.
- **Page citations.** When a source has page numbers, answers can link to the cited page in a side pane or the full viewer on a narrow screen.
- **Search and memory.** Keyword search over documents and past chats, with optional remote embeddings for hybrid search; native, per-user memory can be enabled separately.
- **Long chats that stay affordable.** Cache-friendly prefixes, one-time compaction of large tool results, and per-round token statistics.
- **Deep Research.** Proposes a plan you can edit, searches the web and OpenAlex with up to two researchers, and writes a report whose citations open the exact source passage. An independent checker reviews it, and runs have time, search, page and token limits. It needs a TinyFish (default) or Tavily API key in the workspace settings; search queries go to that provider. Reports are not yet part of chat search or export, and an ordinary message sent after leaving follow-up mode does not see the report.
- **Automations.** Cron-scheduled prompts that run in a chat of your choice.
- **Private by default.** The first account becomes the administrator; later local accounts come from a single-use invitation, or, with `access.allowRequests: true` (off by default), ask from the sign-in page and wait for an admin to approve them. Sign-in has a "Remember me" box: it keeps the session for `sessionTtlDays` (30 by default) across browser restarts; without it the cookie ends with the browser. Teams can alternatively put SSO in front.
- **Managed from files.** Version-controlled config that hot-reloads, refuses typos and has a fingerprint you can check against a running instance.
- **English and Turkish.** The interface follows the device language; pick another under Settings → Appearance. New strings go through `t()` in `web/src/i18n`.
- **Themes.** Fall Fairy and Cyber Grid are included. See [theme authoring](web/public/themes/README.md) to write your own.

## Quick start

Requires **Node.js 22.13** or later. Some explicitly configured MCP servers may also require **[uv](https://docs.astral.sh/uv/)** or other executables. With sign-in on, memory is per user; MCP server isolation depends on its configuration ([docs/multi-user-mcp.md](docs/multi-user-mcp.md)).

```bash
npx tinywebui
```

Open <http://127.0.0.1:7777> and create the first account with a password of at least 10 characters. That account becomes the administrator and can invite others from Settings → People & roles, where requests for access from the sign-in page also wait for approval. Settings then opens on Models: add a connection (`connectors` in the config: any OpenAI-compatible URL, with an API key if it needs one), then the models people can pick from it. Every model, with its prompt, sampling and caching, belongs to a connection. The same in `tinywebui.config.json` (start from `example.tinywebui.config.json`):

```json
{
  "connectors": [
    {
      "id": "local",
      "baseUrl": "http://localhost:11434/v1",
      "models": [{ "id": "llama", "label": "Llama 3.2", "model": "llama3.2" }]
    }
  ]
}
```

A connector that needs a key takes `"apiKey": "${NAME}"`, filled in from the environment, or the key typed into Settings.

An administrator can enable Memory and configure an OpenAI-compatible embeddings endpoint, key, model and optional dimensions in Settings. Chat/document search and memory embeddings have separate switches, both off by default; without embeddings or if the provider fails, search uses keywords. Enabling search embeddings sends search queries and indexed chat/document text to that provider; enabling memory embeddings sends memory text and recall queries. Check your provider's privacy terms: a free tier may use submitted text. Provider failures and recovery are reported in the server log with sanitized diagnostic details; API responses remain generic. The embedding key is a secret or an environment reference. Changing endpoint, model or dimensions creates a separate vector space and requires re-indexing.

Memory is stored per user in the main database and included in backups. The profile memory limit defaults to 16,000 serialized characters and can be changed in Settings → Chat behaviour (1,000–100,000); visible profile memories are included in chat prompts, so a higher limit costs more tokens. People can review, edit and delete their memories in Settings → Memory; roles need the memory feature. Existing TinyContext data is left untouched and is not automatically imported. Unchanged former bundled TinyContext and TinySearch entries are retired without rewriting `mcp.json`; modified or custom servers continue to work.

Projects are folders with stable IDs. File access can include all accessible files or be limited to project files and the current chat?s attachments. Project files are identified to the model and listed first. Their memory mode is `shared` by default; an `isolated` project's chats can access only that project's memories, chats and files, and other chats cannot access them. When deleting a project, its chats leave the project; isolated memories are deleted and shared memories become general memories. Choose whether its files are deleted or moved to Space.

Files can be dropped anywhere on Space or a project's Files tab, and renamed from a row's menu (the extension stays as it is). The file library stores content in `tinywebui-files` beside the database, or in `TINYWEBUI_FILES_DIR`. Content is deduplicated by SHA-256. Configure `r2Endpoint`, `r2Bucket`, `r2AccessKeyId` and `r2SecretAccessKey` to store new files larger than `r2ThresholdMb` (default 10 MiB) in Cloudflare R2 instead of locally. Without R2 configuration they stay local. `storageQuotaMb` limits stored content (0 means unlimited); `fileMaxMb` limits each upload. The R2 keys are secrets or environment references. Model file tools can search and read accessible files, create new text files and restore earlier versions; reading has a 30-page per-turn budget.

Administrators can opt in to the Linux-only `run_command` tool with `"commandTool": true` in the config. It requires a working bubblewrap sandbox, the attachments feature, and a safe authentication configuration. `commandMemoryMb` sets the per-command memory limit (default 512 MiB). Accessible library files are copied to a chat-specific `in/`; generated files in `out/` are saved to the library. A UTF-8 text or source file with the same name in the same project replaces the accessible existing file and retains up to five earlier versions, which count toward storage. Other file types create a new file. The sandbox has network access, including the local network: enable it only where that access is acceptable. See [architecture](docs/architecture.md#sandboxed-commands) for limits and container requirements.

PDF text is extracted page by page in the browser and can resume. With a document model configured, up to 30 unread scanned pages are read automatically by default; larger jobs ask how to proceed. `pdfAutoReadPages` changes that limit. A blank `documentModel` disables automatic reading. Set `documentModelBaseUrl` and the secret `documentModelApiKey` for a separate endpoint; the main model key is reused only for the same origin. Failed or incomplete PDF downloads are retried and then reported.

For still images the browser applies orientation, removes EXIF metadata and resizes to at most 2048 pixels, using WebP or JPEG fallback while keeping PNG as PNG. Animated GIF and WebP are kept as sent. Formats the browser cannot decode go through the server normalizer. “Keep original images” is off by default.

To enable generated images, set an image model under Settings → Model defaults (for example `cx/gpt-image-2.6-sunburst`), or set `imageModel` in the config. Blank disables the tool. `imageSize`, `imageQuality`, `imageBackground`, `imageDetail` and `imageFormat` default to `auto`, `auto`, `auto`, `high` and `png`. Provider support for sizes and backgrounds varies. When `imageBaseUrl` and `imageApiKey` are blank, the default chat model's connection is used. A separate `imageBaseUrl` never receives the chat connection's key; configure `imageApiKey` separately if needed. The image key is stored as a secret or may be an environment reference, like a connector key. Roles also need the images feature to use the tool.

To enable voice transcription, set `transcriptionModel` in Settings (for example `cx/transcribe`); blank disables it. `transcriptionLanguage` is optional. `transcriptionBaseUrl` and `transcriptionApiKey` can specify a separate OpenAI-compatible endpoint and secret; a separate endpoint does not receive the chat provider's key. The role must have the transcription feature. Recordings and supported audio attachments are sent to the transcription provider; consider its privacy policy. Microphone access requires HTTPS or localhost, including on a VPS. Provider support for browser recording formats varies.

Live voice uses a compatible `/live` provider. Set `liveModel` (for example `cx/voice`) to enable it, with optional `liveBaseUrl`, secret `liveApiKey`, `liveVoice` (default `cove`) and `liveInstructions`. When the endpoint is blank the default model connection is used; its key is reused only on the same origin. Roles need the live voice feature. Microphone audio goes directly from the browser to the provider over WebRTC; what is said appears in the chat as it is spoken, and each finished sentence is saved there. When memory is available to the chat, visible profile memories are also sent to the voice provider. Voice can delegate requests to a normal chat turn with its usual tools and permissions; approvals and questions remain on screen. A call has no fixed length: the page tells the provider every 20 seconds that it is still open (`POST /api/live/{id}/keepalive`), so a closed or lost page ends the call within about 90 seconds, and no call runs longer than two hours (a provider without keepalive still ends it after five minutes). After three minutes without a spoken or typed turn, the model asks whether the person is still there; the call is ended unless the model confirms the person answered, or the person touches the page, within 40 seconds. Talk from the room alone does not keep a call open once asked, but a noisy room can postpone the question. Ending a call closes it in the page at once; if the provider cannot be told to hang up, the server retries and logs it, and the provider may count the call as open until its own limit.

Image editing can use images attached to the newest user message with images in the current chat, the newest image generated by the tool in that chat, or an HTTP(S) image URL written as a whole URL in a user message in that chat. Surrounding brackets or straight or curly quotes and trailing punctuation are excluded; balanced parentheses within a URL are preserved. A URL prefix or truncated query is not accepted. Ask for an edit, such as “add glasses to this cat”; the image model must support references. TinyWebUI sends the selected reference image or URL to the configured image endpoint (and its provider); local image bytes are not sent to the chat model. Up to four references totaling 20 MiB are accepted. Missing references and URLs not written by the user are rejected instead of silently generating a new image. TinyWebUI passes allowed URLs through without fetching them.

With accounts, a role decides what its people may use (features, models, what they may personalise) and, under Settings → People & roles, what their chats run with: its own prompt (which replaces the system prompt), default model, temperature, token and tool-turn limits, question timeout and tool approval. A value left blank keeps the global one. The prompt, temperature, token and tool-turn limits and tool approval can also be set for one model at a time, over the role's own. In the file these are `access.roles.<name>.settings` and `access.roles.<name>.modelSettings.<model id>`:

```json
{ "access": { "roles": { "student": { "features": ["chat"], "models": ["fast", "smart"],
  "settings": { "systemPrompt": "Explain step by step.", "model": "fast", "toolApproval": "all" },
  "modelSettings": { "smart": { "temperature": 0.2, "maxTokens": 2000 } } } } } }
```

`tinywebui.config.json` describes the deployment (endpoints, connectors, models, policy) and holds no secrets. A key is either a `${NAME}` reference, filled in from the environment, or kept in `tinywebui.secrets.json` beside it: what the Settings panel saves, and the generated session-signing secret. A key written straight into the config file moves there the next time the server starts. Accounts, password hashes and conversations live in `tinywebui.db`. TinyWebUI keeps the secrets file and the database readable by their owner only; keep them private and backed up.

`npx tinywebui` keeps the config, keys and database in one folder per user: `~/Library/Application Support/TinyWebUI` on macOS, `%LOCALAPPDATA%\TinyWebUI` on Windows and `~/.local/share/tinywebui` (or `$XDG_DATA_HOME/tinywebui`) on Linux. Run it in a folder that has its own `tinywebui.config.json`, or pass `--config`, to use that instead.

From a clone, run `npm install && npm start`.

With Docker, run the image from [Docker Hub](https://hub.docker.com/r/marcellm01/tinywebui) (amd64 and arm64), then create the administrator with an email address and password in the browser. The email is checked for valid format; TinyWebUI does not send mail or require a mail server for local accounts:

```bash
docker run -d --name tinywebui -p 127.0.0.1:7777:7777 -v tinywebui-data:/data marcellm01/tinywebui
```

This publishes port 7777 on the host's loopback interface only. Keep the data volume: it contains the accounts, conversations and local password hashes.

The in-app backup export does not include image bytes, including generated images; it records only image counts and metadata. Importing that backup will not restore the images. Preserve the database or data volume separately if you need the images.

Settings → Data lets an administrator download an encrypted full-installation ZIP and stage or cancel a restore. "Include files" (on by default) shows how many local files and how large the backup will be; switching it off leaves the local file contents out, and the backup still carries the R2 location markers. Restoring a backup without files keeps the files already on that installation, and a restored file this computer never had is listed but cannot be opened until it is uploaded again. Restart TinyWebUI to apply it; the previous installation is kept in a pre-restore folder beside the data. The ZIP format rejects files at the 4 GiB limit; browsers without a streaming file save picker limit downloads to 256 MiB. Each configuration, secrets or MCP settings file is limited to 16 MiB on restore. Environment variables and code-provided settings are not in the archive. A forgotten backup password cannot be recovered. R2 objects stay in R2, and their settings and references travel with the backup.

On a machine without the page, stop the server and use `tinywebui backup <file.zip>` or `tinywebui restore <file.zip>`. Enter the password at the hidden prompt (twice when creating a backup), or set `TINYWEBUI_BACKUP_PASSWORD` for scripts; do not put it in the command line. The restore replaces the target installation after checking the archive and configuration and keeps its previous data in a pre-restore folder, grouped by role with the original names (including the database WAL).

| Tag | Image |
| --- | --- |
| `latest` | Keyword or optional remote hybrid search. Includes uv and uvx for configured MCP servers. |
| `light` | Same search options, smaller. No uv: connect MCP servers over HTTP. |

Each image is signed with cosign and carries an SBOM and build provenance. To build it yourself from a clone, run `docker compose build && docker compose up -d`.

Since no mail is sent, there is no emailed reset. People change their own password under Settings → Account, and an admin can set a new one for anyone from Settings → People & roles. If the admin is the one locked out, run this on the server, where it prints a new password and signs that account out everywhere (`--stdin` reads the password instead):

```bash
node bin/tinywebui.ts users password owner@example.com                          # from a clone
docker exec tinywebui node bin/tinywebui.ts users password owner@example.com            # docker run
docker compose exec tinywebui node bin/tinywebui.ts users password owner@example.com
```

 `npm start` and `npx tinywebui` default to multiuser setup. To run a local workspace without login, explicitly set `"authMode": "local"` in `tinywebui.config.json`; this mode binds only to loopback and has full access to settings and data, without account management. The runtime images contain Node.js but no npm/npx (the default one includes uv and uvx for configured MCP servers); connect other MCP servers over HTTP or include their executables in a custom image.

The former password-only `single` mode now fails startup instead of opening without login. To move such an installation to local accounts, set `authMode` to `multiuser`, restart, and create the administrator in the browser. On that first setup, existing unowned chats, files, artifacts, folders and automations move to the new administrator. Remove any `TINYWEBUI_PASSWORD` environment variable; it no longer selects an auth mode.

## Documentation

[Android app setup and device requirements](android/README.md)

The full reference lives at **[tinysuite.dev/docs/tinywebui](https://tinysuite.dev/docs/tinywebui/)**:

| Topic | Covers |
| --- | --- |
| [Quick start](https://tinysuite.dev/docs/tinywebui/#quick-start) | npx, clone, Docker |
| [Configuration](https://tinysuite.dev/docs/tinywebui/#configuration) | Environment variables, every setting, the model catalog |
| [MCP tools](https://tinysuite.dev/docs/tinywebui/#mcp-tools) | Adding servers, tool approval, built-in tools |
| [Chats and attachments](https://tinysuite.dev/docs/tinywebui/#chats-and-attachments) | Documents, images, steering a turn |
| [Search](https://tinysuite.dev/docs/tinywebui/#search) | Hybrid retrieval and tuning |
| [Automations](https://tinysuite.dev/docs/tinywebui/#automations) | Scheduled prompts |
| [Long chats](https://tinysuite.dev/docs/tinywebui/#long-chats-caching-and-compaction) | Caching and compaction |
| [Usage statistics](https://tinysuite.dev/docs/tinywebui/#usage-statistics) | Token use and attribution |
| [Access](https://tinysuite.dev/docs/tinywebui/#access) | Local invited users, explicit local mode, or a team behind SSO |
| [Deployment as code](https://tinysuite.dev/docs/tinywebui/#deployment-as-code) | JavaScript config, locked settings, roles and features |
| [CLI](https://tinysuite.dev/docs/tinywebui/#cli) | Every command |
| [Security and limits](https://tinysuite.dev/docs/tinywebui/#security-and-limits) | Exposure, MCP trust, what isn't included |

In this repository: [docs/architecture.md](docs/architecture.md) explains the design, [docs/deploy.md](docs/deploy.md) covers container deployment, [docs/multi-user-mcp.md](docs/multi-user-mcp.md) covers shared MCP servers, [docs/mcp-management.md](docs/mcp-management.md) describes the management contract, [docs/config.schema.json](docs/config.schema.json) is the config schema (also `tinywebui schema`), and [docs/performance.md](docs/performance.md) records page measurements.

## Development

```bash
npm test        # type check (server and page), then the whole suite, about 15 seconds on a fast disk
npm run dev     # the API on :7777, restarting on changes in server/, bin/ and shared/
npm run dev:web # the page on :5173 with hot reload, proxying /api to :7777
```

The server is TypeScript that Node runs directly, with no build step, so working from a clone needs Node.js 22.18 or later. The page is Vue 3 and TypeScript in `web/`, built by Vite into `dist/`, which the server serves; `npm start` builds it first, and during development `npm run dev:web` serves it with hot reload instead. The npm package ships JavaScript compiled from the server and the built page (`npm run build`, which `npm pack` runs) and works from 22.13.

[AGENTS.md](AGENTS.md) maps the codebase and says where new code goes. `npm run eval` runs model-behaviour evals from `evals/tasks/` and makes real API calls, so it costs money.

## License

Copyright (C) 2026 MarcellM01

TinyWebUI is free software, released under the [GNU Affero General Public License v3.0 or later](LICENSE). It comes with no warranty. If you run a modified version for users over a network, you must offer them the corresponding source code for that version.
