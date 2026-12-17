# CollabCanvas — realtime collaborative whiteboard

A multi-user whiteboard you can join from a link: everyone in a room sees
each other's strokes and cursors live, and a dropped connection resyncs
automatically. Built with a Node + WebSocket server and a dependency-free
browser client (no build step).

![App preview — rendered from sample stroke data](preview/app-preview.svg)

## The problem

Shared drawing looks simple, but it is a realtime-systems problem in
miniature: multiple clients mutate one document concurrently, presence is
ephemeral while strokes are durable, networks drop mid-session, and a
late joiner must converge on exactly the same board as everyone else —
without trusting anything a client sends.

## Features

- **Rooms by link** — `?room=team-board` in the URL; copy an invite link
  from the header. Room codes are validated server-side.
- **Presence** — live cursors with names/colors, plus a "People here" list
  that updates as members join and leave.
- **Drawing tools** — pen, line, rectangle, circle, eraser; color picker +
  swatches; stroke width 1–50px. Touch and mouse via Pointer Events.
- **Undo (your own strokes only)** and **clear board**, broadcast to the room.
- **Export PNG** of the current board.
- **Reconnect + resync** — the server keeps an authoritative stroke log per
  room; a reconnecting client replays it from the `welcome` snapshot.
- **Instant demo mode** — open `public/index.html` straight from disk (or
  add `?demo=1`) and the board works single-user with two clearly labeled
  simulated collaborators. No server needed to try the UI. The GitHub
  Pages deployment (https://razan8-9.github.io/CollabCanvas/) is static
  hosting with no WebSocket server, so it runs in this demo mode: drawing,
  tools, undo/clear and PNG export all work on desktop and phone, and the
  simulated collaborators are labeled as such. Real multi-user rooms need
  the Node server below.

## Run it

```bash
npm install
npm start          # http://localhost:3000  (PORT env var to change)
```

Open the page in two browser windows (or share the invite link) and draw.
For the no-server demo, just open `public/index.html` in a browser.

```bash
npm test           # unit tests for room + protocol logic (node:test)
```

## Architecture

```
public/            Browser client — index.html, styles.css, app.js (no deps)
shared/protocol.js Message validation, shared verbatim by client and server
server/room.js     Pure room/board state — no sockets, fully unit-tested
server/server.js   Thin transport: static hosting + WebSocket routing
test/              node:test suites for room and protocol logic
preview/           App-preview generator + rendered preview
```

**State model.** The server is authoritative. Each room holds an
append-only stroke log; every stroke gets a room-scoped sequence id
(`team-board:42`) and its author's id. Clients render the log in order —
which is also what makes undo, clear, and the eraser trivially consistent:
they are log operations, not pixel operations. Coordinates are normalized
to `[0, 1]`, so the same board renders correctly at any canvas size.

**Protocol.** JSON messages over one WebSocket per client:

| Direction | Messages |
|---|---|
| Client → server | `join`, `stroke`, `undo`, `clear`, `cursor`, `ping` |
| Server → client | `welcome` (snapshot: members + full stroke log), `member-joined`, `member-left`, `stroke`, `undo`, `clear`, `cursor`, `error`, `pong` |

Every inbound frame is parsed and validated by `shared/protocol.js`
(tool whitelist, `#rrggbb` colors, width/point caps, normalized
coordinates, shape strokes must have exactly two endpoints, unknown fields
stripped). Malformed input gets an `error` reply — never a crash, never
stored state. The room layer re-validates strokes before appending, so
board state cannot be corrupted even by a buggy caller.

**Presence vs. durability.** Cursor positions are relayed but never stored;
strokes are stored but only broadcast once. A heartbeat (30s ping/pong)
terminates dead sockets so stale cursors don't linger.

**Reconnect.** The client reconnects with exponential backoff (1s → 15s
cap), rejoins its room, and replaces local state with the `welcome`
snapshot. Rooms with strokes survive being empty, so the board is still
there when you come back; empty rooms are pruned.

**Optimistic echo.** Your own stroke renders immediately with a temporary
id, then is swapped for the server's canonical copy when the broadcast
returns — no input lag, no divergence.

## What this demonstrates

- Designing a small realtime protocol with a clear authority model
  (server-owned log, ephemeral presence, snapshot resync).
- Defensive input handling at a trust boundary, with the same validation
  module running on both sides of the wire.
- Separating pure state logic (`room.js`) from transport (`server.js`) so
  the interesting behavior is unit-testable without a network — 15 tests
  cover join/leave, broadcast ordering, per-author undo, clear, room
  isolation, malformed-input rejection, and reconnect resync.
- A zero-build frontend: semantic HTML, Pointer Events, canvas rendering
  with normalized coordinates, graceful degradation to a labeled demo mode.

## Next steps / scaling notes

- **Persistence** — rooms currently live in server memory; a restart clears
  boards. The stroke-log model maps directly onto an append-only table
  (room, seq, author, stroke JSON) with snapshot = `SELECT … ORDER BY seq`.
- **Horizontal scaling** — one process owns all rooms today. Sharding by
  room id (consistent hashing) or a pub/sub fan-out (e.g. Redis) would let
  multiple instances serve the same room; the log's sequence ids already
  provide a total order per room.
- **Stroke streaming** — strokes broadcast on pointer-up; streaming points
  during a stroke (with the final stroke committed to the log) would feel
  more live for long freehand lines, at the cost of more messages.
- **Auth & permissions** — room codes are capability links; real accounts
  would add per-room roles (viewer/editor) and author-verified undo.
- **Log compaction** — long-lived boards grow the log unboundedly; periodic
  snapshots (flattened stroke list) would bound resync cost.

## License

MIT — see [LICENSE](LICENSE).
