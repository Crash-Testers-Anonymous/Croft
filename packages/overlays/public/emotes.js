/**
 * emotes.js — shared third-party emote lookup + rendering, used by chat-box and
 * chat-box-horizontal (both `<script src="/emotes.js">`). Same "served straight out of the
 * top-level public/ dir" pattern as streamtool.js itself — see http.ts's `/streamtool.js` route
 * and PUBLIC_DIR in config.ts. There's nothing overlay-specific in here, so it lives one level up
 * rather than being duplicated into (or symlinked between) each overlay's own folder.
 *
 * ARCHITECTURE DECISION — client-side fetch, not server-side proxy/cache:
 * All three emote-set APIs below (7TV, BTTV, FFZ) were confirmed by hand (see this PR's
 * description) to send permissive CORS headers on their public read endpoints — FFZ sends a
 * literal `Access-Control-Allow-Origin: *`, and 7TV/BTTV both echo back whatever `Origin` the
 * request came from (which is CORS-speak for "any origin is fine", just implemented by reflection
 * instead of a wildcard). None of the three requires an API key or any server-held secret. Given
 * that, routing these through the overlays service itself would only add a second network hop
 * and a cache-invalidation problem (when does a streamer's emote set actually change? on every
 * request? on a timer? on-demand?) for no security or reliability benefit — unlike
 * twitch-client.ts's Twitch clips call, there's no bearer token to keep off the browser here, and
 * unlike donordrive.ts, the target URLs are these three fixed, hardcoded hosts, never a
 * user-supplied URL — so there's no SSRF surface to guard with assertPublicUrl either. This
 * matches how media-request already talks to the YouTube IFrame API straight from the browser:
 * the overlay does its own client-side work against a public third-party API rather than the
 * overlays service growing a proxy route for something with no secret to protect.
 *
 * Every fetch below independently swallows its own failure/timeout and resolves to an empty
 * emote map instead of rejecting — same "a down/slow third party never blocks anything else"
 * principle as twitch-client.ts's fetchTwitchTopClips (a failed clips fetch there falls back to
 * "zero Twitch clips", not a hard error). A message must always render as plain text at worst,
 * never throw and break the whole overlay because one emote CDN was unreachable.
 */
((global) => {
  var FETCH_TIMEOUT_MS = 6000;

  function fetchJsonSafe(url) {
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = controller
      ? setTimeout(() => {
          controller.abort();
        }, FETCH_TIMEOUT_MS)
      : null;
    return fetch(url, { signal: controller ? controller.signal : undefined })
      .then((res) => {
        if (!res.ok) return null;
        return res.json();
      })
      .catch(() => null) // network error, timeout/abort, or non-JSON body — all treated as "no data"
      .finally(() => {
        if (timer) clearTimeout(timer);
      });
  }

  /** 7TV v3: https://7tv.io/v3/users/twitch/<twitchUserId> — emote_set.emotes[].data.host gives
   * a protocol-relative CDN base + a list of available file variants; "2x.webp" is a reasonable
   * fixed-size default (7TV emotes render at wildly different native sizes; "2x" tends to read
   * as roughly emoji-sized without the extra byte cost of "4x"). */
  function loadSeventv(twitchUserId) {
    if (!twitchUserId) return Promise.resolve({});
    var url = `https://7tv.io/v3/users/twitch/${encodeURIComponent(twitchUserId)}`;
    return fetchJsonSafe(url).then((data) => {
      var map = {};
      var emotes = data?.emote_set?.emotes;
      if (!Array.isArray(emotes)) return map;
      emotes.forEach((emote) => {
        var name = emote?.name;
        var host = emote?.data?.host;
        if (!name || !host?.url) return;
        var files = host.files || [];
        var pick =
          files.find((f) => f.name === '2x.webp') ||
          files.find((f) => f.name === '1x.webp') ||
          files[0];
        if (!pick) return;
        map[name] = `https:${host.url}/${pick.name}`;
      });
      return map;
    });
  }

  /** BTTV: https://api.betterttv.net/3/cached/users/twitch/<twitchUserId> for channel + shared
   * emotes, plus the separate always-on /3/cached/emotes/global collection. CDN URLs are built
   * from the emote id per BTTV's own documented pattern — the API response doesn't include a
   * ready-made URL, unlike 7TV/FFZ. */
  function loadBttv(twitchUserId) {
    var channelUrl = twitchUserId
      ? `https://api.betterttv.net/3/cached/users/twitch/${encodeURIComponent(twitchUserId)}`
      : null;
    var globalUrl = 'https://api.betterttv.net/3/cached/emotes/global';

    function addEmotes(map, list) {
      (list || []).forEach((emote) => {
        if (!emote?.code || !emote?.id) return;
        var ext = emote.imageType === 'gif' ? 'gif' : 'webp';
        map[emote.code] = `https://cdn.betterttv.net/emote/${emote.id}/2x.${ext}`;
      });
    }

    return Promise.all([
      channelUrl ? fetchJsonSafe(channelUrl) : Promise.resolve(null),
      fetchJsonSafe(globalUrl),
    ]).then(([channelData, globalList]) => {
      var map = {};
      addEmotes(map, globalList);
      if (channelData) {
        addEmotes(map, channelData.channelEmotes);
        addEmotes(map, channelData.sharedEmotes);
      }
      return map;
    });
  }

  /** FFZ: https://api.frankerfacez.com/v1/room/<channelLogin> — keyed by lowercase Twitch login,
   * not user id (FFZ's room lookup predates numeric-id-first APIs and never added one). Returns
   * every emote set for the room; `room.set` names which one is the channel's active set, but in
   * practice a channel only ever has the one set FFZ auto-creates, so this just flattens all of
   * them rather than special-casing that field. */
  function loadFfz(channelLogin) {
    if (!channelLogin) return Promise.resolve({});
    var url = `https://api.frankerfacez.com/v1/room/${encodeURIComponent(channelLogin.toLowerCase())}`;
    return fetchJsonSafe(url).then((data) => {
      var map = {};
      var sets = data?.sets;
      if (!sets) return map;
      Object.keys(sets).forEach((setId) => {
        var emoticons = sets[setId]?.emoticons;
        (emoticons || []).forEach((emote) => {
          if (!emote?.name || !emote?.urls) return;
          var urls = emote.urls;
          var best = urls['2'] || urls['1'] || urls['4'];
          if (!best) return;
          map[emote.name] = best.indexOf('http') === 0 ? best : `https:${best}`;
        });
      });
      return map;
    });
  }

  /**
   * Fetches all three services in parallel and merges them into one word -> CDN-url map.
   * `channelLogin` powers FFZ (login-keyed); `twitchUserId` powers 7TV + BTTV (numeric-id-keyed).
   * An overlay can supply either, both, or neither — whichever query params the streamer's
   * Browser Source URL happens to carry (see chat-box/script.js and chat-box-horizontal/script.js
   * for how `?channel=`/`?twitchUserId=` get read off `location.search`). Missing a param just
   * means that one service's channel-specific emotes are skipped — BTTV's global set and any
   * emotes the other two services DO have enough info for still load normally.
   *
   * Object.assign below applies 7TV first, then BTTV, then FFZ — so on a name collision, FFZ's
   * URL wins (it's assigned last, overwriting the earlier two). There's no "correct" answer for
   * which of two same-named emotes from different services a chatter meant, so this doesn't try
   * to be smarter than "pick one, consistently."
   */
  function loadThirdPartyEmotes(options) {
    var opts = options || {};
    return Promise.all([
      loadSeventv(opts.twitchUserId),
      loadBttv(opts.twitchUserId),
      loadFfz(opts.channelLogin),
    ]).then(([seventv, bttv, ffz]) => Object.assign({}, seventv, bttv, ffz));
  }

  var WORD_RE = /\S+/g;

  /**
   * Given raw message text and an emoteMap (word -> CDN url), returns an array of DOM nodes
   * (text + <img>) — never a string, so an emote code or URL can't reach innerHTML. Matches
   * whole whitespace-delimited words only (third-party emote codes are never sub-word tokens,
   * same assumption every chat client for these services makes) so an emote name that happens to
   * be a substring of unrelated text doesn't get spuriously replaced.
   */
  function renderTextWithEmotes(text, emoteMap) {
    if (!emoteMap || Object.keys(emoteMap).length === 0 || !text) {
      return [document.createTextNode(text || '')];
    }
    var nodes = [];
    var cursor = 0;
    var match;
    var word;
    var url;
    var img;
    WORD_RE.lastIndex = 0;
    match = WORD_RE.exec(text);
    while (match !== null) {
      word = match[0];
      url = emoteMap[word];
      if (url) {
        nodes.push(document.createTextNode(text.slice(cursor, match.index)));
        img = document.createElement('img');
        img.className = 'emote third-party-emote';
        img.alt = word;
        img.src = url;
        nodes.push(img);
        cursor = match.index + word.length;
      }
      match = WORD_RE.exec(text);
    }
    nodes.push(document.createTextNode(text.slice(cursor)));
    return nodes.length > 0 ? nodes : [document.createTextNode(text)];
  }

  global.streamtoolEmotes = {
    load: loadThirdPartyEmotes,
    render: renderTextWithEmotes,
  };
})(window);
