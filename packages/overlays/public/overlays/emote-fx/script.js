/**
 * Emote effects: !kappagen bursts, a combo counter and confetti / fireworks / hearts. Started by
 * fx.start pushes (action steps fx.kappagen and fx.start); combos come from chat.
 * ?count, ?size, ?seconds, ?comboThreshold, ?combo=0 override the dashboard's settings.
 */
(() => {
  var logic = window.fxLogic;
  var THEME = streamtool.theme;
  var COLOURS = [THEME.primary, THEME.accent, THEME.secondary, '#ffffff', '#00e5ff'];
  var MAX_PARTICLES = 700;
  var MAX_EMOTES = 200;
  var SHAPES = ['★', '♥', '✦', '●'];

  var settings = {
    combo: true,
    comboThreshold: 5,
    comboSeconds: 10,
    count: 60,
    size: 72,
    seconds: 6,
  };
  var thirdParty = {};
  var thirdPartyFor = '';
  var recent = []; // last emotes seen in chat, for a kappagen with none of its own
  var combo = logic.createCombo();
  var comboTimer = null;

  var stage = document.getElementById('stage');
  var comboEl = document.getElementById('combo');
  var canvas = document.getElementById('particles');
  var ctx = canvas.getContext('2d');
  var particles = [];
  var frame = null;
  var emoteCount = 0;

  streamtool.settings((s) => {
    settings = s;
    var key = `${s.channel}|${s.twitchUserId}`;
    if (key === thirdPartyFor) return;
    thirdPartyFor = key;
    window.streamtoolEmotes
      .load({ channelLogin: s.channel, twitchUserId: s.twitchUserId })
      .then((map) => {
        thirdParty = map;
      });
  });

  var random = (min, max) => min + Math.random() * (max - min);
  var pick = (list) => list[Math.floor(Math.random() * list.length)];

  function resize() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  }
  window.addEventListener('resize', resize);
  resize();

  // --- canvas particles; the loop runs only while there is something to draw ---

  function addParticle(p) {
    if (particles.length < MAX_PARTICLES) particles.push(p);
    if (!frame) {
      let last = performance.now();
      const tick = (t) => {
        const dt = Math.min(0.05, (t - last) / 1000);
        last = t;
        draw(dt);
        frame = particles.length ? requestAnimationFrame(tick) : null;
      };
      frame = requestAnimationFrame(tick);
    }
  }

  function draw(dt) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    particles = particles.filter((p) => {
      p.life -= dt;
      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.angle += p.spin * dt;
      if (p.life <= 0 || p.y > canvas.height + 60 || p.y < -200) return false;
      ctx.save();
      ctx.globalAlpha = Math.min(1, p.life);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.angle);
      ctx.fillStyle = p.colour;
      if (p.kind === 'heart') {
        const s = p.size;
        ctx.beginPath();
        ctx.moveTo(0, s * 0.35);
        ctx.bezierCurveTo(-s, -s * 0.35, -s * 0.45, -s, 0, -s * 0.4);
        ctx.bezierCurveTo(s * 0.45, -s, s, -s * 0.35, 0, s * 0.35);
        ctx.fill();
      } else if (p.kind === 'spark') {
        ctx.beginPath();
        ctx.arc(0, 0, p.size, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
      }
      ctx.restore();
      return true;
    });
    if (!particles.length) ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function confetti(seconds) {
    for (let i = 0; i < 280; i++) {
      addParticle({
        kind: 'paper',
        x: random(0, canvas.width),
        y: random(-180, -10),
        vx: random(-90, 90),
        vy: random(80, 320),
        gravity: 110,
        angle: random(0, 6),
        spin: random(-8, 8),
        size: random(10, 20),
        colour: pick(COLOURS),
        life: seconds,
      });
    }
  }

  function burst() {
    var x = random(canvas.width * 0.15, canvas.width * 0.85);
    var y = random(canvas.height * 0.15, canvas.height * 0.55);
    var colour = pick(COLOURS);
    for (let i = 0; i < 90; i++) {
      const angle = random(0, Math.PI * 2);
      const speed = random(60, 420);
      addParticle({
        kind: 'spark',
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        gravity: 160,
        angle: 0,
        spin: 0,
        size: random(2, 5),
        colour,
        life: random(0.9, 1.8),
      });
    }
  }

  function fireworks(seconds) {
    var bursts = Math.min(20, Math.round(seconds * 2));
    for (let i = 0; i < bursts; i++) setTimeout(burst, i * 500);
  }

  function hearts(seconds) {
    for (let i = 0; i < 90; i++) {
      addParticle({
        kind: 'heart',
        x: random(0, canvas.width),
        y: canvas.height + random(0, 50),
        vx: random(-40, 40),
        vy: random(-420, -140),
        gravity: 0,
        angle: random(-0.3, 0.3),
        spin: random(-0.3, 0.3),
        size: random(18, 46),
        colour: pick([THEME.primary, '#ffffff', THEME.secondary]),
        life: seconds,
      });
    }
  }

  // --- emotes (DOM images, so animated ones keep moving) ---

  function emoteNode(emote, size) {
    var el = document.createElement(emote.url ? 'img' : 'span');
    if (emote.url) {
      el.src = emote.url;
      el.alt = '';
      el.style.width = `${size}px`;
      el.style.height = `${size}px`;
      el.onerror = () => el.remove();
    } else {
      el.textContent = emote.name;
      el.style.fontSize = `${size * 0.85}px`;
    }
    return el;
  }

  function kappagen(emotes, seconds) {
    var pool = emotes.length ? emotes : recent;
    if (!pool.length) pool = SHAPES.map((name) => ({ name, url: null }));
    var count = Math.min(settings.count, MAX_EMOTES - emoteCount);
    for (let i = 0; i < count; i++) {
      const el = emoteNode(pick(pool), settings.size * random(0.7, 1.3));
      el.classList.add('burst');
      el.style.color = pick(COLOURS);
      const angle = random(0, Math.PI * 2);
      const distance = random(0.25, 1) * (window.innerWidth / 2);
      el.style.setProperty('--dx', `${Math.cos(angle) * distance}px`);
      el.style.setProperty('--dy', `${Math.sin(angle) * distance * 0.6}px`);
      el.style.setProperty('--spin', `${random(-540, 540)}deg`);
      const life = seconds * random(0.6, 1);
      el.style.animationDuration = `${life}s`;
      emoteCount++;
      stage.appendChild(el);
      setTimeout(() => {
        el.remove();
        emoteCount--;
      }, life * 1000);
    }
  }

  function showCombo({ emote, count }) {
    var label = document.createElement('span');
    label.textContent = `×${count}`;
    var word = document.createElement('small');
    word.textContent = emote.url ? `${String(emote.name).slice(0, 30)} combo` : 'combo';
    comboEl.replaceChildren(emoteNode(emote, settings.size * 1.4), label, word);
    comboEl.classList.remove('hidden', 'bump');
    void comboEl.offsetWidth; // restart the animation
    comboEl.classList.add('bump');
    clearTimeout(comboTimer);
    comboTimer = setTimeout(() => comboEl.classList.add('hidden'), settings.comboSeconds * 1000);
  }

  function onChat(event) {
    var emotes = logic.emotesIn(event.data, thirdParty);
    if (!emotes.length) return;
    recent = emotes.concat(recent).slice(0, 40);
    if (!settings.combo) return;
    var raised = combo.add(emotes, settings.comboThreshold, settings.comboSeconds * 1000);
    raised.sort((a, b) => b.count - a.count);
    if (raised[0]) showCombo(raised[0]);
  }

  var EFFECTS = {
    confetti,
    fireworks,
    hearts,
    kappagen: (seconds, data) => kappagen(logic.emotesIn(data, thirdParty), seconds),
  };

  streamtool.on('chat.message', onChat);
  streamtool.on('fx.start', (event) => {
    var effect = event.data?.effect;
    if (Object.hasOwn(EFFECTS, effect)) {
      EFFECTS[effect](Number(event.data.seconds) || settings.seconds, event.data);
    }
  });
})();
