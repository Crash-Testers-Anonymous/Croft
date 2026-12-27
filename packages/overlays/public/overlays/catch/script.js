/**
 * Catching game. Core decides everything; this only shows it.
 *   catch.spawn { spawnId, pokemon: { id, name }, expiresAt | seconds }
 *   catch.throw { spawnId, user, ball, caught }
 *   catch.flee  { spawnId }
 * Settings (dashboard Overlays page, URL overrides): x (0-100 position), scale (0.5-2), sound
 */
(() => {
  var stage = document.getElementById('stage');
  var banner = document.getElementById('banner');
  var wild = document.getElementById('wild');
  var sprite = document.getElementById('sprite');
  var ball = document.getElementById('ball');
  var thrower = document.getElementById('thrower');
  var bar = document.getElementById('bar');
  var soundOn = true;
  var MAX_QUEUE = 6; // a burst of throws never builds an endless replay
  var STATE_POLL_MS = 15000; // picks up anything missed while reconnecting

  streamtool.settings((settings) => {
    soundOn = settings.sound !== false;
    if (settings.x > 0 && settings.x < 100) stage.style.setProperty('--x', `${settings.x}%`);
    if (settings.scale >= 0.5 && settings.scale <= 2)
      stage.style.setProperty('--scale', String(settings.scale));
  });

  var current = null; // { spawnId, name, endsAt, total }
  var queue = [];
  var busy = false;
  var pending = null; // a Pokemon that appeared while a throw was still playing
  var hideTimer = null;
  var audio = null;

  var sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function tone(freq, start, length) {
    if (!soundOn || !window.AudioContext) return;
    audio = audio || new AudioContext();
    var osc = audio.createOscillator();
    var gain = audio.createGain();
    var t = audio.currentTime + start;
    osc.type = 'square';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.08, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + length);
    osc.connect(gain).connect(audio.destination);
    osc.start(t);
    osc.stop(t + length);
  }
  var tune = (notes) => {
    for (let i = 0; i < notes.length; i++) tone(notes[i], i * 0.11, 0.18);
  };

  function hide() {
    current = null;
    stage.classList.add('away');
  }

  function spawn(data) {
    if (!data?.pokemon || (current && current.spawnId === data.spawnId)) return;
    if (busy) {
      pending = data;
      return;
    }
    clearTimeout(hideTimer);
    queue = queue.filter((t) => t.spawnId === data.spawnId);
    var total = data.expiresAt
      ? new Date(data.expiresAt).getTime() - Date.now()
      : (data.seconds || 20) * 1000;
    if (total <= 0) return;
    current = {
      spawnId: data.spawnId,
      name: String(data.pokemon.name),
      endsAt: Date.now() + total,
      total,
    };
    sprite.src = `/overlays/pokeball/sprite/${Number(data.pokemon.id)}`;
    wild.className = 'wild';
    ball.className = 'ball';
    thrower.textContent = '';
    banner.textContent = `A wild ${current.name} appeared! !catch`;
    stage.classList.remove('away');
    tune([523, 659, 784]);
  }

  function flee() {
    if (!current) return;
    banner.textContent = `${current.name} fled…`;
    wild.className = 'wild gone';
    tune([392, 294]);
    current = null;
    hideTimer = setTimeout(hide, 2500);
  }

  async function playThrows() {
    if (busy) return;
    busy = true;
    while (queue.length > 0 || pending) {
      if (pending && (queue.length === 0 || queue[0].spawnId === pending.spawnId)) {
        const next = pending;
        pending = null;
        if (!current) await sleep(1500); // leave the last result readable
        busy = false;
        spawn(next);
        busy = true;
        continue;
      }
      const t = queue.shift();
      if (!current || current.spawnId !== t.spawnId) continue;
      thrower.textContent = `${t.user} throws!`;
      ball.className = `ball ${['great', 'ultra'].includes(t.ball) ? t.ball : 'poke'}`;
      void ball.offsetWidth; // restart the animation
      ball.classList.add('fly');
      tune([440]);
      await sleep(700);
      wild.classList.add('inside');
      ball.classList.remove('fly');
      ball.classList.add('shake');
      await sleep(1500);
      ball.classList.remove('shake');
      if (t.caught) {
        ball.classList.add('won');
        banner.textContent = `${t.user} caught ${current.name}!`;
        thrower.textContent = '';
        tune([523, 659, 784, 1047]);
        current = null;
        queue = queue.filter((q) => q.spawnId !== t.spawnId);
        hideTimer = setTimeout(hide, 4000);
      } else {
        ball.className = 'ball';
        wild.classList.remove('inside');
        thrower.textContent = `${t.user}: it broke free!`;
        tune([330, 262]);
        await sleep(600);
      }
    }
    busy = false;
  }

  function refresh() {
    fetch('/overlays/catch/state')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((body) => {
        if (body.spawn) spawn(body.spawn);
        else if (current && current.spawnId > 0 && !busy) hide();
      })
      .catch((err) => console.error('catch: could not read the state', err));
  }

  setInterval(() => {
    if (!current) return;
    var left = current.endsAt - Date.now();
    bar.style.transform = `scaleX(${Math.max(0, left / current.total)})`;
    if (left <= 0 && !busy) flee();
  }, 200);

  streamtool.on('catch.spawn', (event) => spawn(event.data));
  streamtool.on('catch.flee', (event) => {
    if (current && current.spawnId === event.data.spawnId) flee();
  });
  streamtool.on('catch.throw', (event) => {
    if (queue.length < MAX_QUEUE || event.data.caught) queue.push(event.data);
    playThrows();
  });
  streamtool.ready(refresh);
  setInterval(refresh, STATE_POLL_MS);
})();
