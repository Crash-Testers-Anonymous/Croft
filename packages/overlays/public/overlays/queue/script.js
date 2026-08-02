(() => {
  const root = document.getElementById('root');
  const entries = document.getElementById('entries');
  const empty = document.getElementById('empty');

  function render(data) {
    const list = Array.isArray(data.entries) ? data.entries : [];
    entries.innerHTML = '';
    for (const entry of list) {
      const li = document.createElement('li');
      const pos = document.createElement('span');
      pos.className = 'pos';
      pos.textContent = `${entry.position}.`;
      const name = document.createElement('span');
      name.textContent = entry.username;
      li.appendChild(pos);
      li.appendChild(name);
      entries.appendChild(li);
    }
    empty.classList.toggle('hidden', list.length > 0);
    root.classList.remove('hidden');
  }

  async function init() {
    try {
      const res = await fetch('/overlays/queue/state');
      if (!res.ok) return;
      const snapshot = await res.json();
      render(snapshot);
    } catch {
      // couldn't load initial state — wait for the first overlay.trigger push instead
    }
  }

  streamtool.ready(() => {
    void init();

    streamtool.on('queue.update', (_event, data) => {
      render(data);
    });
  });
})();
