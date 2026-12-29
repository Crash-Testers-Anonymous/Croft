(() => {
  const SPIN_MS = 1800;
  // Our own reel symbols, drawn on a 100x100 grid.
  const SYMBOLS = {
    lemon:
      '<ellipse cx="50" cy="52" rx="38" ry="27" fill="#ffd60a" transform="rotate(-25 50 52)"/><path d="M76 24q12-14 20-6-4 14-20 6z" fill="#2bb312"/>',
    cherry:
      '<path d="M32 66Q40 22 74 14Q62 36 68 62" fill="none" stroke="#2b7a12" stroke-width="6"/><circle cx="30" cy="72" r="19" fill="#e0115f"/><circle style="fill:var(--croft-primary)" cx="70" cy="70" r="19"/>',
    bell: '<path d="M50 10c-22 0-26 22-28 42-1 10-6 16-12 20h80c-6-4-11-10-12-20-2-20-6-42-28-42z" fill="#f4a800"/><circle cx="50" cy="82" r="10" fill="#8a5a00"/>',
    star: '<path style="fill:var(--croft-secondary)" d="M50 6l13 28 31 4-23 21 6 31-27-15-27 15 6-31L6 38l31-4z"/>',
    gem: '<path d="M26 18h48l20 24-44 50L6 42z" fill="#12c8b0"/><path d="M6 42h88M26 18l12 24 12 50 12-50 12-24M38 42l12-24 12 24" fill="none" stroke="#ffffff" stroke-width="3"/>',
    seven:
      '<path style="fill:var(--croft-primary);stroke:var(--croft-dark)" d="M18 14h66v14L52 90H30l32-58H18z" stroke-width="4"/>',
  };
  const names = Object.keys(SYMBOLS);
  const reels = [...document.querySelectorAll('.reel')];
  const result = document.getElementById('result');

  function set(reel, symbol) {
    // Fixed markup from the table above; nothing from the server or chat is inserted as HTML.
    reel.innerHTML = `<svg viewBox="0 0 100 100">${SYMBOLS[symbol] || ''}</svg>`;
  }

  Games.plays((data) => {
    document.getElementById('name').textContent = `${data.name} bets ${data.bet}`;
    result.textContent = '';
    let n = 0;
    const spinning = setInterval(() => {
      n += 1;
      reels.forEach((reel, i) => {
        if (!reel.dataset.stopped) set(reel, names[(n + i * 2) % names.length]);
      });
      Games.sounds.tick();
    }, 90);
    reels.forEach((reel, i) => {
      delete reel.dataset.stopped;
      setTimeout(
        () => {
          reel.dataset.stopped = '1';
          set(reel, data.reels[i]);
          Games.sounds.hit();
        },
        SPIN_MS - (2 - i) * 400,
      );
    });
    setTimeout(() => {
      clearInterval(spinning);
      result.className = `big pop ${data.win ? 'win' : 'lose'}`;
      result.textContent = data.win ? `Wins ${data.win} points!` : 'No luck this time';
      (data.win ? Games.sounds.win : Games.sounds.lose)();
    }, SPIN_MS);
    return SPIN_MS;
  });
})();
