/** Recent follows and support, as a list or a ticker. */
(() => {
  var list = document.getElementById('list');
  var settings = null;
  var data = null;
  var newestSeen = null;
  var reload = null;
  var previewTimer = null;

  var FILTERS = {
    follow: 'showFollows',
    sub: 'showSubs',
    gift_sub: 'showSubs',
    bits: 'showBits',
    coins: 'showBits',
    tip: 'showTips',
    superchat: 'showTips',
    raid: 'showRaids',
  };

  function item(entry) {
    var li = document.createElement('li');
    var what = window.describeSupport(entry, data.unit);
    for (const [className, text] of [
      ['icon', what.icon],
      ['name', entry.name],
      ['what', what.text],
    ]) {
      const span = document.createElement('span');
      span.className = className;
      span.textContent = text;
      li.appendChild(span);
    }
    if (newestSeen !== null && entry.id > newestSeen) li.className = 'new';
    return li;
  }

  function render() {
    if (!settings || !data) return;
    var shown = data.recent
      .filter((e) => settings[FILTERS[e.kind]] !== false)
      .slice(0, settings.maxItems);
    var ticker = settings.layout === 'ticker';
    list.classList.toggle('ticker', ticker);
    // about four seconds an entry, whatever the number of entries
    list.style.setProperty('--duration', `${10 + shown.length * 4}s`);
    list.replaceChildren(...shown.map(item));
    newestSeen = data.recent.reduce((max, e) => Math.max(max, e.id), 0);
  }

  function load() {
    if (!settings) return;
    var kinds = Object.keys(FILTERS).filter((kind) => settings[FILTERS[kind]] !== false);
    fetch(`/overlays/supporters?kinds=${kinds.join(',')}`)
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
      reload = setTimeout(load, 500); // one read for a burst of follows
    }
  });
  streamtool.settings((s) => {
    settings = s;
    load();
  });
})();
