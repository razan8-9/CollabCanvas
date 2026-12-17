'use strict';
/**
 * Pure room / board state for CollabCanvas — no sockets, no I/O.
 *
 * The server (server.js) is a thin transport layer around these classes:
 * it parses frames with shared/protocol.js, calls into a Room, and
 * broadcasts the returned events. Keeping all state transitions here makes
 * the collaboration logic unit-testable headlessly (see test/).
 *
 * State model: the server is authoritative. Each room keeps an append-only
 * stroke log with a monotonically increasing sequence number. A joining or
 * reconnecting client receives the full log in its `welcome` snapshot and
 * then applies live events, so resync is simply "replay the log".
 */
const { validateStroke } = require('../shared/protocol');

class Room {
  constructor(id) {
    this.id = id;
    this.members = new Map(); // clientId -> { id, name, color }
    this.strokes = [];        // [{ id, seq, authorId, tool, color, width, points }]
    this.seq = 0;
  }

  join(clientId, name, color) {
    const member = { id: clientId, name, color };
    this.members.set(clientId, member);
    return member;
  }

  /** Returns the removed member, or null if they were not in the room. */
  leave(clientId) {
    const member = this.members.get(clientId) || null;
    this.members.delete(clientId);
    return member;
  }

  has(clientId) { return this.members.has(clientId); }
  get size() { return this.members.size; }

  /**
   * Append a stroke authored by a member. Input is re-validated here even
   * though the transport layer already validated it, so the room can never
   * hold malformed state regardless of caller.
   * Returns { ok: true, stroke } or { ok: false, error }.
   */
  addStroke(clientId, strokeInput) {
    if (!this.has(clientId)) return { ok: false, error: 'not a member of this room' };
    const r = validateStroke(strokeInput);
    if (!r.ok) return r;
    this.seq += 1;
    const stroke = { id: this.id + ':' + this.seq, seq: this.seq, authorId: clientId, ...r.value };
    this.strokes.push(stroke);
    return { ok: true, stroke };
  }

  /**
   * Remove the caller's most recent stroke (undo only ever affects your own
   * work). Returns { ok: true, strokeId } or { ok: false, error } when the
   * caller has nothing to undo.
   */
  undo(clientId) {
    for (let i = this.strokes.length - 1; i >= 0; i--) {
      if (this.strokes[i].authorId === clientId) {
        const [removed] = this.strokes.splice(i, 1);
        return { ok: true, strokeId: removed.id };
      }
    }
    return { ok: false, error: 'nothing to undo' };
  }

  /** Clear the whole board. Returns how many strokes were removed. */
  clear(clientId) {
    if (!this.has(clientId)) return { ok: false, error: 'not a member of this room' };
    const removed = this.strokes.length;
    this.strokes = [];
    return { ok: true, removed };
  }

  /** Full state a joining/reconnecting client needs to render the board. */
  snapshot() {
    return {
      room: this.id,
      members: [...this.members.values()],
      strokes: this.strokes.map((s) => ({ ...s, points: s.points.map((p) => ({ ...p })) })),
      seq: this.seq,
    };
  }
}

class RoomManager {
  constructor() {
    this.rooms = new Map(); // roomId -> Room
  }

  getOrCreate(roomId) {
    let room = this.rooms.get(roomId);
    if (!room) {
      room = new Room(roomId);
      this.rooms.set(roomId, room);
    }
    return room;
  }

  get(roomId) { return this.rooms.get(roomId) || null; }

  /**
   * Remove a member; prune the room once it is empty AND has no strokes.
   * A room with strokes is kept so a later joiner (or a reconnecting member
   * after a network drop) still gets the board. Returns the room, or null.
   */
  leave(roomId, clientId) {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    room.leave(clientId);
    if (room.size === 0 && room.strokes.length === 0) this.rooms.delete(roomId);
    return room;
  }

  get roomCount() { return this.rooms.size; }
}

module.exports = { Room, RoomManager };
