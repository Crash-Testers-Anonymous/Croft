/**
 * highlight — one chat message or question, large. Core says what to show; this page also hears
 * moderation itself, so a deleted or timed-out message leaves the screen at once.
 */
(() => {
  var stage = document.getElementById('stage');
  var params = new URLSearchParams(window.location.search);
  var current = null;
  var changes = 0; // a snapshot that was overtaken by a live push is ignored

  function show(highlight) {
    current = highlight;
    stage.textContent = '';
    if (!highlight) return;
    const card = document.createElement('div');
    card.className = 'card';
    const head = document.createElement('div');
    head.className = 'head';
    const kind = document.createElement('span');
    kind.className = 'kind';
    kind.textContent = highlight.kind === 'question' ? 'Question' : highlight.platform || '';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = highlight.name || '';
    const text = document.createElement('div');
    text.className = 'text';
    text.textContent = highlight.text || '';
    head.append(kind, name);
    card.append(head, text);
    stage.appendChild(card);
  }

  function live(highlight) {
    changes++;
    show(highlight);
  }

  function load() {
    const before = changes;
    fetch(`/overlays/highlight/snapshot${window.location.search}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (body && before === changes) show(body.highlight);
      })
      .catch(() => {});
  }

  streamtool.on('highlight.show', (event) => live(event.data));
  streamtool.on('highlight.hide', () => live(null));
  streamtool.on('message.delete', (event) => {
    const id = event.data.messageId || event.data.deletedMessageId;
    if (current && current.platform === event.platform && id && current.messageId === id)
      live(null);
  });
  ['ban', 'timeout'].forEach((type) => {
    streamtool.on(type, (event) => {
      if (current?.platform === event.platform && current.userId === event.source?.userId) {
        live(null);
      }
    });
  });
  streamtool.on('chat.clear', (event) => {
    if (current?.platform === event.platform) live(null);
  });

  // Settings arrive on every (re)connect, so this also catches up after a dropped connection.
  streamtool.settings((s) => {
    document.documentElement.style.setProperty('--accent', s.colour || streamtool.theme.primary);
    document.body.dataset.position = params.get('position') || s.position || 'bottom';
    load();
  });
})();
