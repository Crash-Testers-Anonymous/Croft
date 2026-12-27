(() => {
  var captions = document.getElementById('captions');
  var chat = document.getElementById('chat');
  var options = {
    seconds: 8,
    lines: 2,
    showOriginal: true,
    showChat: true,
  };

  streamtool.settings((s) => {
    Object.assign(options, s);
    var root = document.documentElement.style;
    root.setProperty('--size', `${s.fontSize}px`);
    root.setProperty('--text', s.colour);
    root.setProperty('--second', s.translationColour);
    document.body.classList.toggle('top', s.position === 'top');
    document.body.classList.toggle('plain', !s.background);
  });

  function span(className, text) {
    var el = document.createElement('div');
    if (className) el.className = className;
    el.textContent = String(text).slice(0, 500);
    return el;
  }

  // Lines are bounded in number and each removes itself, so nothing piles up over a long stream.
  function show(stack, line, limit) {
    stack.appendChild(line);
    while (stack.children.length > limit) stack.firstElementChild.remove();
    setTimeout(() => line.remove(), options.seconds * 1000);
  }

  streamtool.on('captions.line', (event) => {
    var data = event.data || {};
    var shown;
    if (!data.text) return;
    // The translation arrives after the line it belongs to, if that line is still on screen.
    if (data.update) {
      shown = Array.from(captions.children).find((el) => el.dataset.id === data.id);
      if (!shown || !data.translation) return;
      if (!options.showOriginal) shown.replaceChildren();
      shown.appendChild(span('second', data.translation));
      return;
    }
    var line = document.createElement('div');
    line.dataset.id = data.id || '';
    line.className = 'line';
    line.appendChild(span('', data.text));
    show(captions, line, options.lines);
  });

  streamtool.on('captions.chat', (event) => {
    var data = event.data || {};
    if (!options.showChat || !data.translation) return;
    var line = document.createElement('div');
    line.className = 'line';
    line.dataset.userId = `${data.platform}:${data.userId}`;
    line.dataset.messageId = data.messageId || '';
    var who = document.createElement('span');
    who.className = 'who';
    who.textContent = `${String(data.name || '').slice(0, 50)}:`;
    line.appendChild(who);
    line.appendChild(document.createTextNode(String(data.translation).slice(0, 300)));
    show(chat, line, options.lines);
  });

  // A moderator removing a message or a viewer also removes its translation.
  function remove(matches) {
    Array.from(chat.children).forEach((line) => {
      if (matches(line.dataset)) line.remove();
    });
  }

  function removeUser(event) {
    var userId = event.data?.userId || event.source?.userId;
    remove((d) => d.userId === `${event.platform}:${userId}`);
  }

  streamtool.on('ban', removeUser);
  streamtool.on('timeout', removeUser);
  streamtool.on('message.delete', (event) => {
    var id = event.data?.messageId || event.data?.deletedMessageId; // Twitch, YouTube
    if (id) remove((d) => d.messageId === String(id));
  });
  streamtool.on('chat.clear', (event) => {
    remove((d) => d.userId.startsWith(`${event.platform}:`));
  });
})();
