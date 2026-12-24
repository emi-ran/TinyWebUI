# Architecture

How TinyWebUI fits together, what it is built to survive, and how its pages
are laid out. [AGENTS.md](../AGENTS.md) is the file-by-file map and the
checklist for where new code goes; this page explains the shape behind it.

## The pieces

```
browser ── page (Vue, web/) ──HTTP/SSE──▶ server (Node, server/) ──▶ SQLite (one file)
                                              │
                                              ├──▶ the model API (any OpenAI-compatible endpoint)
                                              └──▶ MCP servers (tools)
                      shared/ ◀── imported by both sides
```

- **The server** is TypeScript that Node runs as is. `server.ts` wires
  everything; nothing else does.
- **The page** is Vue 3 built into `dist/`. The server serves it under a strict
  content security policy: only its own scripts, no inline code.
- **`shared/`** holds what both sides must agree on: the stream events, the
  feature names, file-library values, the setting values, the wording the server writes and the
  page recognises (attachment notes), and the shapes of the API replies both
  read (`shared/api.ts`).

### A turn, end to end

1. The page posts the message to `/api/chat`. The route stores it, then hands
   the chat to `chat/runs.ts`, which keeps the turn running whether or not
   anyone is watching.
2. `chat/llm.ts` builds what the model sees: the stored history, trimmed by
   compaction, plus the system prompt, the folder's instructions and the
   person's own. The model-facing core in `harness/` runs the loop: it calls
   the provider, streams the reply, and runs tool calls through MCP.
3. Every event is stored as it happens and also broadcast. A viewer that
   arrives late (a reload, a second tab) replays the turn from the start and
   then follows it live. The page turns events into the transcript with one
   pure reducer (`web/src/model/turn_model.ts`). Stored history replays
   through the same reducer, so a reloaded chat looks exactly like the live one.

### Who may do what

The route table is also the permission table. Each route declares the feature
it needs, and a route without that decision does not compile. Every read of
someone's data names whose data it is (a scope). A read that forgets to throws,
so it cannot fall back to seeing everyone's.

### Where data lives

All SQL is in `server/store/`, one file per area: chats, projects, files, messages, documents,
usage, automations, users. An area that needs another's data calls that area,
never its tables. Configuration lives in files rather than the database:
`tinywebui.config.json` for the deployment's shape, and the owner-only
`tinywebui.secrets.json` for keys. Web Push subscriptions live in SQLite, scoped to their owner; generated VAPID keys live in the secrets file. Neither is part of a person's JSON export. The encrypted full-installation backup includes both the database subscriptions and the secrets file, so restored devices retain their subscriptions. Push endpoints must resolve exclusively to public HTTPS addresses, checked again on connection; each user may register up to 20 devices.

The store can make a consistent SQLite snapshot while the database is open.
The full-installation backup and restore routes are available to administrators;
a staged restore is applied before the database opens on restart. Its archive module writes a ZIP with an authenticated encrypted
payload; the current format rejects archives at the 4 GiB ZIP limit. Staging
checks the database and its referenced local blobs before clearing sessions in
the staged copy. A restore application primitive keeps the prior files in a
pre-restore directory and can roll back an interrupted swap. A verified restore can be queued or cancelled;
the queue retains this installation's data paths rather than the backup's.
A backup can leave out the local file contents (`includeFiles: false`, the page's
"Include files" switch, or `backup --no-files`); its manifest then says `includesFiles: false`
(absent means true) and the R2 location markers stay. The Data panel reads the
size of a backup with `GET /api/full-backup`, from stat calls only. Restoring such a backup
never removes a file on the target: the swapped-in library folder holds hard links
to the files already there (copies where links are impossible), and it lists those hashes
in `.kept-blobs.json`, which the library sweep never deletes from, so a row the
restored database no longer references cannot take a target file with it. A file the
restored database names but this computer never had opens with a clear error, and an
upload of the same content puts it back.
Any prior SQLite WAL, shared-memory or rollback journal is kept beside the old
database in that directory instead of being applied to the restored database.
The staged configuration is checked against startup rules before queueing,
and a failed swap that rolled back leaves the prior installation available.
Older supported database schemas can be staged and migrate when opened;
newer schemas and incomplete current blob inventories are refused.
Its creator
collects configuration files, local library blobs and R2 location markers,
and the managed MCP data directory, excluding re-downloadable model bundles.
SQLite databases in that directory are snapshotted with their WAL contents;
their original WAL, shared-memory and rollback-journal files are excluded.
Servers take a cooperative per-database lock so a second TinyWebUI process
cannot apply a restore while the first still owns that database. An interrupted
empty restore reservation is cleaned on startup; unknown files are preserved.
The lock is a separate SQLite connection, released by the OS on process exit.
Restore refuses symbolic links in the data it would replace or copy.
MCP data paths must be portable file names, with no traversal, control
characters or platform-reserved names; a backup fails if they are not.
The Data panel wraps long backup file names in the restore form and dialog.

Moving a library file into a scope that already has the same content merges it
into the existing file. Pages, summaries and attachment references are carried
over in the same transaction, and the destination file keeps its identity.
Renaming a library file updates its linked document names in the same transaction,
preserving each extension; for a chat's image it also renames the message images
that hold the same bytes. Old message attachment notes keep their original text;
content-addressed blobs, passages and embeddings do not move or change. A document
with no library file is renamed alone. Only a person renames: no model tool does.

The Space page lists library files and chat attachments (documents and images) as
one list, with one row for a file that is both. A document pairs with its library
file by the stored file id. A message image stores no such id, so it pairs by chat
and name, which is why a rename has to reach the message.

A project is a folder with a stable ID, a memory mode and a file access setting. File access defaults to all otherwise accessible files; project-only access limits model file tools to project files and the current chat?s attachments. Project files are named in the model prompt and appear first in file results. Shared is the default;
isolated projects restrict model access to their own chats, memories and files,
and hide those from other chats. Deleting a project releases its chats; isolated
memories are deleted, shared memories become general, and the person chooses
whether to delete its files or move them to Space. Chat search accepts inclusive
date bounds as well as a topic, including date-only questions.

Library blobs are SHA-256 deduplicated and stored under `TINYWEBUI_FILES_DIR`
or beside the database. With R2 configured, new blobs above the threshold live
in R2, not locally; a quota limits stored blobs. The file tools search and read
within the chat's scope, create text files and restore earlier file versions;
a turn has a 30-page read budget.

### Sandboxed commands

The file-only administrator setting `commandTool` defaults to false. When it
is true, the person has attachments access, and a startup bubblewrap probe
succeeds, the model can call `run_command`. Windows and systems without a
working sandbox do not offer it. Each chat uses `work/<chatId>` beneath the
library directory, with copies of visible library blobs in `in/` and model
deliverables in `out/`. A same-name accessible UTF-8 text or source file in the
same project is updated in place; other types create new files. Each model edit
keeps up to five previous versions, which count toward storage. Restoring a
version creates another version, so the restore can be undone. If the new bytes
belong to a different file in the same scope, the target is not changed.
`GET /api/files/:id/versions` lists the current and earlier versions;
`GET /api/files/:id/versions/:n/content?raw=1` reads one, and
`POST /api/files/:id/versions/:n/restore` restores one. All require attachment
access and the file's owner scope. The server deletes a chat's workspace on
chat deletion and removes workspaces older than seven days at startup.

Bubblewrap shares the network but isolates PID, IPC and UTS namespaces; only
the chat workspace is writable alongside a temporary `/tmp`. System runtime
directories are read-only and the app, data and other workspaces are not
mounted. The shared network can reach Peyk's own port and internal services.
The tool is disabled in `local` authentication mode and when `trusted-header`
trusts loopback or any current host/container interface address. In `multiuser`
mode protected API routes reject requests without a valid session, while login
endpoints remain reachable. This does not protect other services or stop code
using credentials it obtains. Prompt restrictions
are instructions, not a security boundary; bubblewrap isolates the filesystem,
not the network. Apply external network controls if internal access or
exfiltration is unacceptable.

The file-only admin setting `commandMemoryMb` defaults to 2048 MiB (64–8192).
Memory is the sampled sum of process-tree PSS, falling back to RSS for processes
whose PSS cannot be read. Chromium may need a higher limit; this has not been
measured. Two commands can run globally, at most one per user across chats; a
blocked user does not hold the other slot. With default settings the two
per-command limits total 1024 MiB, not a system-wide hard memory quota; raising
the setting raises that total. Commands time out after 120 seconds. Other
limits are 32 KiB per output stream, 100 MiB of inputs, 100 output files and
200 MiB per workspace checked after execution. Sampling can miss brief memory
spikes and the post-run disk check is not a filesystem quota. Library file-size
and storage quotas also apply.

The Docker image provides Python, bubblewrap, system Chromium, fonts and pinned
document libraries and Playwright. `from peyk_browser import browser` followed
by `with browser() as context:` opens a temporary Chromium context. The helper
closes it and deletes its profile; the server removes its profile and cache
directories after each command. Chromium runs without its own sandbox inside
the bubblewrap boundary. Image size increase has not been measured.
Whether an unprivileged `node` user can create the needed namespaces depends
on the host kernel, Docker seccomp and AppArmor policy. This has not been
verified in Dokploy; a host user-namespace setting or a narrowly tailored
seccomp/AppArmor policy may be required. Do not enable privileged mode or
disable seccomp wholesale as a default: doing so weakens container isolation.
Test the sandbox under the actual deployment policy before enabling the tool.

Docker's default seccomp profile blocks the namespace calls bubblewrap needs
(`bwrap: No permissions to create new namespace`). `docker-compose.sandbox.yml`
runs the image with `docker/seccomp-bwrap.json` (Docker's default profile plus
`clone`, `unshare`, `setns`, `mount`, `umount`, `umount2` and `pivot_root`) and
`apparmor=unconfined` and `systempaths=unconfined` (Docker masks parts of /proc, which
blocks bubblewrap's own /proc mount). On Ubuntu 24.04 the host also needs
`sysctl kernel.apparmor_restrict_unprivileged_userns=0`, which lowers a host-wide
protection; a dedicated AppArmor profile for the container would avoid that but is
not written. Verified on a 24.04 VDS (kernel 6.8): with all four settings bubblewrap
ran as `node` with its own PID namespace; with any one missing it failed. Check with
`docker compose -f docker-compose.sandbox.yml exec tinywebui bwrap --ro-bind / /
--unshare-pid --die-with-parent echo sandbox-ok`. In Dokploy use the Docker
Compose application type and set the compose path to this file. Whether Compose
inlines the profile file, and whether Dokploy accepts it, has not been verified
(the tests used `docker run`); if it does not, put the profile on the host and
reference it by absolute path.

The browser extracts PDF text page by page with lazy-loaded pdf.js and resumes
missing pages. Scanned pages can be sent to the document model; the default
automatic limit is 30 unread pages, with a choice for larger jobs. A blank
document model disables automatic reading. Its separate endpoint inherits the
main key only for the same origin. Failed or incomplete downloads are retried
before reporting failure. Still images are oriented and re-encoded in the
browser without EXIF, at most 2048 pixels; animated GIF and WebP are preserved.
The server normalizer handles formats the browser cannot decode.

Study blocks render SVG as images, math via KaTeX, code with copy controls,
visual cards and interactive quizzes. The database schema is version 22.

A person's data leaves and comes back as a version 2 backup file (`server/transfer/`):
their chats with tool output and usage, projects, memories, automations and preferences.
Uploaded files and image bytes, search indexes and vectors, server settings, keys
and other users are not included. Import never overwrites anything. A chat
already there is skipped, so importing the same file twice changes nothing.

## What it survives

| When this happens | It does this |
| --- | --- |
| The server restarts mid-turn | The transcript so far is already stored. The history is repaired before the next request (a tool call left without its result). Queued messages persist; open questions expire; automation runs are recovered. |
| A stored value is damaged (a bad import, a disk error, a hand edit) | JSON columns are read with `parseColumn()`. A value that does not parse, or has the wrong shape, is left off; the chat still opens, still counts in Usage, and still takes a new turn. |
| The model provider goes quiet | A request silent for 5 minutes (`$TINYWEBUI_STREAM_STALL_MS`) is given up. Before the reply starts, it is retried; during the reply, the turn ends with an error, so the chat (or an automation nobody is watching) is never stuck. |
| A promise somewhere rejects without being awaited | It is logged as a bug and the server keeps running, instead of ending every turn and stream with it. |
| The server crashes or the disk fills while saving settings | Config, secrets and MCP files are written to a temporary file, then renamed over the old one. Each is replaced whole or not at all. |
| Two people (or a person and the config file) change settings at once | A Save sends only the keys that page changed. If someone else changed the same key in the meantime, the page names it and asks for a second Save before overwriting it. |
| The browser loses the stream | The page reopens the chat from the store and follows the turn again. A reader who had scrolled up stays where they were. |
| An answer is stopped while it is being written | The part already written is stored as the answer, so a reload keeps it and the next turn's model sees it. A half-sent tool call is not kept. Queued messages go back into the composer. |
| A message is refused or the network drops while sending | The text and its files go back into the composer. Unsent text is kept per chat in the browser (`web/src/core/drafts.ts`), except for temporary chats, and cleared on log out. |
| Another chat is opened while a message's files are still uploading | The message still goes to its own chat. If it cannot, it returns to that chat's box with its files, and the chat now on screen says so. |
| Saving an edited question or answer fails, or the chat is redrawn meanwhile | The edit is the chat store's, not the message's, so it stays open with its text until it is saved or cancelled. |
| A Deep Research question or plan change is refused | The text goes back into the composer. |
| A temporary chat is left open when its tab closes or the server restarts | A temporary chat (`chats.temporary`) is stored like any other so a run can survive a dropped stream, but it is left out of the list, search, `allFor` (backups, `search_chats`) and the chat index, and it cannot save memory. The page deletes it, files included, when its owner leaves it or the tab closes; the server deletes any still stored at startup (`purgeTemporary`). |

## Page design

The Peyk theme keeps the satellite in the transcript margin and fades it out
when there is no room. There, while a reply is written, the button that opens
its game sits in the transcript's bottom right corner, clear of the composer.
While the message field has focus, the page follows
the visible keyboard boundary on browsers that only resize the visual viewport.
Layout-resizing browsers use the normal dynamic viewport height.

On phones the composer waits until the initial chat route is resolved. Only a
fresh chat requests focus and the on-screen keyboard. Browsers may require
a tap. The Android wrapper checks the focused field's data-start-keyboard
marker before requesting the IME. Send keeps the field focused during a tap,
shows pending attachment preparation and ignores a second tap on Stop for
350 ms after a send tap. Textareas use native field sizing where available.

On touch devices the composer and question editor use a rich editable surface.
Image files from paste or beforeinput and local images inserted by the keyboard
join the same attachment queue. The app never reads the clipboard in the
background. Android keyboard insertion requires browser IME media support;
the browser's Paste command may deliver only text. Images withheld by the
browser or keyboard cannot be staged by the page.

The page is a working tool, so it is laid out for finding a setting and
reading a number, not for looking busy.

### Settings: one setting per row

Each settings page is a column of rows. A row is one setting: its name and
one line on what it does (its unit, its range, what 0 means) on the left, and
its control on the right. Rows are grouped into plain sections with a heading,
split by a rule, not boxed into cards. Reading down the left edge lists every
setting on the page, the way system settings do.

Why this shape:

- **A name is next to its control.** In the older layout (two fields to a
  row, help text under each, every group in its own card), the eye had to
  zigzag across the page and the cards took more space than the settings.
- **Every setting looks alike.** A new setting is the same `<label>`, control
  and `<small>`, so there is nothing to design per page. The CSS does the
  layout, and on a phone the rows stack.
- **Groups follow what people come to change.** The most-changed group comes
  first, and rarely changed settings go last. A group of one setting is
  merged into its neighbour.
- **Save appears only when there is something to save.** The pages that share
  the settings draft (Models, Model defaults, Chat behaviour) show a bar at
  the foot with Discard and Save changes, only once something is edited. A
  Save that is always visible says nothing about whether anything changed. A
  page that saves on its own (Account, Appearance, Data) puts its button under
  the fields it saves.

The exact rules (class names, when a row may span the width) are in
[AGENTS.md](../AGENTS.md#page-design).

### Reports: totals, then detail

The Usage page reads from the top down:

1. A row of totals.
2. Usage over time: the one part you can drill into, by year, month and day.
3. Breakdowns in plain tables (numbers right-aligned).
4. Diagnostics, folded away until asked for: where the tokens went, and why
   the cache missed.

Charts use a fixed, colour-blind-checked palette (`--chart-1` to `--chart-8`),
never the theme's accent or its error red. A theme can make the accent black,
and red reads as "something is wrong".

### Screen sizes: the room, not the window

People use the page on phones, laptops and in narrow places like an editor's
preview pane. A layout that measures only the window gets the in-between sizes
wrong. Above 720px the sidebar takes 256px, so a 780px window leaves the chat a
column narrower than a phone's, yet it still got the desktop layout: a table's
fixed columns crushed its names, and menus hung off the bottom of the window.

So there are two kinds of size rule, and each has its own tool:

- **The device and the shell around the content** are `@media`, at two
  widths. Below 720px the sidebar becomes a drawer, and settings and the file
  viewer go full screen. Below 640px, or on any touch screen, buttons grow to
  44px and the composer's menus become a sheet along the bottom.
- **Everything about how much room the content has** is `@container`. Each
  place content is laid out in is a size container: the chat column (`main`),
  the sidebar, Files and MCP, and the settings section beside its rail. A rule
  there asks how wide its own page is, so it holds in a narrow window, beside a
  wide sidebar, or with the sidebar collapsed, without knowing which. The
  widths are few and named (narrow, compact, and what the chat's rails need
  beside the reading column), so pages break at the same points.

A size container is also the frame for anything fixed inside it, so the phone
menu sheet renders under `body` (a Vue `Teleport` in `ui/Popover.vue`).

On phones a grouped section picker replaces the settings rail. Narrow
settings panels put memory actions below the text and show model usage
as labelled figures instead of squeezing the desktop table.

On touchscreens, the project count and options button stay together at the
right edge of the sidebar row, including while its menu is open.

Every menu is the one `Popover`. It measures the room it has against the
window and against any box around it that clips or scrolls (the sidebar's
list, the transcript), opens on the side with room, caps its height and
scrolls inside itself. A menu placed by CSS alone ("always below") was how the
last chat's menu opened off screen. The shell clips (`overflow: clip`) rather
than hides: the browser can still scroll a box that hides its overflow (to
show a focused item), and that slid the whole sidebar up out of place.

Two checks hold this. `npm test` reads the stylesheets and fails on a width
`@media` that styles content, a container width off the list, or a page host
that isn't a container. `npm run test:layout` opens the app in Chrome at
phone, phone-landscape, editor-pane, tablet, laptop and desktop sizes, with the
sidebar open, collapsed and dragged narrow. At each size it opens every page,
menu and dialog, and fails on anything past the window's edge, a menu spilling
out of its box, a box scrolled although nobody can scroll it, table headers on
top of each other, or a rail over the transcript. It needs Chrome, so it is
not part of `npm test`; run it before shipping a change to the page.

### One of each

- **One header per panel, and only a header:** the title, sub-page tabs where a
  page has them, a save status and the close ×. The title matches the panel's
  entry in the rail. What the page itself does (a filter, its main action)
  opens its body, in a toolbar as wide as the content, so the bar along the top
  reads the same on every page.
- **One file viewer:** images and files open over the app (`FileViewer`,
  driven by `stores/viewer.ts`), never in a new tab:
  - an image fitted between the header and tools without cropping. Click for
    2x zoom, move the mouse to explore and click again to fit. On touchscreens
    pinch around the midpoint of two fingers (1x to 5x) and drag to pan.
    An image from a chat or a message box also offers
    editing (`ImageEditor`, `core/image_edit.ts`). Markup and Crop draw a new
    picture in the browser and stage it. Remove BG, Erase and Comment send a
    message to the model with the picture (Erase and Comment add a marked copy,
    as the image endpoint takes no mask);
  - a PDF in the browser's own viewer, framed from the page's memory (a
    `blob:` URL, the only thing the CSP lets the page frame). The bytes come
    from `?raw=1`, which names no file and no known type, so a download manager
    does not take the PDF over; Download is the ordinary request, and may be
    taken. When there is extracted text, a PDF / Text switch shows it page by
    page, with a button that copies it; the viewer requests and displays pages
    in batches of 25, including unread and failed page states. A `.pdf` document
    whose bytes are not a PDF is shown as its text;
  - any other file as the text the model reads, with the original one
    Download away.

  The arrow keys step through the chat's other files.
- **One voice:** sentence case, no capitals or monospace for headings, money
  as money (`$0.0012`). A missing value is shown as `—`, with the reason given
  once in a note, not repeated on every tile.
