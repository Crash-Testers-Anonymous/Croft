(() => {
  var RING = 326.7;
  var card = document.getElementById('card');
  var arc = document.getElementById('arc');
  var clock = document.getElementById('clock');
  var title = document.getElementById('title');
  var subtitle = document.getElementById('subtitle');
  var settings = { title: 'Ad break', subtitle: 'Back in a moment', showWarning: false };
  var timer = null;
  var total = 0;
  var endsAt = 0;
  var warning = false;
  var audio = null;

  function format(seconds) {
    var s = seconds % 60;
    return `${Math.floor(seconds / 60)}:${s < 10 ? '0' : ''}${s}`;
  }

  function paint() {
    title.textContent = warning ? 'Ads coming up' : settings.title;
    subtitle.textContent = warning ? 'Grab a snack' : settings.subtitle;
  }

  function hide() {
    clearInterval(timer);
    timer = null;
    card.classList.add('hidden');
  }

  // Two short synthesised notes; no audio files.
  function chime() {
    if (!settings.chime) return;
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    audio = audio || new Ctx();
    [660, 990].forEach((frequency, i) => {
      var osc = audio.createOscillator();
      var gain = audio.createGain();
      var at = audio.currentTime + i * 0.18;
      osc.frequency.value = frequency;
      gain.gain.setValueAtTime(0.2, at);
      gain.gain.exponentialRampToValueAtTime(0.001, at + 0.4);
      osc.connect(gain).connect(audio.destination);
      osc.start(at);
      osc.stop(at + 0.4);
    });
  }

  function tick() {
    var left = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    clock.textContent = format(left);
    arc.style.strokeDashoffset = String(RING * (1 - Math.min(1, left / total)));
    if (left <= 0) {
      if (!warning) chime();
      hide();
    }
  }

  function count(secondsLeft, duration, isWarning) {
    clearInterval(timer);
    warning = isWarning;
    total = duration;
    endsAt = Date.now() + secondsLeft * 1000;
    paint();
    card.classList.remove('hidden');
    timer = setInterval(tick, 250);
    tick();
  }

  streamtool.on('ad.begin', (event) => {
    var seconds = Number(event.data?.durationSeconds);
    if (seconds > 0) count(seconds, seconds, false);
  });

  streamtool.on('ad.warning', (event) => {
    var seconds = Number(event.data?.seconds);
    if (settings.showWarning && seconds > 0) count(seconds, seconds, true);
  });

  // The countdown hides itself; this covers a break Twitch cut short.
  streamtool.on('ad.end', () => {
    if (timer && !warning) {
      chime();
      hide();
    }
  });

  // Also runs on every reconnect, so a reload in the middle of a break picks it up.
  streamtool.settings((next) => {
    settings = next;
    paint();
    fetch('/overlays/ad-break/state')
      .then((res) => res.json())
      .then((state) => {
        if (state.ad && !timer) count(state.ad.secondsLeft, state.ad.durationSeconds, false);
      })
      .catch(() => {});
  });
})();
