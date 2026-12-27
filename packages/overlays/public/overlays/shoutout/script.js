/**
 * Shoutout card: picture, name, last game and a Twitch clip. The overlays service sends one at a
 * time and waits for "done". ?clips=0 and ?seconds=20 override the dashboard's settings.
 */
(() => {
  var token = new URLSearchParams(location.search).get('token');
  var settings = { clips: true, seconds: 30, cardSeconds: 8 };
  var card = document.getElementById('card');
  var clipEl = document.getElementById('clip');
  var showing = null; // card id, or true for a test card
  var timer = null;

  function report(id) {
    fetch(`/overlays/shoutout/done${token ? `?token=${encodeURIComponent(token)}` : ''}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id }),
    }).catch((err) => console.warn('[shoutout] could not report done', err));
  }

  function hide() {
    var id = showing;
    showing = null;
    card.classList.add('hidden');
    clipEl.replaceChildren(); // stops the clip
    if (Number.isInteger(id)) report(id);
  }

  function show(data) {
    if (!data || (data.id && data.id === showing)) return;
    clearTimeout(timer);
    showing = data.id || true;
    document.getElementById('name').textContent = String(data.displayName || '').slice(0, 40);
    document.getElementById('game').textContent = data.game
      ? `last seen playing ${String(data.game).slice(0, 80)}`
      : '';

    var avatar = document.getElementById('avatar');
    if (data.avatarUrl && /^https:/.test(data.avatarUrl)) {
      const img = document.createElement('img');
      img.src = data.avatarUrl;
      img.alt = '';
      avatar.replaceChildren(img);
    } else {
      avatar.textContent = String(data.displayName || '?')
        .charAt(0)
        .toUpperCase();
    }

    var seconds = settings.cardSeconds;
    clipEl.replaceChildren();
    if (settings.clips && data.clip?.embedUrl) {
      const iframe = document.createElement('iframe');
      // Twitch's player needs the hostname it is embedded on.
      iframe.src = `${data.clip.embedUrl}&parent=${encodeURIComponent(location.hostname)}&autoplay=true&muted=false`;
      iframe.allow = 'autoplay';
      clipEl.appendChild(iframe);
      // The player reports no "ended" event, so go by the clip's length plus loading time.
      seconds = Math.min(Number(data.clip.seconds) || settings.seconds, settings.seconds) + 2;
    }
    // The service writes a card off after its own length, so a URL override can only shorten.
    if (data.seconds) seconds = Math.min(seconds, data.seconds);
    card.classList.remove('hidden');
    timer = setTimeout(hide, seconds * 1000);
  }

  // Settings arrive on every (re)connect: also pick up a card that started while we were away.
  streamtool.settings((s) => {
    settings = s;
    fetch('/overlays/shoutout/current')
      .then((res) => res.json())
      .then((body) => show(body.card))
      .catch((err) => console.warn('[shoutout] could not load the current card', err));
  });
  streamtool.on('shoutout.show', (event) => show(event.data?.card));
})();
