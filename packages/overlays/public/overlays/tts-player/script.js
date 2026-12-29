/**
 * Plays the TTS/SFX/media queue. Add as a browser source to hear it (OBS allows autoplay); in an
 * ordinary browser tab the autoplay policy blocks the first clip, so a button asks for one click.
 */
(() => {
  var audio = new Audio();
  var unlock = document.getElementById('unlock');
  var line = document.getElementById('line');
  var showText = true;
  var testTimer = null;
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

  function say(text) {
    clearTimeout(testTimer);
    line.textContent = text || '';
    line.hidden = !text || !showText;
  }

  /** The dashboard's test button: the words, and a short tone to hear that sound works. */
  function test(text) {
    say(text);
    testTimer = setTimeout(() => say(''), 5000);
    var ctx = new AudioContext();
    var tone = ctx.createOscillator();
    var volume = ctx.createGain();
    volume.gain.setValueAtTime(0.2, ctx.currentTime);
    volume.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
    tone.frequency.value = 660;
    tone.connect(volume).connect(ctx.destination);
    tone.onended = () => ctx.close();
    tone.start();
    tone.stop(ctx.currentTime + 0.6);
  }

  function apply(current) {
    if (!current) {
      say('');
      currentId = null;
      audio.pause(); // skipped from the dashboard, or finished
      unlock.hidden = true;
      return;
    }
    if (current.id === currentId) return;
    currentId = current.id;
    say(current.text);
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

  streamtool.settings((s) => {
    showText = s.showText !== false;
    document.body.className = s.position === 'top' ? 'top' : '';
    if (!showText) line.hidden = true;
  });
  streamtool.on('tts.now-playing', (event) => apply(event.data.current));
  streamtool.on('tts.test', (event) => test(event.data.text));
  streamtool.ready(() => {
    fetch(`${base}/current${query}`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((body) => apply(body.current))
      .catch((err) => console.error('tts-player: could not read the queue', err));
  });
})();
