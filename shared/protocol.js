'use strict';
/**
 * Shared wire protocol for CollabCanvas.
 *
 * Loaded three ways with no build step:
 *   - Node server / tests:  require('../shared/protocol')
 *   - Browser client:       <script src="/shared/protocol.js"> -> window.CollabProtocol
 *
 * Coordinates are normalized to [0, 1] on both axes so every client can
 * render the same board regardless of its canvas size.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CollabProtocol = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const TOOLS = ['pen', 'line', 'rect', 'circle', 'eraser'];
  const CLIENT_TYPES = ['join', 'stroke', 'undo', 'clear', 'cursor', 'ping'];
  const MAX_POINTS = 2000;
  const MAX_NAME_LEN = 32;
  const MAX_ROOM_LEN = 32;
  const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
  const ROOM_RE = /^[A-Za-z0-9_-]{1,32}$/;

  function isPlainObject(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
  }
  function isCoord(v) {
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
  }
  function fail(error) { return { ok: false, error }; }
  function ok(value) { return { ok: true, value }; }

  function validatePoint(p) {
    if (!isPlainObject(p) || !isCoord(p.x) || !isCoord(p.y)) {
      return fail('point must be {x, y} with coordinates in [0, 1]');
    }
    return ok({ x: p.x, y: p.y });
  }

  /** Validate + normalize a stroke. Returns {ok, value|error}. Never throws. */
  function validateStroke(stroke) {
    if (!isPlainObject(stroke)) return fail('stroke must be an object');
    if (!TOOLS.includes(stroke.tool)) return fail('unknown tool: ' + String(stroke.tool));
    if (typeof stroke.color !== 'string' || !COLOR_RE.test(stroke.color)) {
      return fail('color must be a #rrggbb hex string');
    }
    if (typeof stroke.width !== 'number' || !Number.isFinite(stroke.width) ||
        stroke.width < 1 || stroke.width > 50) {
      return fail('width must be a number in [1, 50]');
    }
    if (!Array.isArray(stroke.points) || stroke.points.length === 0) {
      return fail('points must be a non-empty array');
    }
    if (stroke.points.length > MAX_POINTS) {
      return fail('points exceeds max of ' + MAX_POINTS);
    }
    // Shape tools are defined by exactly two endpoints (start, end).
    if ((stroke.tool === 'line' || stroke.tool === 'rect' || stroke.tool === 'circle') &&
        stroke.points.length !== 2) {
      return fail(stroke.tool + ' stroke must have exactly 2 points');
    }
    const points = [];
    for (const p of stroke.points) {
      const r = validatePoint(p);
      if (!r.ok) return r;
      points.push(r.value);
    }
    return ok({
      tool: stroke.tool,
      color: stroke.color.toLowerCase(),
      width: stroke.width,
      points,
    });
  }

  /** Validate + normalize any client -> server message. Never throws. */
  function validateMessage(msg) {
    if (!isPlainObject(msg)) return fail('message must be an object');
    if (typeof msg.type !== 'string' || !CLIENT_TYPES.includes(msg.type)) {
      return fail('unknown message type: ' + String(msg.type));
    }
    switch (msg.type) {
      case 'join': {
        if (typeof msg.room !== 'string' || !ROOM_RE.test(msg.room)) {
          return fail('room must be 1-32 chars of [A-Za-z0-9_-]');
        }
        const name = typeof msg.name === 'string' ? msg.name.trim() : '';
        if (!name || name.length > MAX_NAME_LEN) {
          return fail('name must be 1-' + MAX_NAME_LEN + ' characters');
        }
        if (typeof msg.color !== 'string' || !COLOR_RE.test(msg.color)) {
          return fail('color must be a #rrggbb hex string');
        }
        return ok({ type: 'join', room: msg.room, name, color: msg.color.toLowerCase() });
      }
      case 'stroke': {
        const r = validateStroke(msg.stroke);
        if (!r.ok) return r;
        return ok({ type: 'stroke', stroke: r.value });
      }
      case 'cursor': {
        const r = validatePoint(msg);
        if (!r.ok) return fail('cursor ' + r.error);
        return ok({ type: 'cursor', x: r.value.x, y: r.value.y });
      }
      default: // undo | clear | ping carry no payload
        return ok({ type: msg.type });
    }
  }

  /** Parse a raw WebSocket frame. Returns {ok, value|error}. Never throws. */
  function parseMessage(raw) {
    let parsed;
    try {
      parsed = JSON.parse(typeof raw === 'string' ? raw : String(raw));
    } catch {
      return fail('message is not valid JSON');
    }
    return validateMessage(parsed);
  }

  return {
    TOOLS, CLIENT_TYPES, MAX_POINTS, MAX_NAME_LEN, MAX_ROOM_LEN,
    validateStroke, validateMessage, parseMessage,
  };
});
