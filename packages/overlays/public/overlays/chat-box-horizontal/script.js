/**
 * chat-box-horizontal — a NEW, separate overlay from chat-box (not a `?layout=` toggle on it), per
 * this feature's scope: a streamer picks between chat-box (vertical) and chat-box-horizontal by
 * pointing two different OBS Browser Sources at two different overlay URLs, same as picking
 * between any other two built-in overlays. This file is a deliberate copy-with-modifications of
 * chat-box/script.js — same WS/event handling, platform badges, and emote rendering (including
 * the shared /emotes.js third-party lookup), but messages lay out in a single horizontal row
 * instead of a scrolling vertical column. See style.css's top comment for the layout half of this
 * (flex-row strip, newest appended at the right, oldest evicted from the left).
 *
 * Customizable without editing this file — same query params as chat-box:
 *   ?platforms=twitch,youtube   filter which platform(s) this Browser Source shows
 *   ?fade=<seconds>             override how long a message stays before it fades (0 disables)
 *   ?channel=<twitchLogin>      Twitch login, used by FFZ's channel-emote lookup
 *   ?twitchUserId=<id>          Twitch numeric user id, used by 7TV + BTTV's channel-emote lookup
 */
(() => {
  var MAX_VISIBLE = 12; // a horizontal strip has far less room per message than a vertical list —
  // keeps the row from growing wide enough to run offscreen before older entries fade/evict
  var DEFAULT_FADE_AFTER_MS = 25000;
  var container = document.getElementById('messages');
  var params = new URLSearchParams(window.location.search);

  var platformFilter = (() => {
    var raw = params.get('platforms');
    if (!raw) return null;
    var list = raw
      .split(',')
      .map((p) => p.trim().toLowerCase())
      .filter(Boolean);
    return list.length > 0 ? list : null;
  })();

  var FADE_AFTER_MS = (() => {
    var raw = params.get('fade');
    if (raw === null) return DEFAULT_FADE_AFTER_MS;
    var seconds = Number(raw);
    return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
  })();

  // See emotes.js's own doc comment for why this fetches directly client-side (CORS-permitting
  // public APIs, no secret to protect) rather than through a server-side proxy.
  var thirdPartyEmotesPromise = window.streamtoolEmotes
    ? window.streamtoolEmotes.load({
        channelLogin: params.get('channel'),
        twitchUserId: params.get('twitchUserId'),
      })
    : Promise.resolve({});
  var thirdPartyEmoteMap = {};
  thirdPartyEmotesPromise.then((map) => {
    thirdPartyEmoteMap = map || {};
  });

  var PLATFORM_BADGES = {
    twitch: { letter: 'T', className: 'badge-twitch' },
    youtube: { letter: 'Y', className: 'badge-youtube' },
    tiktok: { letter: 'K', className: 'badge-tiktok' },
  };

  function platformBadge(platform) {
    var info = PLATFORM_BADGES[platform] || { letter: '?', className: 'badge-unknown' };
    var badge = document.createElement('span');
    badge.className = `platform-badge ${info.className}`;
    badge.textContent = info.letter;
    badge.title = platform || 'unknown';
    return badge;
  }

  function isSafeImageUrl(url) {
    try {
      const parsed = new URL(url, window.location.href);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch (_err) {
      return false;
    }
  }

  /** Twitch chat carries { [emoteId]: ["start-end", ...] } offsets into the raw text.
   * Returns an array of DOM nodes (text + <img>) — never a string — so an emoteId or
   * avatarUrl containing markup can't reach innerHTML. Identical to chat-box's own copy. */
  function renderTwitchText(text, emoteOffsets) {
    var ranges = [];
    Object.keys(emoteOffsets || {}).forEach((emoteId) => {
      (emoteOffsets[emoteId] || []).forEach((range) => {
        var parts = String(range).split('-');
        var start = Number(parts[0]);
        var end = Number(parts[1]);
        if (!Number.isNaN(start) && !Number.isNaN(end) && /^[a-zA-Z0-9_-]+$/.test(emoteId)) {
          ranges.push({ start: start, end: end, emoteId: emoteId });
        }
      });
    });
    if (ranges.length === 0) return [document.createTextNode(text)];

    ranges.sort((a, b) => a.start - b.start);

    var nodes = [];
    var cursor = 0;
    ranges.forEach((r) => {
      if (r.start < cursor) return; // overlapping/out-of-order, skip defensively
      nodes.push(document.createTextNode(text.slice(cursor, r.start)));
      var img = document.createElement('img');
      img.className = 'emote';
      img.alt = '';
      img.src = `https://static-cdn.jtvnw.net/emoticons/v2/${r.emoteId}/default/dark/3.0`;
      nodes.push(img);
      cursor = r.end + 1;
    });
    nodes.push(document.createTextNode(text.slice(cursor)));
    return nodes;
  }

  /** Expands any plain-text DOM nodes for 7TV/BTTV/FFZ emote codes, leaving non-text nodes
   * (Twitch's own native emote <img>s from renderTwitchText) untouched — see chat-box's own copy
   * of this function for why it's a separate pass rather than folded into renderTwitchText. */
  function applyThirdPartyEmotes(nodes) {
    if (!window.streamtoolEmotes || Object.keys(thirdPartyEmoteMap).length === 0) return nodes;
    var out = [];
    nodes.forEach((node) => {
      if (node.nodeType !== Node.TEXT_NODE) {
        out.push(node);
        return;
      }
      window.streamtoolEmotes.render(node.textContent, thirdPartyEmoteMap).forEach((n) => {
        out.push(n);
      });
    });
    return out;
  }

  /** Always returns an array of DOM nodes. */
  function messageNodes(event) {
    if (event.type === 'chat.command') {
      const commandText = `!${event.data.command || ''} ${(event.data.args || []).join(' ')}`;
      return applyThirdPartyEmotes([document.createTextNode(commandText)]);
    }
    var text = event.data.text || event.data.message || '';
    if (event.platform === 'twitch' && event.data.emoteOffsets) {
      return applyThirdPartyEmotes(renderTwitchText(text, event.data.emoteOffsets));
    }
    return applyThirdPartyEmotes([document.createTextNode(text)]);
  }

  function addMessage(event) {
    if (platformFilter && platformFilter.indexOf(event.platform) === -1) return;

    var name = event.source?.displayName || 'unknown';
    var el = document.createElement('div');
    el.className = 'message';

    el.appendChild(platformBadge(event.platform));

    if (event.source?.avatarUrl && isSafeImageUrl(event.source.avatarUrl)) {
      const avatar = document.createElement('img');
      avatar.className = 'avatar';
      avatar.alt = '';
      avatar.src = event.source.avatarUrl; // assigning .src (not building markup) can't break out of the attribute
      el.appendChild(avatar);
    }

    var body = document.createElement('span');
    var nameEl = document.createElement('span');
    nameEl.className = 'name';
    nameEl.textContent = `${name}:`;
    body.appendChild(nameEl);
    messageNodes(event).forEach((node) => {
      body.appendChild(node);
    });
    el.appendChild(body);

    // appendChild on a flex-row container naturally lands the new message at the right end of
    // the strip — "newest on one side" from this feature's spec, no extra positioning needed.
    container.appendChild(el);

    while (container.children.length > MAX_VISIBLE) {
      container.removeChild(container.firstChild);
    }

    if (FADE_AFTER_MS > 0) {
      setTimeout(() => {
        el.classList.add('fading');
        setTimeout(() => {
          if (el.parentNode) el.parentNode.removeChild(el);
        }, 1000);
      }, FADE_AFTER_MS);
    }
  }

  streamtool.on('chat.message', addMessage);
  streamtool.on('chat.command', addMessage);
})();
