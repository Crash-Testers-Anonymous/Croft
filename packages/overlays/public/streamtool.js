/**
 * streamtool.js — the client library every overlay (built-in or custom) uses
 * to talk to the overlays service. Auto-injected into every overlay page
 * served at /overlays/<name> and /overlays/user/<name>.
 *
 * Usage:
 *   streamtool.on('follow', (event) => { ... })
 *   streamtool.on('*', (event) => { ... })
 *   streamtool.send({ type: 'my.custom.message', data: {} })
 *   streamtool.ready(() => { ... })
 *   streamtool.config // set once the WS handshake completes
 *   streamtool.settings((s) => { ... }) // dashboard settings, now and on every change;
 *                                       // a URL parameter of the same name wins
 *   streamtool.theme // the host's colours: primary, secondary, accent, dark. In CSS:
 *                    // var(--croft-primary) and so on
 */
((global) => {
  var RECONNECT_DELAY_MS = 2000;

  function StreamTool() {
    this._handlers = Object.create(null); // type -> Array<fn>
    this._wildcardHandlers = [];
    this._readyCallbacks = [];
    this._settingsCallbacks = [];
    this._settings = null;
    this._isReady = false;
    this._ws = null;
    this.config = {};
    this.theme = global.__CROFT_THEME__ || {};
    this._connect();
  }

  StreamTool.prototype._overlayName = () => {
    if (typeof global.__STREAMTOOL_OVERLAY__ === 'string') return global.__STREAMTOOL_OVERLAY__;
    var parts = global.location.pathname.split('/').filter(Boolean);
    return parts[parts.length - 1] || 'custom';
  };

  StreamTool.prototype._wsUrl = () => {
    var proto = global.location.protocol === 'https:' ? 'wss' : 'ws';
    var pathParts = global.location.pathname.split('/').filter(Boolean);
    // preserves the "/overlays/user/<name>" vs "/overlays/<name>" distinction
    // carries ?token=... through to the WS handshake — the page URL the streamer pastes
    // into OBS is the only place that token can come from for a browser source
    return `${proto}://${global.location.host}/${pathParts.join('/')}/ws${global.location.search}`;
  };

  StreamTool.prototype._connect = function () {
    try {
      this._ws = new WebSocket(this._wsUrl());
    } catch (_err) {
      setTimeout(() => {
        this._connect();
      }, RECONNECT_DELAY_MS);
      return;
    }

    this._ws.addEventListener('message', (evt) => {
      var message;
      try {
        message = JSON.parse(evt.data);
      } catch (_err) {
        return;
      }
      if (message.kind === 'config') {
        this.config = message.config || {};
        this._markReady();
        return;
      }
      if (message.kind === 'settings') {
        this._settings = this._applyParams(message.settings || {}, message.types || {});
        for (let i = 0; i < this._settingsCallbacks.length; i++) {
          this._safeInvoke(this._settingsCallbacks[i], this._settings);
        }
        return;
      }
      if (message.kind === 'reload') {
        global.location.reload(); // the host changed the look
        return;
      }
      if (message.kind === 'event') {
        this._dispatch(message.event);
      }
    });

    this._ws.addEventListener('close', () => {
      setTimeout(() => {
        this._connect();
      }, RECONNECT_DELAY_MS);
    });

    this._ws.addEventListener('error', () => {
      this._ws.close();
    });
  };

  StreamTool.prototype._dispatch = function (event) {
    if (!event?.type) return;
    for (let i = 0; i < this._wildcardHandlers.length; i++) {
      this._safeInvoke(this._wildcardHandlers[i], event);
    }
    var handlers = this._handlers[event.type];
    if (handlers) {
      for (let j = 0; j < handlers.length; j++) {
        this._safeInvoke(handlers[j], event);
      }
    }
  };

  StreamTool.prototype._safeInvoke = (fn, event) => {
    try {
      fn(event);
    } catch (err) {
      if (global.console) global.console.error('[streamtool.js] handler error:', err);
    }
  };

  /** @param {string} type event type, or '*' for every event this overlay receives */
  StreamTool.prototype.on = function (type, handler) {
    if (typeof handler !== 'function') return this;
    if (type === '*') {
      this._wildcardHandlers.push(handler);
      return this;
    }
    if (!this._handlers[type]) this._handlers[type] = [];
    this._handlers[type].push(handler);
    return this;
  };

  StreamTool.prototype.off = function (type, handler) {
    var list = type === '*' ? this._wildcardHandlers : this._handlers[type];
    if (!list) return this;
    var idx = list.indexOf(handler);
    if (idx !== -1) list.splice(idx, 1);
    return this;
  };

  StreamTool.prototype._applyParams = (settings, types) => {
    var params = new URLSearchParams(global.location.search);
    Object.keys(types).forEach((key) => {
      var raw = params.get(key);
      if (key === 'token' || raw === null) return;
      if (types[key] === 'number') {
        if (raw.trim() !== '' && Number.isFinite(Number(raw))) settings[key] = Number(raw);
      } else if (types[key] === 'switch') {
        settings[key] = raw === '1' || raw === 'true' || raw === 'on';
      } else if (types[key] === 'list') {
        settings[key] = raw.split(',').filter(Boolean);
      } else if (types[key] === 'colour') {
        // '#' starts the fragment in a URL, so ?colour=38bdf8 is the usual form
        if (/^#?[0-9a-fA-F]{6}$/.test(raw)) settings[key] = `#${raw.replace('#', '')}`;
      } else if (types[key] !== 'file') {
        settings[key] = raw;
      }
    });
    return settings;
  };

  /** Calls back with the current settings once they arrive, and again after each change. */
  StreamTool.prototype.settings = function (callback) {
    if (typeof callback !== 'function') return this;
    this._settingsCallbacks.push(callback);
    if (this._settings) this._safeInvoke(callback, this._settings);
    return this;
  };

  /** Sends an arbitrary message up to the overlays service over the same WS connection. */
  StreamTool.prototype.send = function (message) {
    if (this._ws && this._ws.readyState === WebSocket.OPEN) {
      this._ws.send(JSON.stringify(message));
    }
  };

  /** Fires immediately if the WS handshake already completed, otherwise queues until it does. */
  StreamTool.prototype.ready = function (callback) {
    if (typeof callback !== 'function') return;
    if (this._isReady) {
      callback();
    } else {
      this._readyCallbacks.push(callback);
    }
  };

  StreamTool.prototype._markReady = function () {
    this._isReady = true;
    var callbacks = this._readyCallbacks;
    this._readyCallbacks = [];
    for (let i = 0; i < callbacks.length; i++) this._safeInvoke(callbacks[i], this.config);
  };

  global.streamtool = new StreamTool();
})(window);
