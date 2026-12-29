/** Starting soon, BRB and ending screens. */
(() => {
  var titleEl = document.getElementById('title');
  var clockEl = document.getElementById('clock');
  var socialEl = document.getElementById('social');
  var eventsEl = document.getElementById('events');
  var chatEl = document.getElementById('chat');
  var backgroundEl = document.getElementById('background');
  var logoEl = document.getElementById('logo');

  var MAX_CHAT = 14;
  var settings = null;
  var endsAt = null; // on this browser's clock
  var supporters = null;
  var linkIndex = 0;
  var rotateTimer = null;
  var reload = null;
  var previewTimer = null;

  /** The host's own (a custom overlay, a video or a picture), else the plain one in style.css. */
  function background(on) {
    var page = /^[a-z0-9_-]+$/i.test(settings.backgroundOverlay || '')
      ? `/overlays/user/${settings.backgroundOverlay}${location.search}`
      : '';
    var own = on ? page || settings.backgroundVideo || settings.backgroundImage || '' : '';
    backgroundEl.className = on && !own ? 'plain' : '';
    if (backgroundEl.dataset.own === own) return;
    backgroundEl.dataset.own = own;
    backgroundEl.replaceChildren();
    if (!own) return;
    var el = document.createElement(
      own === page ? 'iframe' : own === settings.backgroundVideo ? 'video' : 'img',
    );
    if (el.tagName === 'VIDEO') {
      el.muted = true;
      el.loop = true;
      el.autoplay = true;
    }
    el.src = own;
    backgroundEl.appendChild(el);
  }

  function tick() {
    var left = endsAt ? Math.ceil((endsAt - Date.now()) / 1000) : 0;
    clockEl.hidden = !endsAt;
    if (!endsAt) return;
    var s = Math.max(left, 0);
    var pad = (n) => String(n).padStart(2, '0');
    var h = Math.floor(s / 3600);
    var mmss = `${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
    clockEl.textContent = h ? `${h}:${mmss}` : mmss;
  }

  function showLink() {
    var links = (settings.socialLinks || []).filter(Boolean);
    socialEl.hidden = !links.length;
    if (!links.length) return;
    linkIndex %= links.length;
    socialEl.textContent = String(links[linkIndex]).slice(0, 80);
    socialEl.classList.remove('swap');
    void socialEl.offsetWidth; // restarts the animation
    socialEl.classList.add('swap');
  }

  function renderEvents() {
    eventsEl.hidden = !settings?.showEvents;
    if (!supporters) return;
    eventsEl.replaceChildren(
      ...supporters.recent.slice(0, 8).map((entry) => {
        var li = document.createElement('li');
        var name = document.createElement('b');
        var what = window.describeSupport(entry, supporters.unit);
        name.textContent = entry.name;
        li.append(name, `${what.icon} ${what.text}`);
        return li;
      }),
    );
  }

  function render() {
    titleEl.textContent = settings[`${settings.screen}Title`] || '';
    background(settings.showBackground);
    logoEl.hidden = !settings.logo;
    if (settings.logo) logoEl.src = settings.logo;
    chatEl.hidden = !settings.showChat;
    renderEvents();
    showLink();
    clearInterval(rotateTimer);
    rotateTimer = setInterval(
      () => {
        linkIndex += 1;
        showLink();
      },
      Math.max(2, settings.rotateSeconds || 8) * 1000,
    );
  }

  function loadCountdown() {
    fetch('/overlays/countdown')
      .then((res) => (res.ok ? res.json() : null))
      .then((state) => {
        if (state) setCountdown(state);
      })
      .catch(() => {});
  }

  function setCountdown(state) {
    endsAt = state.endsAt
      ? Date.now() + (Date.parse(state.endsAt) - Date.parse(state.serverNow))
      : null;
    tick();
  }

  function loadSupporters() {
    fetch('/overlays/supporters')
      .then((res) => (res.ok ? res.json() : null))
      .then((next) => {
        if (!next) return;
        supporters = next;
        renderEvents();
      })
      .catch(() => {});
  }

  function removeChat(match) {
    for (const li of [...chatEl.children]) if (match(li.dataset)) li.remove();
  }

  streamtool.on('chat.message', (event) => {
    var data = event.data || {};
    if (typeof data.text !== 'string' || !data.text) return;
    var li = document.createElement('li');
    var name = document.createElement('b');
    name.textContent = String(event.source.displayName).slice(0, 40);
    li.append(name, data.text.slice(0, 300));
    li.dataset.message = data.messageId || '';
    li.dataset.user = `${event.platform}:${event.source.userId}`;
    chatEl.appendChild(li);
    while (chatEl.children.length > MAX_CHAT) chatEl.firstChild.remove();
  });

  for (const type of ['message.delete', 'moderation.flag']) {
    streamtool.on(type, (event) => {
      var id = event.data?.messageId;
      if (id) removeChat((d) => d.message === String(id));
    });
  }
  for (const type of ['ban', 'timeout']) {
    streamtool.on(type, (event) => {
      var user = `${event.platform}:${event.source.userId}`;
      removeChat((d) => d.user === user);
    });
  }
  streamtool.on('chat.clear', (event) => {
    removeChat((d) => d.user.startsWith(`${event.platform}:`));
  });

  streamtool.on('countdown.update', (event) => {
    clearTimeout(previewTimer);
    if (event.data.preview) {
      endsAt = Date.now() + event.data.remainingMs;
      supporters = event.data.supporters;
      renderEvents();
      tick();
      previewTimer = setTimeout(() => {
        loadCountdown();
        loadSupporters();
      }, 8000);
    } else {
      setCountdown(event.data);
    }
  });

  streamtool.on('supporters.update', () => {
    clearTimeout(reload);
    reload = setTimeout(loadSupporters, 500);
  });

  // fires on every (re)connect, so a restart of the server is caught up with
  streamtool.settings((s) => {
    settings = s;
    render();
    loadCountdown();
    loadSupporters();
  });

  setInterval(tick, 250);
})();
