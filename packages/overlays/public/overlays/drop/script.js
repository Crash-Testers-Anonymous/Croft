/**
 * Parachute drop and plinko. Core has already decided where each one ends and what it is worth;
 * this animates a path that ends exactly there.
 *   drop.start { kind: 'parachute'|'plinko', user, picture: { url?, word? }, seed, score, best,
 *                start, landing, target | path, slot, multipliers }
 * Settings (dashboard Overlays page, URL overrides): sound, best (today's best), scale (0.5-1.5,
 * the plinko board). URL only:
 * ?channel=<login>&twitchUserId=<id> load that channel's third-party emotes (as chat-box does).
 */
(() => {
  var params = new URLSearchParams(location.search);
  var sky = document.getElementById('sky');
  var targetEl = document.getElementById('target');
  var board = document.getElementById('board');
  var bestEl = document.getElementById('best');
  var soundOn = true;
  var showBest = true;
  var lastBest = null;
  var MAX_FALLING = 8;
  var MAX_WAITING = 40; // a chat-wide spam keeps the newest, never an endless backlog
  var FALL_MS = 6000;
  var ROW_MS = 380;
  var LINGER_MS = 2500;

  var falling = 0;
  var waiting = [];
  var plinkoQueue = [];
  var plinkoBusy = false;
  var audio = null;

  streamtool.settings((settings) => {
    soundOn = settings.sound !== false;
    showBest = settings.best !== false;
    if (settings.scale >= 0.5 && settings.scale <= 1.5)
      board.style.setProperty('--scale', String(settings.scale));
    setBest(lastBest);
  });
  var emotes = {}; // word -> url, from 7TV / BTTV / FFZ
  window.streamtoolEmotes
    ?.load({ channelLogin: params.get('channel'), twitchUserId: params.get('twitchUserId') })
    .then((map) => {
      emotes = map;
    });

  var sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  function el(className, parent, text) {
    var node = document.createElement('div');
    node.className = className;
    if (text !== undefined) node.textContent = text;
    parent.appendChild(node);
    return node;
  }

  function tone(freq, length) {
    if (!soundOn || !window.AudioContext) return;
    audio = audio || new AudioContext();
    var osc = audio.createOscillator();
    var gain = audio.createGain();
    osc.type = 'triangle';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.12, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + length);
    osc.connect(gain).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + length);
  }

  /** The emote typed with the command, else the viewer's picture, else their initial. */
  function cargo(parent, data) {
    var box = el('cargo', parent);
    var word = data.picture?.word;
    if (word && /\p{Extended_Pictographic}/u.test(word)) {
      box.textContent = word;
      return;
    }
    var initial = [...String(data.user)][0] || '?';
    var url = (word && Object.hasOwn(emotes, word) && emotes[word]) || data.picture?.url;
    if (!url) {
      box.textContent = initial;
      return;
    }
    var img = document.createElement('img');
    img.alt = '';
    img.onerror = () => {
      box.textContent = initial;
    };
    img.src = url;
    box.appendChild(img);
  }

  function announce(who, data) {
    who.textContent = `${data.user} +${data.score}${data.best ? ' · best today!' : ''}`;
    who.classList.add('scored');
    tone(data.score > 0 ? 880 : 220, 0.4);
    if (data.best) setBest({ user: data.user, score: data.score });
  }

  function setBest(best) {
    lastBest = best;
    bestEl.classList.toggle('hidden', !showBest || !best);
    if (best) bestEl.textContent = `Today's best: ${best.user} — ${best.score}`;
  }

  function parachute(data) {
    falling++;
    targetEl.style.left = `${data.target * 100}%`;
    targetEl.classList.remove('hidden');
    var node = el('drop', sky);
    el('chute', node);
    el('lines', node);
    cargo(node, data);
    var who = el('who', node, data.user);
    var began = null;
    var phase = (data.seed % 628) / 100; // only the sway, never the landing, comes from here

    function frame(now) {
      if (began === null) began = now;
      var t = Math.min(1, (now - began) / FALL_MS);
      var ease = t * t * (3 - 2 * t);
      var sway = Math.sin(t * 11 + phase) * 0.05 * (1 - t);
      var x = (data.start + (data.landing - data.start) * ease + sway) * window.innerWidth;
      var y = -200 + (window.innerHeight - 30 - node.offsetHeight + 200) * t;
      node.style.transform = `translate(${x - 65}px, ${y}px)`;
      if (t < 1) return requestAnimationFrame(frame);
      node.classList.add('landed');
      announce(who, data);
      setTimeout(() => {
        node.remove();
        falling--;
        if (waiting.length > 0) parachute(waiting.shift());
        else if (falling === 0) targetEl.classList.add('hidden');
      }, LINGER_MS);
    }
    requestAnimationFrame(frame);
  }

  async function playPlinko() {
    if (plinkoBusy) return;
    plinkoBusy = true;
    while (plinkoQueue.length > 0) {
      const data = plinkoQueue.shift();
      const rows = data.path.length;
      const width = 540 / (rows + 1);
      const rowHeight = 470 / rows;
      board.textContent = '';
      for (let row = 0; row < rows; row++) {
        for (let i = 0; i <= row; i++) {
          const peg = el('peg', board);
          peg.style.left = `${280 + (i - row / 2) * width}px`;
          peg.style.top = `${90 + row * rowHeight}px`;
        }
      }
      const slots = data.multipliers.map((m, i) => {
        const slot = el('slot', board, `×${m}`);
        slot.style.left = `${10 + i * width + 2}px`;
        slot.style.width = `${width - 4}px`;
        return slot;
      });
      const token = el('ball-token', board);
      cargo(token, data);
      const who = el('who', token, data.user);
      board.classList.remove('hidden');

      let rights = 0;
      const moveTo = (row, y) => {
        token.style.transform = `translate(${280 + (rights - row / 2) * width - 23}px, ${y}px)`;
      };
      moveTo(0, 20);
      await sleep(300);
      token.style.transition = `transform ${ROW_MS}ms cubic-bezier(0.4, -0.3, 0.7, 1)`;
      for (let row = 0; row < rows; row++) {
        moveTo(row, 90 + row * rowHeight - 48);
        await sleep(ROW_MS);
        tone(500 + row * 60, 0.08);
        if (data.path[row]) rights++;
      }
      moveTo(rows, 564 - 46);
      await sleep(ROW_MS);
      slots[rights].classList.add('hit');
      announce(who, data);
      await sleep(LINGER_MS);
    }
    board.classList.add('hidden');
    board.textContent = '';
    plinkoBusy = false;
  }

  function start(data) {
    if (data.kind === 'plinko') {
      if (!Array.isArray(data.path) || !Array.isArray(data.multipliers)) return;
      plinkoQueue.push(data);
      plinkoQueue.splice(0, plinkoQueue.length - MAX_WAITING);
      playPlinko();
    } else if (falling < MAX_FALLING) {
      parachute(data);
    } else {
      waiting.push(data);
      waiting.splice(0, waiting.length - MAX_WAITING);
    }
  }

  function refresh() {
    fetch('/overlays/drop/state')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((body) => {
        if (falling === 0 && !plinkoBusy) setBest(body.best);
      })
      .catch((err) => console.error('drop: could not read the state', err));
  }

  streamtool.on('drop.start', (event) => start(event.data));
  streamtool.ready(refresh);
  setInterval(refresh, 30000);
})();
