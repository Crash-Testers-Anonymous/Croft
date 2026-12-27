(() => {
  var MAX_VISIBLE = 40;
  var DEFAULT_FADE_AFTER_MS = 25000;
  var container = document.getElementById('messages');
  var params = new URLSearchParams(window.location.search);

  // ?channel=<twitchLogin> and/or ?twitchUserId=<id> feed emotes.js's third-party emote lookup
  // (7TV + BTTV keyed by numeric id, FFZ keyed by login) — see emotes.js's own doc comment for
  // why this overlay fetches these directly client-side rather than through a server-side proxy.
  // Both are optional and independent: a streamer only running YouTube/TikTok can simply omit
  // both and this overlay behaves exactly as it did before D8 (native Twitch emotes still work
  // via renderTwitchText below, since those ride along on the StreamEvent itself, not a fetch).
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

  // Small colored badge per platform, drawn as an inline (self-hosted, no external request) copy
  // of each platform's official logo mark (path data vendored from Simple Icons, which tracks the
  // real brand SVGs). Kept as hardcoded static markup (never touches innerHTML with event/user
  // data) so this doesn't reopen the chat-box XSS fix elsewhere in this file. Falls back to a
  // generic gray "?" badge for any platform not in this map instead of silently omitting the
  // badge, so an unrecognized/future platform value still gets *a* visible marker rather than
  // looking like the badge broke.
  var PLATFORM_BADGES = {
    twitch: {
      className: 'badge-twitch',
      svg: '<path d="M11.571 4.714h1.715v5.143H11.57zm4.715 0H18v5.143h-1.714zM6 0L1.714 4.286v15.428h5.143V24l4.286-4.286h3.428L22.286 12V0zm14.571 11.143l-3.428 3.428h-3.429l-3 3v-3H6.857V1.714h13.714Z"/>',
    },
    youtube: {
      className: 'badge-youtube',
      svg: '<path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/>',
    },
    tiktok: {
      className: 'badge-tiktok',
      svg: '<path d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z"/>',
    },
    kick: {
      className: 'badge-kick',
      svg: '<path d="M1.333 0h8v5.333H12V2.667h2.667V0h8v8H20v2.667h-2.667v2.666H20V16h2.667v8h-8v-2.667H12v-2.666H9.333V24h-8Z"/>',
    },
  };

  function platformBadge(platform) {
    var info = PLATFORM_BADGES[platform];
    var badge = document.createElement('span');
    if (!info) {
      badge.className = 'platform-badge badge-unknown';
      badge.textContent = '?';
      badge.title = platform || 'unknown';
      return badge;
    }
    badge.className = `platform-badge ${info.className}`;
    badge.title = platform;
    badge.innerHTML = `<svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor" aria-hidden="true">${info.svg}</svg>`;
    return badge;
  }

  // ?platforms=twitch,youtube filters which platform(s) this particular Browser Source shows —
  // absent/empty means "all" (the historical default). Lets one overlay cover every case (an
  // all-chat view, one Browser Source per platform, or any custom combo) instead of needing
  // separate overlay definitions per platform: add multiple Browser Sources in OBS, each
  // pointed at /overlays/chat-box with a different ?platforms= value.
  var platformFilter = (() => {
    var raw = params.get('platforms');
    if (!raw) return null;
    var list = raw
      .split(',')
      .map((p) => p.trim().toLowerCase())
      .filter(Boolean);
    return list.length > 0 ? list : null;
  })();

  // ?fade=<seconds> overrides how long a message stays before it fades out — same "one
  // configurable overlay, multiple Browser Sources" idea as ?platforms= above. 0 (or any
  // non-positive/non-numeric value) disables fading entirely: messages then stay until pushed
  // out by MAX_VISIBLE instead of timing out on their own.
  var FADE_AFTER_MS = (() => {
    var raw = params.get('fade');
    if (raw === null) return DEFAULT_FADE_AFTER_MS;
    var seconds = Number(raw);
    return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
  })();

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
   * avatarUrl containing markup can't reach innerHTML. */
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

  /** Expands any plain-text DOM nodes in `nodes` for 7TV/BTTV/FFZ emote codes, leaving
   * non-text nodes (Twitch's own native emote <img>s from renderTwitchText) untouched. Kept as a
   * separate pass over renderTwitchText's output — rather than teaching renderTwitchText itself
   * about third-party emotes — so Twitch's own emote-offset ranges (which are byte offsets into
   * the ORIGINAL text) never have to account for a third-party <img> having already been spliced
   * in partway through the string. */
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
    window.chatExtras?.decorate(el, nameEl, event);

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
