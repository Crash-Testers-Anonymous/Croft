/** Finding emotes in a chat message and counting combos. Loaded before script.js; unit tested. */
((global) => {
  var KICK_RE = /\[emote:(\d+):([^\]\s]+)\]/g;
  var EMOJI_RE = /\p{Extended_Pictographic}/u;
  var segmenter = new Intl.Segmenter();

  var twitchUrl = (id) =>
    `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(id)}/default/dark/3.0`;

  /**
   * [{ name, url }] in the order found, url null for emoji. `thirdParty` maps 7TV/BTTV/FFZ
   * words to image urls. Twitch gives positions in code points, Kick inline tags.
   */
  function emotesIn(data, thirdParty = {}) {
    var text = String(data?.rawText || data?.text || data?.message || '');
    var chars = Array.from(text);
    var found = [];
    Object.entries(data?.emoteOffsets || {}).forEach(([id, positions]) => {
      (positions || []).forEach((position) => {
        var [start, end] = String(position).split('-').map(Number);
        var name = chars.slice(start, end + 1).join('');
        found.push({ name: name || id, url: twitchUrl(id) });
      });
    });
    var rest = text.replace(KICK_RE, (_all, id, name) => {
      found.push({ name, url: `https://files.kick.com/emotes/${id}/fullsize` });
      return ' ';
    });
    var taken = new Set(found.map((e) => e.name));
    rest.split(/\s+/).forEach((word) => {
      if (Object.hasOwn(thirdParty, word) && !taken.has(word)) {
        found.push({ name: word, url: thirdParty[word] });
      }
    });
    for (const { segment } of segmenter.segment(rest)) {
      if (EMOJI_RE.test(segment)) found.push({ name: segment, url: null });
    }
    return found;
  }

  /**
   * Counts messages using the same emote, each message once. A combo closes after `windowMs`
   * without it. add() returns the combos at or above the threshold that this message raised.
   */
  function createCombo(now = () => Date.now()) {
    var open = new Map(); // name -> { count, last, emote }
    return {
      add(emotes, threshold, windowMs) {
        var t = now();
        open.forEach((c, name) => {
          if (t - c.last > windowMs) open.delete(name);
        });
        var raised = [];
        new Map(emotes.map((e) => [e.name, e])).forEach((emote, name) => {
          var combo = open.get(name) || { count: 0, emote, last: t };
          combo.count += 1;
          combo.last = t;
          open.set(name, combo);
          if (combo.count >= threshold) raised.push({ emote, count: combo.count });
        });
        return raised;
      },
      size: () => open.size,
    };
  }

  global.fxLogic = { emotesIn, createCombo };
})(globalThis);
