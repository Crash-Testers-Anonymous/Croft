/**
 * What the points game overlays share: following a round (pushes, plus a periodic re-read so a
 * reconnect or a missed message never leaves a stale screen), queueing one-off plays, countdowns
 * and synthesised sounds. The server decides every result; nothing here is random in a way that
 * matters. All viewer text goes through textContent.
 */
((global) => {
  var RESYNC_MS = 15_000;
  var MAX_QUEUED_PLAYS = 20;
  var root = document.getElementById('root');
  // Replaced by the overlay's dashboard settings (URL parameters already applied) once they arrive.
  var options = { sound: true, volume: 50, showSeconds: 8 };
  var clockOffset = 0;
  var audio = null;

  global.streamtool.settings((settings) => Object.assign(options, settings));

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  /** notes: [frequency, start offset s, length s, waveform] */
  function tones(notes) {
    if (!options.sound || !options.volume) return;
    try {
      audio = audio || new AudioContext();
      for (const [freq, at, length, type] of notes) {
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        const start = audio.currentTime + at;
        osc.type = type || 'triangle';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime((options.volume / 100) * 0.25, start);
        gain.gain.exponentialRampToValueAtTime(0.001, start + length);
        osc.connect(gain).connect(audio.destination);
        osc.onended = () => gain.disconnect();
        osc.start(start);
        osc.stop(start + length);
      }
    } catch {
      // No audio device: the overlay still works.
    }
  }

  const sounds = {
    start: () =>
      tones([
        [392, 0, 0.12],
        [523, 0.1, 0.12],
        [659, 0.2, 0.2],
      ]),
    tick: () => tones([[900, 0, 0.03, 'square']]),
    hit: () => tones([[140, 0, 0.12, 'sawtooth']]),
    win: () =>
      tones([
        [523, 0, 0.14],
        [659, 0.12, 0.14],
        [784, 0.24, 0.14],
        [1047, 0.36, 0.4],
      ]),
    lose: () =>
      tones([
        [330, 0, 0.2, 'sawtooth'],
        [247, 0.18, 0.4, 'sawtooth'],
      ]),
  };

  const secondsLeft = (endsAt) =>
    endsAt ? Math.max(0, Math.ceil((Date.parse(endsAt) - (Date.now() + clockOffset)) / 1000)) : 0;

  function show() {
    root.classList.remove('hidden');
  }

  function hide() {
    root.classList.add('hidden');
  }

  /**
   * A game with rounds. `render(state, previous)` draws; `clear()` stops any animation.
   * A finished round stays up for showSeconds.
   */
  function round(overlay, handlers) {
    let current = null;
    let currentJson = '';
    let hideTimer = null;
    let doneId = null;

    function drop() {
      current = null;
      currentJson = '';
      hide();
      if (handlers.clear) handlers.clear();
    }

    function apply(state) {
      // A finished round that was already shown and hidden must not come back on a re-read.
      if (state.status !== 'open' && state.roundId === doneId && !current) return;
      const json = JSON.stringify(state);
      if (json === currentJson) return;
      const previous = current && current.roundId === state.roundId ? current : null;
      current = state;
      currentJson = json;
      clearTimeout(hideTimer);
      show();
      handlers.render(state, previous);
      if (state.status !== 'open') {
        doneId = state.roundId;
        hideTimer = setTimeout(
          drop,
          state.status === 'cancelled' ? 2000 : options.showSeconds * 1000,
        );
      }
    }

    async function resync() {
      try {
        const res = await fetch(`/overlays/games/${overlay}/state`, { cache: 'no-store' });
        if (!res.ok) return;
        const body = await res.json();
        clockOffset = Date.parse(body.serverTime) - Date.now();
        if (body.state) apply(body.state);
        else if (current && current.status === 'open') drop();
      } catch {
        // The service is restarting; try again next time.
      }
    }

    setInterval(() => {
      if (current && current.status === 'open' && handlers.second) handlers.second(current);
    }, 250);
    setInterval(resync, RESYNC_MS);
    global.streamtool.on('game.state', (event) => apply(event.data));
    void resync();
  }

  /** A game of one-off plays, shown one after another. `play(data)` returns its animation ms. */
  function plays(play) {
    const queue = [];
    let busy = false;

    function next() {
      const data = queue.shift();
      if (!data) {
        busy = false;
        hide();
        return;
      }
      busy = true;
      show();
      const animation = play(data);
      setTimeout(next, animation + options.showSeconds * 1000);
    }

    global.streamtool.on('game.play', (event) => {
      if (queue.length < MAX_QUEUED_PLAYS) queue.push(event.data);
      if (!busy) next();
    });
  }

  global.Games = { el, sounds, secondsLeft, round, plays };
})(window);
