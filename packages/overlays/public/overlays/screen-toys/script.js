/**
 * screen-toys — short effects for rewards, one at a time. Everything is drawn here (canvas, CSS)
 * and every sound is synthesised with WebAudio: no artwork or audio files.
 */
(() => {
  var QUEUE_MAX = 10;
  var stage = document.getElementById('stage');
  var queue = [];
  var playing = false;
  var sound = true;
  var volume = 0.6;
  var audio = null;
  var cameraFrame = null; // where 'toy.frame' pictures go while the handheld is up

  // --- sound ---
  function context() {
    if (!sound || volume <= 0 || !window.AudioContext) return null;
    audio = audio || new AudioContext();
    if (audio.state === 'suspended') audio.resume();
    return audio;
  }

  function tone(from, to, seconds, type, at) {
    const ac = context();
    if (!ac) return;
    const start = ac.currentTime + (at || 0);
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type || 'square';
    osc.frequency.setValueAtTime(from, start);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), start + seconds);
    gain.gain.setValueAtTime(0.25 * volume, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + seconds);
    osc.connect(gain).connect(ac.destination);
    osc.start(start);
    osc.stop(start + seconds);
  }

  function noise(seconds, at, lowpass) {
    const ac = context();
    if (!ac) return;
    const buffer = ac.createBuffer(1, Math.ceil(ac.sampleRate * seconds), ac.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
    const source = ac.createBufferSource();
    const filter = ac.createBiquadFilter();
    const gain = ac.createGain();
    source.buffer = buffer;
    filter.type = 'lowpass';
    filter.frequency.value = lowpass || 1200;
    gain.gain.value = 0.5 * volume;
    source.connect(filter).connect(gain).connect(ac.destination);
    source.start(ac.currentTime + (at || 0));
  }

  // --- drawing ---
  function element(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function fullCanvas(root) {
    const canvas = element('canvas');
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    root.appendChild(canvas);
    return canvas.getContext('2d');
  }

  /** Runs draw(elapsedSeconds) every frame until the toy's element leaves the page. */
  function animate(root, draw) {
    const started = performance.now();
    const step = (now) => {
      if (!root.isConnected) return;
      // The frame's timestamp can be a little before `started`.
      draw(Math.max(0, now - started) / 1000);
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function disc(ctx, x, y, r, colour) {
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  function tomatoes(root, data) {
    const ctx = fullCanvas(root);
    const { width, height } = ctx.canvas;
    const throws = Array.from({ length: data.count }, (_, i) => ({
      delay: (i / data.count) * data.seconds * 0.5,
      fromX: Math.random() < 0.5 ? -40 : width + 40,
      toX: width * (0.1 + Math.random() * 0.8),
      toY: height * (0.1 + Math.random() * 0.7),
      blobs: Array.from({ length: 14 }, () => ({
        dx: (Math.random() - 0.5) * 150,
        dy: (Math.random() - 0.5) * 120,
        r: 6 + Math.random() * 20,
      })),
      hit: false,
    }));
    animate(root, (t) => {
      ctx.clearRect(0, 0, width, height);
      throws.forEach((tomato) => {
        const p = (t - tomato.delay) / 0.7;
        if (p < 0) return;
        if (p < 1) {
          const x = tomato.fromX + (tomato.toX - tomato.fromX) * p;
          const y = height + (tomato.toY - height) * p - Math.sin(p * Math.PI) * height * 0.3;
          disc(ctx, x, y, 34, '#e3242b');
          disc(ctx, x - 10, y - 10, 9, '#ff7a7f');
          disc(ctx, x, y - 30, 9, '#2e9e3a');
          return;
        }
        if (!tomato.hit) {
          tomato.hit = true;
          noise(0.18, 0, 900);
        }
        const slide = Math.min(40, (p - 1) * 14);
        disc(ctx, tomato.toX, tomato.toY + slide, 48, 'rgba(200, 24, 34, 0.9)');
        tomato.blobs.forEach((b) => {
          disc(ctx, tomato.toX + b.dx, tomato.toY + b.dy + slide, b.r, 'rgba(200, 24, 34, 0.85)');
        });
        disc(ctx, tomato.toX - 8, tomato.toY - 6 + slide, 7, '#ffd9a0');
      });
    });
  }

  function roses(root, data) {
    const ctx = fullCanvas(root);
    const { width, height } = ctx.canvas;
    const flowers = Array.from({ length: data.count }, (_, i) => ({
      x: Math.random() * width,
      delay: (i / data.count) * data.seconds * 0.5,
      speed: height / (2.5 + Math.random() * 1.5),
      phase: Math.random() * Math.PI * 2,
      colour: Math.random() < 0.7 ? '#e0115f' : '#ff1493',
    }));
    [523, 659, 784].forEach((f, i) => {
      tone(f, f, 0.5, 'sine', i * 0.18);
    });
    animate(root, (t) => {
      ctx.clearRect(0, 0, width, height);
      flowers.forEach((rose) => {
        const age = t - rose.delay;
        if (age < 0) return;
        const y = -80 + age * rose.speed;
        const x = rose.x + Math.sin(age * 2 + rose.phase) * 40;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(Math.sin(age * 1.6 + rose.phase) * 0.5);
        ctx.fillStyle = '#2e9e3a';
        ctx.fillRect(-3, 18, 6, 62);
        ctx.beginPath();
        ctx.ellipse(14, 52, 15, 7, -0.6, 0, Math.PI * 2);
        ctx.fill();
        for (let i = 0; i < 7; i++) {
          const a = (i / 7) * Math.PI * 2;
          disc(ctx, Math.cos(a) * 14, Math.sin(a) * 14, 13, rose.colour);
        }
        disc(ctx, 0, 0, 13, '#8f0a3c');
        ctx.strokeStyle = '#ff8ab8';
        ctx.lineWidth = 2;
        ctx.beginPath();
        for (let a = 0; a < Math.PI * 4; a += 0.3) ctx.lineTo(Math.cos(a) * a, Math.sin(a) * a);
        ctx.stroke();
        ctx.restore();
      });
    });
  }

  function badConnection(root) {
    const bars = Array.from({ length: 14 }, () => element('div', 'glitch-bar'));
    const box = element('div', 'connection');
    box.append(element('div', 'spinner'), element('div', '', 'Connection unstable…'));
    root.append(...bars, box);
    let last = -1;
    animate(root, (t) => {
      const tick = Math.floor(t * 6);
      if (tick === last) return;
      last = tick;
      bars.forEach((bar) => {
        bar.style.top = `${Math.random() * 100}%`;
        bar.style.height = `${2 + Math.random() * 30}px`;
        bar.style.transform = `translateX(${(Math.random() - 0.5) * 200}px)`;
        bar.style.opacity = Math.random() < 0.6 ? '0.8' : '0';
      });
      if (tick % 4 === 0) noise(0.12, 0, 6000);
    });
  }

  function barrelRoll(root) {
    const spin = element('div', 'roll');
    spin.append(element('div', 'roll-arrow'), element('div', 'big', 'BARREL ROLL!'));
    root.appendChild(spin);
    tone(200, 1200, 1.2, 'sawtooth');
    tone(1200, 200, 1.2, 'sawtooth', 1.2);
  }

  /** An 8x8 dancing creature of our own, two poses. */
  var SPRITE = [
    [
      '..3333..',
      '.333333.',
      '.3.33.3.',
      '.333333.',
      '3.3333.3',
      '..3333..',
      '..3..3..',
      '.33..33.',
    ],
    [
      '..3333..',
      '.333333.',
      '.3.33.3.',
      '.333333.',
      '..3333..',
      '33333333',
      '..3..3..',
      '..3..3..',
    ],
  ];
  var GREENS = ['#e0f8cf', '#86c06c', '#306850', '#071821'];

  function handheld(root) {
    const device = element('div', 'handheld');
    const screen = element('canvas', 'screen');
    screen.width = 160;
    screen.height = 144;
    const pad = element('div', 'controls');
    pad.append(element('div', 'dpad'), element('div', 'buttons'));
    device.append(screen, element('div', 'brand', 'CROFT POCKET CAM'), pad);
    root.appendChild(device);
    const ctx = screen.getContext('2d');
    let picture = false;
    cameraFrame = (url) => {
      const img = new Image();
      img.onload = () => {
        picture = true;
        ctx.drawImage(img, 0, 0, screen.width, screen.height);
        const frame = ctx.getImageData(0, 0, screen.width, screen.height);
        const px = frame.data;
        for (let i = 0; i < px.length; i += 4) {
          const light = 0.3 * px[i] + 0.59 * px[i + 1] + 0.11 * px[i + 2];
          const hex = GREENS[3 - Math.min(3, Math.floor(light / 64))];
          px[i] = Number.parseInt(hex.slice(1, 3), 16);
          px[i + 1] = Number.parseInt(hex.slice(3, 5), 16);
          px[i + 2] = Number.parseInt(hex.slice(5, 7), 16);
        }
        ctx.putImageData(frame, 0, 0);
      };
      img.src = url;
    };
    // Until (or unless) camera pictures arrive, the screen shows the creature.
    animate(root, (t) => {
      if (picture) return;
      ctx.fillStyle = GREENS[0];
      ctx.fillRect(0, 0, 160, 144);
      ctx.fillStyle = GREENS[1];
      ctx.fillRect(0, 118, 160, 26);
      const sprite = SPRITE[Math.floor(t * 3) % 2];
      sprite.forEach((row, y) => {
        [...row].forEach((c, x) => {
          if (c !== '.') {
            ctx.fillStyle = GREENS[Number(c)];
            ctx.fillRect(32 + x * 12, 22 + y * 12, 12, 12);
          }
        });
      });
    });
    [660, 880, 990, 1320].forEach((f, i) => {
      tone(f, f, 0.1, 'square', i * 0.1);
    });
  }

  function wasted(root, data) {
    const shade = element('div', 'shade');
    const band = element('div', 'band');
    band.appendChild(element('div', 'big', data.title || 'WASTED'));
    root.append(shade, band);
    noise(1.4, 0, 500);
    tone(220, 55, 1.8, 'sawtooth');
  }

  var TOYS = {
    tomatoes: tomatoes,
    roses: roses,
    'bad-connection': badConnection,
    'barrel-roll': barrelRoll,
    'game-boy': handheld,
    wasted: wasted,
  };

  // --- queue ---
  function next() {
    if (playing) return;
    const data = queue.shift();
    if (!data) return;
    playing = true;
    // The toy is on screen now: whatever it does in OBS may start.
    if (data.id) {
      fetch(`/overlays/screen-toys/started${window.location.search}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: data.id }),
      }).catch(() => {});
    }
    const root = element('div', `toy toy-${data.toy}`);
    stage.appendChild(root);
    try {
      TOYS[data.toy](root, data);
    } catch (err) {
      console.error('[screen-toys]', err);
    }
    setTimeout(() => {
      root.remove();
      cameraFrame = null;
      playing = false;
      next();
    }, data.seconds * 1000);
  }

  streamtool.on('toy.play', (event) => {
    const data = event.data || {};
    if (!Object.hasOwn(TOYS, data.toy) || queue.length >= QUEUE_MAX) return;
    queue.push({
      toy: data.toy,
      count: Math.min(50, Math.max(1, Number(data.count) || 12)),
      seconds: Math.min(30, Math.max(2, Number(data.seconds) || 6)),
      title: typeof data.title === 'string' ? data.title.slice(0, 40) : '',
      id: typeof data.id === 'string' ? data.id : null,
    });
    next();
  });
  streamtool.on('toy.frame', (event) => {
    const image = event.data?.image;
    if (cameraFrame && typeof image === 'string' && image.startsWith('data:image/')) {
      cameraFrame(image);
    }
  });
  streamtool.settings((s) => {
    sound = s.sound !== false;
    volume = Math.min(100, Math.max(0, Number(s.volume) || 0)) / 100;
  });
})();
