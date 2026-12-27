(() => {
  const card = document.getElementById('card');
  const stamps = document.getElementById('stamps');
  const nameEl = document.getElementById('name');
  const line = document.getElementById('line');
  const bonus = document.getElementById('bonus');
  // A raid of check-ins queues up; past this the oldest waiting card is dropped.
  const MAX_QUEUE = 30;
  const queue = [];
  let showing = false;
  let options = { cardSize: 10, seconds: 6, position: 'bottom-right', sound: true };
  let audio = null;

  function thumpSound() {
    if (!options.sound) return;
    audio = audio || new AudioContext();
    audio.resume();
    const at = audio.currentTime + 0.45;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.setValueAtTime(220, at);
    osc.frequency.exponentialRampToValueAtTime(60, at + 0.15);
    gain.gain.setValueAtTime(0.4, at);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.2);
    osc.connect(gain).connect(audio.destination);
    osc.start(at);
    osc.stop(at + 0.2);
  }

  function next() {
    const data = queue.shift();
    showing = Boolean(data);
    if (!data) return;
    const size = options.cardSize;
    const streak = Math.max(1, Number(data.streak) || 1);
    const filled = ((streak - 1) % size) + 1;
    stamps.replaceChildren();
    for (let i = 1; i <= size; i++) {
      const slot = document.createElement('div');
      slot.className = `slot${i <= filled ? ' done' : ''}${i === filled ? ' new' : ''}`;
      stamps.appendChild(slot);
    }
    nameEl.textContent = String(data.name ?? '');
    line.textContent = `Streak ${streak} · ${Number(data.total) || streak} check-ins`;
    bonus.textContent = data.bonus ? `+${data.bonus} ${data.label ?? ''}` : '';
    card.classList.add('show');
    thumpSound();
    setTimeout(() => {
      card.classList.remove('show');
      setTimeout(next, 400);
    }, options.seconds * 1000);
  }

  streamtool.settings((s) => {
    options = s;
    card.className = `panel ${s.position}${card.classList.contains('show') ? ' show' : ''}`;
  });

  streamtool.on('checkin.stamp', ({ data }) => {
    if (queue.length >= MAX_QUEUE) queue.shift();
    queue.push(data);
    if (!showing) next();
  });
})();
