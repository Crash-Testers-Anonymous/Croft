/**
 * Stream avatars: a small character per chatter walking along the bottom. Core decides who may
 * appear and what they may do; this draws them and never keeps more than the limit.
 *   avatar.seen   { id, name, outfit }
 *   avatar.action { id, name, outfit, action: 'jump'|'dance'|'hug', targetId?, target? }
 *   avatar.remove { id }
 * Settings (dashboard Overlays page, URL overrides): scale (0.5-2), names.
 * URL only: ?max=<lower limit than the dashboard's>
 */
(() => {
  var params = new URLSearchParams(location.search);
  var floor = document.getElementById('floor');
  var scale = 1;
  var urlMax = Number(params.get('max'));
  var showNames = true;
  var max = 20;
  var idleMs = 10 * 60000;
  var avatars = new Map(); // id -> character
  var WIDTH = 96;
  var GOAL_MS = 12000;

  streamtool.settings((settings) => {
    scale = settings.scale >= 0.5 && settings.scale <= 2 ? settings.scale : 1;
    floor.style.transform = `scale(${scale})`;
    showNames = settings.names !== false;
    for (const a of avatars.values()) a.name.hidden = !showNames;
  });

  // Own drawing: a round-headed blob. The colour comes from the id, the outfit is layered on top.
  var THEME = streamtool.theme;
  var COLORS = [THEME.primary, THEME.accent, THEME.secondary, '#00e5ff', '#ffd23f', '#ff7a3d'];
  var OUTFITS = {
    default: '',
    cap: '<path style="fill:var(--croft-secondary)" d="M26 30q22-30 44 0z"/><rect style="fill:var(--croft-secondary)" x="60" y="25" width="28" height="7" rx="3"/>',
    glasses:
      '<g fill="none" stroke="#111" stroke-width="4"><circle cx="37" cy="48" r="10"/><circle cx="60" cy="48" r="10"/><path d="M47 48h3"/></g>',
    headphones:
      '<path d="M20 50q0-42 28-42t28 42" fill="none" stroke="#222" stroke-width="6"/><rect style="fill:var(--croft-primary)" x="12" y="42" width="14" height="24" rx="6"/><rect style="fill:var(--croft-primary)" x="70" y="42" width="14" height="24" rx="6"/>',
    party:
      '<path style="fill:var(--croft-primary)" d="M34 24L50-14 66 24z"/><circle style="fill:var(--croft-accent)" cx="50" cy="-14" r="6"/>',
    cape: '',
    wizard:
      '<path d="M22 26L52-22 70 26z" fill="#334155"/><ellipse cx="47" cy="27" rx="34" ry="7" fill="#334155"/><circle cx="50" cy="4" r="4" fill="#ffd23f"/>',
    crown:
      '<path d="M28 26V2l11 12L48-4l9 18L68 2v24z" fill="#ffd23f" stroke="#a87b00" stroke-width="2"/>',
  };
  var CAPE = '<path d="M24 66Q0 100 6 110h84q6-10-18-44z" fill="#dc2626"/>';

  function colorFor(id) {
    var hash = 0;
    for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
    return COLORS[Math.abs(hash) % COLORS.length];
  }

  // The markup is built only from the fixed tables above; names are set with textContent.
  function svg(id, outfit) {
    var color = colorFor(id);
    var key = Object.hasOwn(OUTFITS, outfit) ? outfit : 'default';
    return (
      '<svg viewBox="0 0 96 112" aria-hidden="true">' +
      (key === 'cape' ? CAPE : '') +
      `<rect x="30" y="92" width="12" height="18" rx="6" fill="${color}"/>` +
      `<rect x="54" y="92" width="12" height="18" rx="6" fill="${color}"/>` +
      `<path style="stroke:var(--croft-dark)" d="M20 58q0-36 28-36t28 36v26q0 14-28 14T20 84z" fill="${color}" stroke-width="3"/>` +
      '<circle cx="37" cy="48" r="6" fill="#fff"/><circle cx="60" cy="48" r="6" fill="#fff"/>' +
      '<circle style="fill:var(--croft-dark)" cx="38" cy="49" r="3"/><circle style="fill:var(--croft-dark)" cx="61" cy="49" r="3"/>' +
      '<path style="stroke:var(--croft-dark)" d="M38 66q10 10 20 0" fill="none" stroke-width="3" stroke-linecap="round"/>' +
      OUTFITS[key] +
      '</svg>'
    );
  }

  const room = () => Math.max(0, window.innerWidth / scale - WIDTH);
  const limit = () => (urlMax > 0 && urlMax < max ? urlMax : max);

  function remove(id) {
    var a = avatars.get(id);
    if (!a) return;
    a.node.remove();
    avatars.delete(id);
  }

  /** Makes room by dropping whoever has been quiet longest. */
  function trim() {
    while (avatars.size > limit()) {
      let oldest = null;
      for (const [id, a] of avatars) {
        if (!oldest || a.seenAt < avatars.get(oldest).seenAt) oldest = id;
      }
      remove(oldest);
    }
  }

  function upsert(data, seenAt = Date.now()) {
    if (!data?.id) return null;
    var id = String(data.id);
    var a = avatars.get(id);
    if (!a) {
      const node = document.createElement('div');
      node.className = 'avatar walking';
      const body = document.createElement('div');
      const name = document.createElement('div');
      name.className = 'name';
      name.hidden = !showNames;
      node.append(body, name);
      floor.appendChild(node);
      a = {
        node,
        body,
        name,
        outfit: null,
        x: Math.random() * room(),
        speed: (Math.random() < 0.5 ? -1 : 1) * (25 + Math.random() * 35),
        busyUntil: 0,
        goal: null,
        seenAt: 0,
      };
      avatars.set(id, a);
    }
    a.seenAt = Math.max(a.seenAt, seenAt);
    a.name.textContent = String(data.name);
    if (a.outfit !== data.outfit) {
      a.outfit = data.outfit;
      a.body.innerHTML = svg(id, data.outfit);
    }
    trim();
    return avatars.has(id) ? a : null;
  }

  function pose(a, className, ms) {
    a.busyUntil = performance.now() + ms;
    a.node.classList.remove('walking', 'jumping', 'dancing');
    void a.node.offsetWidth; // restart the animation
    a.node.classList.add(className);
  }

  function hearts(a) {
    var heart = document.createElement('div');
    heart.className = 'heart';
    heart.textContent = '♥';
    a.node.appendChild(heart);
    setTimeout(() => heart.remove(), 2000);
  }

  function hug(a, b) {
    var middle = Math.min(Math.max((a.x + b.x) / 2, 30), Math.max(30, room() - 30));
    var aLeft = a.x <= b.x;
    var until = performance.now() + GOAL_MS;
    a.goal = { x: middle - (aLeft ? 28 : -28), other: b, until };
    b.goal = { x: middle + (aLeft ? 28 : -28), other: a, until };
    // The two end up closer than a name is wide, so one name moves up a line.
    a.node.classList.add('lifted');
    setTimeout(() => a.node.classList.remove('lifted'), 6000);
  }

  function act(data) {
    var a = upsert(data);
    if (!a) return;
    if (data.action === 'jump') pose(a, 'jumping', 1500);
    if (data.action === 'dance') pose(a, 'dancing', 4000);
    if (data.action === 'hug') {
      // Keep the hugger from being the one trimmed to make room for the target.
      const b = upsert(data.target);
      if (b && avatars.has(String(data.id))) hug(a, b);
    }
  }

  /**
   * Ends a walk to a hug. Every goal ends: both arrived, or the other one is no longer walking
   * to us (someone else hugged them), or they left, or it took too long.
   */
  function walkDone(a, step, now) {
    var other = a.goal.other;
    if (!other.node.isConnected || now >= a.goal.until) {
      a.goal = null;
      return;
    }
    if (Math.abs(a.goal.x - a.x) > step) return;
    var mutual = other.goal?.other === a;
    if (mutual && Math.abs(other.goal.x - other.x) > step) return;
    for (const one of mutual ? [a, other] : [a]) {
      one.goal = null;
      pose(one, 'dancing', 2500);
    }
    hearts(a);
  }

  var last = performance.now();
  function frame(now) {
    var dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    var width = room();
    for (const a of avatars.values()) {
      if (a.goal) {
        const step = 220 * dt;
        const gap = a.goal.x - a.x;
        a.x += Math.abs(gap) <= step ? gap : Math.sign(gap) * step;
        walkDone(a, step, now);
      } else if (now >= a.busyUntil) {
        a.node.classList.remove('jumping', 'dancing');
        a.node.classList.add('walking');
        a.x += a.speed * dt;
        if (a.x <= 0 || a.x >= width) {
          a.x = Math.min(Math.max(a.x, 0), width);
          a.speed = -a.speed;
        }
      }
      a.node.style.transform = `translateX(${a.x}px)`;
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  function refresh() {
    fetch('/overlays/avatars/state')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((body) => {
        if (!body.enabled) {
          for (const id of [...avatars.keys()]) if (!id.startsWith('test:')) remove(id);
          return;
        }
        max = body.max;
        idleMs = body.idleMinutes * 60000;
        const present = new Set(body.avatars.map((v) => v.id));
        for (const [id, a] of [...avatars]) {
          // Not listed any more: hidden or gone. Someone who just walked in may not be yet.
          if (!present.has(id) && !id.startsWith('test:') && Date.now() - a.seenAt > 5000) {
            remove(id);
          }
        }
        // Newest first from the server; an unknown age sorts older than anything seen live.
        body.avatars.forEach((v, i) => {
          // A refresh only fills free places: it never swaps out who is on screen.
          if (!avatars.has(v.id) && avatars.size >= limit()) return;
          upsert(v, avatars.get(v.id)?.seenAt ?? Date.now() - 60000 - i);
        });
      })
      .catch((err) => console.error('avatars: could not read the state', err));
  }

  setInterval(() => {
    for (const [id, a] of [...avatars]) if (Date.now() - a.seenAt > idleMs) remove(id);
  }, 10000);

  streamtool.on('avatar.seen', (event) => upsert(event.data));
  streamtool.on('avatar.action', (event) => act(event.data));
  streamtool.on('avatar.remove', (event) => remove(String(event.data.id)));
  streamtool.ready(refresh);
  setInterval(refresh, 15000);
})();
