(() => {
  var REFRESH_MS = 15000;
  var TUNA_MS = 5000;

  var card = document.getElementById('card');
  var art = document.getElementById('art');
  var cover = document.getElementById('cover');
  var title = document.getElementById('title');
  var artist = document.getElementById('artist');
  var album = document.getElementById('album');
  var options = { showCover: true, showAlbum: false, tunaUrl: '' };
  var track = null;
  var tunaTimer = null;

  function render() {
    card.hidden = !track?.title;
    if (card.hidden) {
      cover.removeAttribute('src');
      return;
    }
    title.textContent = String(track.title).slice(0, 200);
    artist.textContent = String(track.artist || '').slice(0, 200);
    album.textContent = options.showAlbum ? String(track.album || '').slice(0, 200) : '';
    art.hidden = !options.showCover;
    var url = String(track.coverUrl || '');
    if (!/^(https?:\/\/|\/now-playing\/)/.test(url)) url = '';
    if (cover.getAttribute('src') !== url) {
      cover.hidden = true;
      if (url) cover.src = url;
      else cover.removeAttribute('src');
    }
  }

  // The drawn record shows until the picture has really loaded.
  cover.addEventListener('load', () => {
    cover.hidden = false;
  });
  cover.addEventListener('error', () => {
    cover.hidden = true;
  });

  function refresh() {
    fetch('/now-playing/track')
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (!body) return;
        track = body.track;
        render();
      })
      .catch(() => {});
  }

  // Tuna only listens on the streaming PC, so this page (inside OBS) fetches it and passes it on.
  function relayTuna() {
    fetch(options.tunaUrl, { signal: AbortSignal.timeout(TUNA_MS - 500) })
      .then((res) => res.json())
      .then((body) =>
        fetch(`/now-playing/track${window.location.search}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ data: body.data || body }),
        }),
      )
      .catch(() => {}); // Tuna closed: the server lets the track expire
  }

  streamtool.settings((s) => {
    Object.assign(options, s);
    document.documentElement.style.setProperty('--accent', s.accent);
    document.body.className = s.position;
    clearInterval(tunaTimer);
    if (/^https?:\/\//.test(options.tunaUrl || '')) {
      tunaTimer = setInterval(relayTuna, TUNA_MS);
    }
    render();
  });

  streamtool.on('now-playing.update', (event) => {
    track = event.data?.track || null;
    render();
  });

  refresh();
  setInterval(refresh, REFRESH_MS);
})();
