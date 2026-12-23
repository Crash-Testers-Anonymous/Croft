/**
 * Plays the TTS/SFX/media queue. Add as a browser source to hear it (OBS allows autoplay); in an
 * ordinary browser tab the autoplay policy blocks the first clip, so a button asks for one click.
 */
(() => {
  var audio = new Audio();
  var unlock = document.getElementById('unlock');
  var currentId = null;
  var query = window.location.search; // carries ?token=
  var base = '/overlays/tts-player';

  function play() {
    audio
      .play()
      .then(() => {
        unlock.hidden = true;
      })
      .catch((err) => {
        if (err.name === 'NotAllowedError') unlock.hidden = false;
        else console.error('tts-player: playback failed', err);
      });
  }

  function apply(current) {
    if (!current) {
      currentId = null;
      audio.pause(); // skipped from the dashboard, or finished
      unlock.hidden = true;
      return;
    }
    if (current.id === currentId) return;
    currentId = current.id;
    var parts = current.media.split('/');
    audio.src = `${base}/media/${parts[0]}/${encodeURIComponent(decodeURIComponent(parts[1]))}${query}`;
    play();
  }

  // Only a clip that really played to the end is acked; if it never plays, the tts service's own
  // timer moves the queue on.
  audio.addEventListener('ended', () => {
    fetch(`${base}/ack${query}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: currentId }),
    }).catch((err) => console.error('tts-player: ack failed', err));
  });

  unlock.addEventListener('click', play);

  streamtool.on('tts.now-playing', (event) => apply(event.data.current));
  streamtool.ready(() => {
    fetch(`${base}/current${query}`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((body) => apply(body.current))
      .catch((err) => console.error('tts-player: could not read the queue', err));
  });
})();
