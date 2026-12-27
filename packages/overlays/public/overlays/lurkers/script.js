(() => {
  const box = document.getElementById('box');
  const title = document.getElementById('title');
  const list = document.getElementById('list');
  const more = document.getElementById('more');
  const welcome = document.getElementById('welcome');
  let options = { title: 'Lurking', max: 8, position: 'top-left' };
  let entries = [];
  let hideTimer = null;

  function render() {
    title.textContent = options.title;
    list.replaceChildren(
      ...entries.slice(0, options.max).map((e) => {
        const li = document.createElement('li');
        li.textContent = String(e.name ?? '');
        return li;
      }),
    );
    more.textContent = entries.length > options.max ? `+${entries.length - options.max} more` : '';
    box.className = `panel ${options.position}`;
    box.hidden = entries.length === 0;
  }

  async function load() {
    try {
      const res = await fetch('/overlays/lurkers/state');
      if (!res.ok) return;
      entries = (await res.json()).entries ?? [];
      render();
    } catch {
      // the next push or poll fills it in
    }
  }

  streamtool.settings((s) => {
    options = s;
    render();
  });

  streamtool.on('lurkers.update', ({ data }) => {
    entries = Array.isArray(data.entries) ? data.entries : [];
    render();
    if (!data.welcome) return;
    welcome.textContent = `Welcome back ${data.welcome.name}! Away ${data.welcome.away}`;
    welcome.classList.add('show');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => welcome.classList.remove('show'), 5000);
  });

  // Catches up after a reconnect and drops lurkers from an earlier stream.
  streamtool.ready(load);
  setInterval(load, 60_000);
})();
