(() => {
  var MAX_VISIBLE = 40;
  var FADE_AFTER_MS = 25000;
  var container = document.getElementById('messages');

  function escapeHtml(text) {
    var div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  /** Twitch chat carries { [emoteId]: ["start-end", ...] } offsets into the raw text. */
  function renderTwitchText(text, emoteOffsets) {
    var ranges = [];
    Object.keys(emoteOffsets || {}).forEach((emoteId) => {
      (emoteOffsets[emoteId] || []).forEach((range) => {
        var parts = range.split('-');
        var start = Number(parts[0]);
        var end = Number(parts[1]);
        if (!Number.isNaN(start) && !Number.isNaN(end))
          ranges.push({ start: start, end: end, emoteId: emoteId });
      });
    });
    if (ranges.length === 0) return escapeHtml(text);

    ranges.sort((a, b) => a.start - b.start);

    var html = '';
    var cursor = 0;
    ranges.forEach((r) => {
      if (r.start < cursor) return; // overlapping/out-of-order, skip defensively
      html += escapeHtml(text.slice(cursor, r.start));
      html +=
        '<img class="emote" src="https://static-cdn.jtvnw.net/emoticons/v2/' +
        r.emoteId +
        '/default/dark/3.0" alt="" />';
      cursor = r.end + 1;
    });
    html += escapeHtml(text.slice(cursor));
    return html;
  }

  function messageText(event) {
    if (event.type === 'chat.command') {
      return `!${event.data.command || ''} ${(event.data.args || []).join(' ')}`;
    }
    var text = event.data.text || event.data.message || '';
    if (event.platform === 'twitch' && event.data.emoteOffsets) {
      return renderTwitchText(text, event.data.emoteOffsets);
    }
    return escapeHtml(text);
  }

  function addMessage(event) {
    var name = event.source?.displayName || 'unknown';
    var el = document.createElement('div');
    el.className = 'message';

    var avatarHtml = event.source?.avatarUrl
      ? `<img class="avatar" src="${event.source.avatarUrl}" alt="" />`
      : '';

    el.innerHTML =
      avatarHtml +
      '<span><span class="name">' +
      escapeHtml(name) +
      ':</span>' +
      messageText(event) +
      '</span>';

    container.appendChild(el);

    while (container.children.length > MAX_VISIBLE) {
      container.removeChild(container.firstChild);
    }

    setTimeout(() => {
      el.classList.add('fading');
      setTimeout(() => {
        if (el.parentNode) el.parentNode.removeChild(el);
      }, 1000);
    }, FADE_AFTER_MS);
  }

  streamtool.on('chat.message', addMessage);
  streamtool.on('chat.command', addMessage);
})();
