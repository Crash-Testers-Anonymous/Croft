/**
 * Game effects overlay: what is on right now with the time left, short popups for effects that are
 * over at once, the queue, and totals per chat. All state comes as one snapshot from core, so a
 * reload or a reconnect always shows the truth again.
 *
 * Settings (side, scale, queue, totals, sound) come from the dashboard's Overlays page; a URL
 * parameter of the same name wins.
 */
(() => {
  const POPUP_MS = 6000;
  const REFRESH_MS = 10_000; // also catches up after the connection dropped
  const MAX_SEEN = 200;

  const el = (id) => document.getElementById(id);
  const cards = new Map(); // id -> { li, time, bar, endsAt, seconds }
  const seen = new Set(); // ids that already had their popup and sound
  let testUntil = 0;
  let audio = null;
  let settings = { side: 'left', scale: 1, queue: true, totals: false, sound: false };
  let last = null;

  function node(tag, className, text) {
    const n = document.createElement(tag);
    if (className) n.className = className;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  function byLine(item) {
    const by = node('div', 'by', item.by);
    if (item.chat) by.append(node('span', 'chat', item.chat));
    return by;
  }

  function makeCard(item, timed) {
    const li = node('li', `card ${item.kind === 'good' || item.kind === 'bad' ? item.kind : ''}`);
    const row = node('div', 'row');
    const time = node('span', 'time');
    row.append(node('span', 'name', item.name));
    if (timed) row.append(time);
    li.append(row, byLine(item));
    const fill = node('i');
    if (timed) {
      const bar = node('div', 'bar');
      bar.append(fill);
      li.append(bar);
    }
    return { li, time, fill };
  }

  function leave(li) {
    li.classList.add('leaving');
    setTimeout(() => li.remove(), 400);
  }

  function remember(id) {
    seen.add(id);
    if (seen.size > MAX_SEEN) seen.delete(seen.values().next().value);
  }

  /** Two short notes: up for good, down for bad. */
  function play(kind) {
    try {
      audio ??= new AudioContext();
      const notes = kind === 'good' ? [523, 784] : kind === 'bad' ? [311, 208] : [440, 440];
      notes.forEach((frequency, i) => {
        const at = audio.currentTime + i * 0.13;
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.type = 'triangle';
        osc.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(0.18, at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.22);
        osc.connect(gain).connect(audio.destination);
        osc.start(at);
        osc.stop(at + 0.25);
      });
    } catch {
      // no sound in this browser source; the picture still works
    }
  }

  function render(data) {
    last = data;
    const { sound } = settings;
    const offset = Date.now() - (data.now ?? Date.now());
    el('paused').hidden = !(data.enabled && data.paused);

    const on = new Set();
    for (const item of data.running ?? []) {
      on.add(item.id);
      const endsAt = (item.endsAt ?? Date.now() - offset + item.seconds * 1000) + offset;
      let card = cards.get(item.id);
      if (!card) {
        card = makeCard(item, true);
        cards.set(item.id, card);
        el('running').append(card.li);
        if (sound && !seen.has(item.id)) play(item.kind);
        remember(item.id);
      }
      card.endsAt = endsAt;
      card.seconds = item.seconds;
    }
    for (const [id, card] of cards) {
      if (on.has(id)) continue;
      cards.delete(id);
      leave(card.li);
    }

    for (const item of data.recent ?? []) {
      if (seen.has(item.id)) continue;
      remember(item.id);
      const { li } = makeCard(item, false);
      el('popups').append(li);
      while (el('popups').children.length > 4) el('popups').firstElementChild.remove();
      setTimeout(() => leave(li), POPUP_MS);
      if (sound) play(item.kind);
    }

    const next = data.next ?? [];
    el('queue').hidden = !settings.queue || next.length === 0;
    el('queue-title').textContent = `Next up (${data.waiting ?? next.length})`;
    el('next').replaceChildren(
      ...next.map((item) =>
        node('li', '', `${item.name} · ${item.by}${item.chat ? ` (${item.chat})` : ''}`),
      ),
    );

    const totals = data.totals ?? [];
    el('totals').hidden = !settings.totals || totals.length === 0;
    el('totals').replaceChildren(
      ...totals.map((t) => {
        const li = node('li');
        const count = node('b', '', `${t.effects} ${t.effects === 1 ? 'effect' : 'effects'}`);
        li.append(node('span', '', t.chat ?? 'This chat'), count);
        return li;
      }),
    );
    tick();
  }

  function tick() {
    const now = Date.now();
    for (const card of cards.values()) {
      const left = Math.max(0, card.endsAt - now);
      card.time.textContent = `${Math.ceil(left / 1000)}s`;
      card.fill.style.transform = `scaleX(${Math.min(1, left / (card.seconds * 1000))})`;
    }
    if (testUntil && now > testUntil) {
      testUntil = 0;
      void refresh();
    }
  }

  async function refresh() {
    if (testUntil) return;
    try {
      const res = await fetch('/overlays/game-effects/state');
      if (res.ok) render(await res.json());
    } catch {
      // not reachable right now; the next round tries again
    }
  }

  streamtool.settings((next) => {
    settings = next;
    document.body.classList.toggle('right', next.side === 'right');
    document.documentElement.style.setProperty('--scale', next.scale);
    if (last) render(last);
  });
  streamtool.on('game-effects.update', ({ data }) => {
    if (data.test) {
      testUntil = Date.now() + 20_000;
      for (const id of [-1, -2, -3, -4]) seen.delete(id);
    } else if (testUntil) return;
    render(data);
  });
  streamtool.ready(refresh);
  setInterval(refresh, REFRESH_MS);
  setInterval(tick, 250);
})();
