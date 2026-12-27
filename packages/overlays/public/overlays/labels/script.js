/** One label, such as the latest follower or the top tipper. */
(() => {
  var box = document.getElementById('label');
  var titleEl = document.getElementById('title');
  var valueEl = document.getElementById('value');
  var settings = null;
  var data = null;
  var reload = null;
  var previewTimer = null;

  var LABELS = {
    'latest-follower': ['Latest follower', 'follow'],
    'latest-sub': ['Latest sub', 'sub'],
    'latest-gifter': ['Latest gifter', 'gifter'],
    'latest-cheer': ['Latest cheer', 'bits'],
    'latest-tip': ['Latest tip', 'tip'],
    'latest-raid': ['Latest raid', 'raid'],
    'top-tipper': ['Top tipper', 'tipper'],
    'top-cheerer': ['Top cheerer', 'cheerer'],
    'top-gifter': ['Top gifter', 'gifter'],
  };

  function value() {
    var key = LABELS[settings.label][1];
    if (settings.label.startsWith('top-')) {
      const top = data.top[key];
      if (!top) return '';
      const total = key === 'tipper' ? window.formatMoney(top.total, data.unit) : `${top.total}`;
      return `${top.name} · ${total}`;
    }
    var entry = data.latest[key];
    if (!entry) return '';
    if (key === 'follow' || key === 'sub') return entry.name;
    return `${entry.name} · ${window.describeSupport(entry, data.unit).text}`;
  }

  function render() {
    if (!settings || !data || !LABELS[settings.label]) return;
    var text = value();
    box.hidden = !text;
    titleEl.textContent = settings.title || LABELS[settings.label][0];
    valueEl.textContent = text;
  }

  function load() {
    fetch(`/overlays/supporters?scope=${encodeURIComponent(settings?.scope || 'stream')}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((next) => {
        if (!next) return;
        data = next;
        render();
      })
      .catch(() => {});
  }

  streamtool.on('supporters.update', (event) => {
    clearTimeout(reload);
    clearTimeout(previewTimer);
    if (event.data.preview) {
      data = event.data;
      render();
      previewTimer = setTimeout(load, 8000);
    } else {
      reload = setTimeout(load, 500);
    }
  });
  streamtool.settings((s) => {
    settings = s;
    load();
  });
})();
