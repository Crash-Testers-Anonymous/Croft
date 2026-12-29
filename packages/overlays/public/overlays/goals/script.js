/** Goal bars. The server does the counting; a finish or a moved target arrives flagged once. */
(() => {
  var list = document.getElementById('goals');
  var canvas = document.getElementById('confetti');
  var ctx = canvas.getContext('2d');
  var COLOURS = [
    streamtool.theme.primary,
    streamtool.theme.accent,
    streamtool.theme.secondary,
    '#ffffff',
  ];

  var goals = [];
  var show = null;
  var rows = {};
  var pieces = [];
  var frame = null;
  var previewTimer = null;

  function el(tag, className, parent) {
    var node = document.createElement(tag);
    node.className = className;
    parent.appendChild(node);
    return node;
  }

  function row(kind) {
    if (rows[kind]) return rows[kind];
    var box = el('div', 'goal', list);
    var head = el('div', 'head', box);
    var made = {
      box,
      label: el('span', 'label', head),
      value: el('span', 'value', head),
      fill: el('div', 'fill', el('div', 'track', box)),
      note: el('div', 'note', box),
      timer: null,
    };
    rows[kind] = made;
    return made;
  }

  function flash(r, className, note) {
    r.box.classList.remove('finish', 'moved');
    void r.box.offsetWidth; // restart the animation
    r.box.classList.add(className);
    r.note.textContent = note;
    clearTimeout(r.timer);
    r.timer = setTimeout(() => {
      r.box.classList.remove(className);
      r.note.textContent = '';
    }, 6000);
  }

  function confetti() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    for (let i = 0; i < 220 && pieces.length < 600; i++) {
      pieces.push({
        x: Math.random() * canvas.width,
        y: -Math.random() * canvas.height * 0.6,
        speed: 3 + Math.random() * 4,
        drift: -1.5 + Math.random() * 3,
        size: 8 + Math.random() * 10,
        colour: COLOURS[i % COLOURS.length],
      });
    }
    if (!frame) frame = requestAnimationFrame(fall);
  }

  function fall() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    pieces = pieces.filter((p) => p.y < canvas.height);
    for (const p of pieces) {
      p.y += p.speed;
      p.x += p.drift;
      ctx.fillStyle = p.colour;
      ctx.fillRect(p.x, p.y, p.size, p.size * 0.6);
    }
    frame = pieces.length ? requestAnimationFrame(fall) : null;
  }

  function render() {
    if (show === null) return;
    var shown = goals.filter((g) => show === 'all' || g.kind === show);
    Object.keys(rows).forEach((kind) => {
      if (shown.some((g) => g.kind === kind)) return;
      clearTimeout(rows[kind].timer);
      rows[kind].box.remove();
      delete rows[kind];
    });
    shown.forEach((g) => {
      var r = row(g.kind);
      r.label.textContent = g.label;
      r.value.textContent = `${g.current.toLocaleString()} / ${g.target.toLocaleString()}`;
      r.fill.style.width = `${Math.max(0, Math.min(100, (g.current / g.target) * 100))}%`;
      r.box.classList.toggle('done', Boolean(g.completed || g.justCompleted));
      if (g.justCompleted) {
        flash(r, 'finish', 'Goal reached!');
        confetti();
      } else if (g.moved) {
        flash(r, 'moved', 'So close! The goal moved…');
      }
    });
    // Flags are for one render only.
    goals = goals.map((g) => Object.assign({}, g, { justCompleted: false, moved: false }));
  }

  function load() {
    fetch('/overlays/goals/state')
      .then((res) => (res.ok ? res.json() : null))
      .then((state) => {
        if (!state) return;
        goals = state.goals;
        render();
      })
      .catch(() => {});
  }

  streamtool.on('goals.update', (event) => {
    goals = event.data.goals || [];
    render();
    clearTimeout(previewTimer);
    if (event.data.preview) previewTimer = setTimeout(load, 8000);
  });
  streamtool.settings((s) => {
    show = s.show;
    load();
  });
})();
