(() => {
  const title = document.getElementById('title');
  const podium = document.getElementById('podium');
  let options = { title: 'Viewers of the month', month: 'current', basis: 'points' };

  function el(className, text) {
    const node = document.createElement('div');
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function render(entries) {
    title.textContent = options.title;
    if (entries.length === 0) {
      podium.replaceChildren(el('empty', 'No one on the podium yet'));
      return;
    }
    // Second, first, third, as on a real podium.
    const order = [1, 0, 2].filter((i) => entries[i]);
    podium.replaceChildren(
      ...order.map((i) => {
        const place = el(`place p${i + 1}`);
        const unit = options.basis === 'hours' ? 'hours' : 'points';
        place.append(
          el('who', String(entries[i].username)),
          el('value', `${Number(entries[i].value).toLocaleString('en-US')} ${unit}`),
          el('block panel', String(i + 1)),
        );
        return place;
      }),
    );
  }

  async function load() {
    try {
      const query = new URLSearchParams({ month: options.month, basis: options.basis });
      const res = await fetch(`/overlays/viewer-podium/state?${query}`);
      if (res.ok) render((await res.json()).entries ?? []);
    } catch {
      // keep what is on screen; the next poll retries
    }
  }

  streamtool.settings((s) => {
    options = s;
    load();
  });
  // "Test fire" only: real data comes from the state endpoint.
  streamtool.on('podium.update', ({ data }) => render(data.entries ?? []));
  setInterval(load, 60_000);
})();
