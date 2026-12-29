/** pixel-canvas — the picture chat paints with !pixel <column> <row> <colour>. */
(() => {
  var stage = document.getElementById('stage');
  var canvas = document.createElement('canvas');
  stage.appendChild(canvas);
  var ctx = canvas.getContext('2d');
  var size = { width: 32, height: 18 };
  var numbers = true;
  var pixels = new Map(); // "x,y" -> colour
  var during = []; // what was painted or cleared while a snapshot was on its way
  var loading = 0;
  var latest = 0;

  function draw() {
    const margin = numbers ? 28 : 0;
    const cell = Math.max(
      1,
      Math.floor(
        Math.min(
          (window.innerWidth - margin) / size.width,
          (window.innerHeight - margin) / size.height,
        ),
      ),
    );
    canvas.width = margin + cell * size.width;
    canvas.height = margin + cell * size.height;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.55)';
    ctx.fillRect(margin, margin, cell * size.width, cell * size.height);
    pixels.forEach((colour, key) => {
      const [x, y] = key.split(',').map(Number);
      if (x >= size.width || y >= size.height) return;
      ctx.fillStyle = colour;
      ctx.fillRect(margin + x * cell, margin + y * cell, cell, cell);
    });
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.15)';
    ctx.beginPath();
    for (let x = 0; x <= size.width; x++) {
      ctx.moveTo(margin + x * cell + 0.5, margin);
      ctx.lineTo(margin + x * cell + 0.5, canvas.height);
    }
    for (let y = 0; y <= size.height; y++) {
      ctx.moveTo(margin, margin + y * cell + 0.5);
      ctx.lineTo(canvas.width, margin + y * cell + 0.5);
    }
    ctx.stroke();
    if (!numbers) return;
    ctx.fillStyle = streamtool.theme.accent;
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 3;
    ctx.font = `bold ${Math.max(9, Math.min(18, Math.floor(cell * 0.42)))}px Arial`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const label = (text, x, y) => {
      ctx.strokeText(text, x, y);
      ctx.fillText(text, x, y);
    };
    for (let x = 0; x < size.width; x++)
      label(String(x + 1), margin + (x + 0.5) * cell, margin / 2);
    for (let y = 0; y < size.height; y++)
      label(String(y + 1), margin / 2, margin + (y + 0.5) * cell);
    ctx.lineWidth = 1;
  }

  function apply(change) {
    if (change) pixels.set(change.key, change.colour);
    else pixels.clear();
  }

  function changed(change) {
    if (loading) during.push(change);
    apply(change);
    draw();
  }

  /** One request per call: what happens meanwhile is put on top of the answer. */
  function load() {
    const mine = ++latest;
    const from = during.length;
    loading++;
    fetch(`/overlays/pixel-canvas/snapshot${window.location.search}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (!body || mine !== latest) return;
        size = { width: body.width, height: body.height };
        pixels = new Map(body.pixels.map((p) => [`${p.x},${p.y}`, p.colour]));
        during.slice(from).forEach(apply);
        draw();
      })
      .catch(() => {})
      .finally(() => {
        if (--loading === 0) during = [];
      });
  }

  streamtool.on('pixel.set', (event) => {
    changed({ key: `${event.data.x},${event.data.y}`, colour: event.data.colour });
  });
  streamtool.on('pixel.clear', () => {
    changed(null);
  });
  streamtool.settings((s) => {
    numbers = s.coordinates !== false;
    load();
  });
  window.addEventListener('resize', draw);
  draw();
})();
