'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Room, RoomManager } = require('../server/room');

const pen = (x = 0.1) => ({
  tool: 'pen', color: '#2563eb', width: 4,
  points: [{ x, y: 0.1 }, { x: x + 0.1, y: 0.2 }],
});

test('join/leave tracks presence', () => {
  const room = new Room('r1');
  room.join('a', 'Ada', '#dc2626');
  room.join('b', 'Ben', '#16a34a');
  assert.equal(room.size, 2);
  assert.deepEqual(room.snapshot().members.map((m) => m.name), ['Ada', 'Ben']);
  const left = room.leave('a');
  assert.equal(left.name, 'Ada');
  assert.equal(room.size, 1);
  assert.equal(room.leave('nobody'), null);
});

test('strokes are appended to the log with increasing sequence ids', () => {
  const room = new Room('r1');
  room.join('a', 'Ada', '#dc2626');
  const first = room.addStroke('a', pen());
  const second = room.addStroke('a', pen(0.3));
  assert.equal(first.ok, true);
  assert.equal(first.stroke.id, 'r1:1');
  assert.equal(second.stroke.id, 'r1:2');
  assert.equal(first.stroke.authorId, 'a');
  // Broadcast list / snapshot order matches draw order (what joiners replay).
  assert.deepEqual(room.snapshot().strokes.map((s) => s.id), ['r1:1', 'r1:2']);
});

test('non-members cannot draw or clear', () => {
  const room = new Room('r1');
  assert.equal(room.addStroke('ghost', pen()).ok, false);
  assert.equal(room.clear('ghost').ok, false);
  assert.equal(room.strokes.length, 0);
});

test('undo removes only the caller\'s most recent stroke', () => {
  const room = new Room('r1');
  room.join('a', 'Ada', '#dc2626');
  room.join('b', 'Ben', '#16a34a');
  room.addStroke('a', pen());
  const bens = room.addStroke('b', pen(0.3)).stroke;
  room.addStroke('a', pen(0.5));

  const undone = room.undo('a');
  assert.equal(undone.ok, true);
  assert.deepEqual(room.strokes.map((s) => s.id), ['r1:1', bens.id]);

  room.undo('a');
  assert.deepEqual(room.strokes.map((s) => s.id), [bens.id]); // Ben's stroke untouched
  assert.equal(room.undo('a').ok, false); // nothing of Ada's left
});

test('clear empties the board and reports the count', () => {
  const room = new Room('r1');
  room.join('a', 'Ada', '#dc2626');
  room.addStroke('a', pen());
  room.addStroke('a', pen(0.3));
  assert.deepEqual(room.clear('a'), { ok: true, removed: 2 });
  assert.equal(room.snapshot().strokes.length, 0);
});

test('snapshot is a copy: mutating it cannot corrupt room state', () => {
  const room = new Room('r1');
  room.join('a', 'Ada', '#dc2626');
  room.addStroke('a', pen());
  const snap = room.snapshot();
  snap.strokes[0].points[0].x = 0.99;
  snap.strokes.length = 0;
  assert.equal(room.strokes.length, 1);
  assert.equal(room.strokes[0].points[0].x, 0.1);
});

test('rooms are isolated from each other', () => {
  const mgr = new RoomManager();
  const one = mgr.getOrCreate('one');
  const two = mgr.getOrCreate('two');
  one.join('a', 'Ada', '#dc2626');
  two.join('b', 'Ben', '#16a34a');
  one.addStroke('a', pen());
  assert.equal(one.strokes.length, 1);
  assert.equal(two.strokes.length, 0);
  assert.equal(two.has('a'), false);
  assert.equal(mgr.roomCount, 2);
});

test('empty rooms are pruned, but a room with strokes survives for resync', () => {
  const mgr = new RoomManager();
  const empty = mgr.getOrCreate('empty');
  empty.join('a', 'Ada', '#dc2626');
  mgr.leave('empty', 'a');
  assert.equal(mgr.get('empty'), null);

  const kept = mgr.getOrCreate('kept');
  kept.join('a', 'Ada', '#dc2626');
  kept.addStroke('a', pen());
  mgr.leave('kept', 'a');
  assert.notEqual(mgr.get('kept'), null);
  assert.equal(mgr.get('kept').snapshot().strokes.length, 1);
});

test('reconnect resync: a rejoining member receives the full stroke log', () => {
  const mgr = new RoomManager();
  const room = mgr.getOrCreate('board');
  room.join('a', 'Ada', '#dc2626');
  room.addStroke('a', pen());
  room.addStroke('a', { tool: 'rect', color: '#16a34a', width: 2, points: [{ x: 0.2, y: 0.2 }, { x: 0.6, y: 0.5 }] });
  mgr.leave('board', 'a'); // simulated network drop

  const rejoined = mgr.getOrCreate('board');
  rejoined.join('a2', 'Ada', '#dc2626');
  const snap = rejoined.snapshot();
  assert.equal(snap.strokes.length, 2);
  assert.equal(snap.seq, 2);
});
