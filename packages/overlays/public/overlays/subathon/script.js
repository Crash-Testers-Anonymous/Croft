/**
 * Subathon clock. The server keeps the end time; this only draws it, and reads the state again on
 * every (re)connect (the settings callback fires then).
 */
(() => {
  var box = document.getElementById('subathon');
  var titleEl = document.getElementById('title');
  var clockEl = document.getElementById('clock');
  var statusEl = document.getElementById('status');
  var addedEl = document.getElementById('added');

  var KINDS = {
    sub: 'sub',
    gift_sub: 'gifted subs',
    bits: 'bits',
    tip: 'tip',
    superchat: 'superchat',
    coins: 'gift',
  };

  var state = null;
  var settings = null;
  var offset = 0; // server clock minus ours
  var queue = [];
  var popping = false;
  var previewTimer = null;

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  function format(ms) {
    var total = Math.ceil(Math.abs(ms) / 1000);
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    return (h ? `${h}:${pad(m)}` : `${m}`) + `:${pad(total % 60)}`;
  }

  function render() {
    if (!state || !settings) return;
    var left = state.remainingMs;
    if (state.status === 'running') {
      left = Math.max(0, Date.parse(state.endsAt) - (Date.now() + offset));
    }
    var done = state.status === 'finished' || (state.status === 'running' && left === 0);
    box.hidden = state.status === 'idle' && !settings.showWhenIdle;
    titleEl.textContent = settings.title;
    clockEl.textContent = format(state.status === 'idle' ? 0 : left);
    statusEl.textContent = done ? "Time's up!" : state.status === 'paused' ? 'Paused' : '';
  }

  function pop() {
    if (popping || !queue.length) return;
    popping = true;
    var added = queue.shift();
    var sign = added.seconds < 0 ? '−' : '+';
    addedEl.textContent =
      `${sign}${format(added.seconds * 1000)}` +
      (added.name ? ` ${added.name}` : '') +
      (KINDS[added.kind] ? ` (${KINDS[added.kind]})` : '');
    addedEl.classList.add('pop');
    setTimeout(() => {
      addedEl.classList.remove('pop');
      void addedEl.offsetWidth; // restart the animation
      popping = false;
      pop();
    }, 3600);
  }

  function apply(next) {
    state = next;
    if (next.serverNow) offset = Date.parse(next.serverNow) - Date.now();
    render();
    if (next.added) {
      queue.push(next.added);
      if (queue.length > 20) queue.shift();
      pop();
    }
  }

  function load() {
    fetch('/overlays/subathon/state')
      .then((res) => (res.ok ? res.json() : null))
      .then((next) => {
        if (next) apply(next);
      })
      .catch(() => {});
  }

  streamtool.on('subathon.update', (event) => {
    apply(event.data);
    clearTimeout(previewTimer);
    if (event.data.status === 'preview') previewTimer = setTimeout(load, 8000);
  });
  streamtool.settings((s) => {
    settings = s;
    load();
  });
  setInterval(render, 250);
})();
