'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateMessage, validateStroke, parseMessage } = require('../shared/protocol');

const goodStroke = {
  tool: 'pen', color: '#2563EB', width: 4,
  points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.3 }],
};

test('accepts and normalizes a valid join', () => {
  const r = validateMessage({ type: 'join', room: 'team-1', name: '  Ada  ', color: '#DC2626' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, { type: 'join', room: 'team-1', name: 'Ada', color: '#dc2626' });
});

test('accepts valid stroke / cursor / undo / clear / ping messages', () => {
  assert.equal(validateMessage({ type: 'stroke', stroke: goodStroke }).ok, true);
  assert.deepEqual(validateMessage({ type: 'cursor', x: 0.5, y: 0 }).value,
    { type: 'cursor', x: 0.5, y: 0 });
  for (const type of ['undo', 'clear', 'ping']) {
    assert.deepEqual(validateMessage({ type }).value, { type });
  }
});

test('rejects malformed messages without throwing', () => {
  const bad = [
    null, undefined, 42, 'join', [],
    {}, { type: 7 }, { type: 'explode' },
    { type: 'join' },
    { type: 'join', room: 'has spaces!', name: 'Ada', color: '#dc2626' },
    { type: 'join', room: 'ok', name: '', color: '#dc2626' },
    { type: 'join', room: 'ok', name: 'x'.repeat(33), color: '#dc2626' },
    { type: 'join', room: 'ok', name: 'Ada', color: 'red' },
    { type: 'cursor', x: 1.5, y: 0.5 },
    { type: 'cursor', x: '0.5', y: 0.5 },
    { type: 'cursor' },
    { type: 'stroke' },
    { type: 'stroke', stroke: null },
  ];
  for (const msg of bad) {
    const r = validateMessage(msg);
    assert.equal(r.ok, false, 'should reject: ' + JSON.stringify(msg));
    assert.equal(typeof r.error, 'string');
  }
});

test('rejects malformed strokes', () => {
  const bad = [
    { ...goodStroke, tool: 'spray' },
    { ...goodStroke, color: '#fff' },
    { ...goodStroke, color: 'blue' },
    { ...goodStroke, width: 0 },
    { ...goodStroke, width: 51 },
    { ...goodStroke, width: NaN },
    { ...goodStroke, points: [] },
    { ...goodStroke, points: [{ x: -0.1, y: 0.5 }] },
    { ...goodStroke, points: [{ x: 0.5, y: Infinity }] },
    { ...goodStroke, points: [{ x: 0.5 }] },
    { ...goodStroke, points: Array(2001).fill({ x: 0.5, y: 0.5 }) },
    // Shape tools need exactly two endpoints.
    { tool: 'rect', color: '#000000', width: 2, points: [{ x: 0, y: 0 }] },
    { tool: 'circle', color: '#000000', width: 2, points: [{ x: 0, y: 0 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }] },
  ];
  for (const stroke of bad) {
    assert.equal(validateStroke(stroke).ok, false, 'should reject: ' + JSON.stringify(stroke).slice(0, 80));
  }
});

test('extra fields are stripped, not passed through', () => {
  const r = validateStroke({ ...goodStroke, authorId: 'spoofed', admin: true });
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.value).sort(), ['color', 'points', 'tool', 'width']);
});

test('parseMessage handles raw frames and invalid JSON', () => {
  assert.equal(parseMessage('{"type":"ping"}').ok, true);
  assert.equal(parseMessage('not json').ok, false);
  assert.equal(parseMessage('').ok, false);
  assert.equal(parseMessage(Buffer.from('{"type":"clear"}')).ok, true);
});
