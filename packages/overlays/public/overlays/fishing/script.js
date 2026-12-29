(() => {
  const BITE_MS = 2200;
  const $ = (id) => document.getElementById(id);
  const fish = (body, scale, extra = '') =>
    `<g transform="translate(60 40) scale(${scale}) translate(-60 -40)"><path d="M20 40Q50 8 90 30L112 14v52L90 50Q50 72 20 40z" fill="${body}" stroke="#fff" stroke-width="2"/><circle style="fill:var(--croft-dark)" cx="38" cy="34" r="5"/>${extra}</g>`;
  // Our own drawings for each thing on the server's catch table.
  const ART = {
    boot: '<path d="M42 8h28v40l26 10q8 4 6 14H42z" fill="#8a5a3c" stroke="#fff" stroke-width="2"/><path d="M42 64h60" stroke="#3d2415" stroke-width="6"/>',
    weed: '<path d="M60 78C40 56 74 44 52 14M62 78c18-20-10-34 16-58M58 78C30 68 40 46 24 38" fill="none" stroke="#2bb312" stroke-width="7" stroke-linecap="round"/>',
    minnow: fish('#b8c6d9', 0.55),
    perch: fish(
      '#e0b12f',
      0.75,
      '<path d="M55 24v32M68 24v34M80 28v24" stroke="#4a5d12" stroke-width="4"/>',
    ),
    trout: fish(
      '#5fd0b0',
      0.9,
      '<circle style="fill:var(--croft-primary)" cx="60" cy="36" r="3"/><circle style="fill:var(--croft-primary)" cx="74" cy="44" r="3"/>',
    ),
    salmon: fish('#ff7a8a', 1),
    pike: fish(
      '#3f8f3a',
      1.1,
      '<path d="M22 44l8 4 6-4 6 5" fill="none" stroke="#fff" stroke-width="2"/>',
    ),
    koi: fish(
      '#ffd60a',
      1,
      '<path style="fill:var(--croft-primary)" d="M55 24q16 4 10 18-12-2-10-18zM78 42q10 6 2 14-8-6-2-14z"/>',
    ),
    chest:
      '<path style="fill:var(--croft-secondary)" d="M26 36q34-30 68 0z" stroke="#fff" stroke-width="2"/><rect style="fill:var(--croft-secondary)" x="26" y="36" width="68" height="36" stroke="#fff" stroke-width="2"/><rect x="52" y="34" width="16" height="18" fill="#ffd60a"/>',
  };

  Games.plays((data) => {
    const art = $('catch');
    const line = $('line');
    $('name').textContent = `${data.name} casts a line`;
    $('result').textContent = '';
    $('detail').textContent = '';
    art.classList.remove('up');
    line.style.height = '0';
    void line.offsetHeight;
    line.style.height = '180px';
    Games.sounds.tick();
    setTimeout(() => {
      // Fixed markup from the table above; nothing from the server or chat is inserted as HTML.
      art.innerHTML = ART[data.fish] || '';
      art.classList.add('up');
      line.style.height = '40px';
      $('result').className = `big pop ${data.points > data.cost ? 'win' : 'lose'}`;
      $('result').textContent = `Caught ${data.label}!`;
      $('detail').textContent =
        `${data.grams >= 1000 ? `${(data.grams / 1000).toFixed(1)} kg` : `${data.grams} g`} — ${data.points} points`;
      (data.points > data.cost ? Games.sounds.win : Games.sounds.lose)();
    }, BITE_MS);
    return BITE_MS;
  });
})();
