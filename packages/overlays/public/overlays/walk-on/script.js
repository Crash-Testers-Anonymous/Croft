(() => {
  const card = document.getElementById('card');
  const image = document.getElementById('image');
  const nameEl = document.getElementById('name');
  const greeting = document.getElementById('greeting');
  const sound = new Audio();
  const MAX_QUEUE = 20;
  const queue = [];
  let showing = false;
  let options = { seconds: 6, volume: 80, jingle: true };
  let audio = null;

  // A short rising arpeggio for walk-ons without a sound of their own.
  function jingle() {
    audio = audio || new AudioContext();
    audio.resume();
    [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
      const at = audio.currentTime + i * 0.11;
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.3 * (options.volume / 100), at);
      gain.gain.exponentialRampToValueAtTime(0.001, at + 0.3);
      osc.connect(gain).connect(audio.destination);
      osc.start(at);
      osc.stop(at + 0.3);
    });
  }

  function next() {
    const data = queue.shift();
    showing = Boolean(data);
    if (!data) return;
    nameEl.textContent = String(data.name ?? '');
    greeting.textContent = String(data.greeting ?? '');
    image.hidden = !data.imageUrl;
    if (data.imageUrl) image.src = data.imageUrl;
    else image.removeAttribute('src');
    card.classList.add('show');
    if (data.soundUrl) {
      sound.src = data.soundUrl;
      sound.volume = options.volume / 100;
      sound.play().catch(() => {});
    } else if (options.jingle) {
      jingle();
    }
    setTimeout(() => {
      card.classList.remove('show');
      // "Short" sounds: whatever is still playing stops with the card.
      sound.pause();
      setTimeout(next, 400);
    }, options.seconds * 1000);
  }

  streamtool.settings((s) => {
    options = s;
  });

  streamtool.on('walkon.show', ({ data }) => {
    if (queue.length >= MAX_QUEUE) queue.shift();
    queue.push(data);
    if (!showing) next();
  });
})();
