/**
 * BRB/clips-filler overlay (Tier 3 D5) — plays a random clip from the merged pool of Twitch's own
 * clips + locally-uploaded files (see clips-snapshot.ts's getClipPool), advancing to a new random
 * clip when each one ends. Pure pull, no WS pushes needed: on `streamtool.ready`, fetches the pool
 * once from /overlays/clips/pool and plays through it client-side — a streamer just leaves this
 * browser source visible while on a BRB scene; there's nothing to "trigger."
 *
 * Handles BOTH horizontal and vertical source video without needing two separate overlay builds —
 * see style.css's top comment for the CSS half of this (object-fit: contain, centered, no crop/
 * stretch either way) and clips.ts's schema comment for why `?orientation=` filtering exists at
 * all: it's a CURATION knob (so a vertical/Shorts-scene browser source only ever draws from the
 * vertical upload pool, not "here's a horizontal clip stretched to fit"), not something this
 * script needs to branch rendering logic on itself. Twitch's own clips (embedUrl) are always
 * effectively landscape and get no orientation tag; they're simply excluded server-side from a
 * `?orientation=vertical` request (see clips-snapshot.ts) rather than shown squashed.
 *
 * Customizable without editing this file — append to the Browser Source URL:
 *   ?orientation=vertical    only draw from the vertical-tagged local-upload pool (excludes
 *                            Twitch clips entirely, since those have no orientation of their own)
 *   ?orientation=horizontal  only draw from the horizontal-tagged local-upload pool + Twitch clips
 *   (omit ?orientation=      draw from every clip regardless of orientation — the default, safe
 *    entirely)               for a single BRB scene that doesn't care about aspect ratio)
 *   ?maxSeconds=45           hard cap on how long any one clip plays before cutting to the next
 *                            (default: no cap — plays each clip to its natural end/ended event)
 */
(() => {
  var params = new URLSearchParams(location.search);
  var orientation = params.get('orientation'); // 'horizontal' | 'vertical' | null
  var maxSeconds = Number(params.get('maxSeconds'));
  var maxMs = Number.isFinite(maxSeconds) && maxSeconds > 0 ? maxSeconds * 1000 : null;

  var stageEl = document.getElementById('stage');
  var wrapEl = document.getElementById('media-wrap');
  var captionEl = document.getElementById('caption');

  var pool = [];
  var cutoffTimer = null;

  function shuffleIndex(exclude) {
    if (pool.length === 0) return -1;
    if (pool.length === 1) return 0;
    var i;
    do {
      i = Math.floor(Math.random() * pool.length);
    } while (i === exclude);
    return i;
  }

  function clearStage() {
    if (cutoffTimer) {
      clearTimeout(cutoffTimer);
      cutoffTimer = null;
    }
    wrapEl.innerHTML = '';
  }

  var lastIndex = -1;

  function playNext() {
    clearStage();
    if (pool.length === 0) {
      stageEl.classList.add('hidden');
      return;
    }
    stageEl.classList.remove('hidden');
    lastIndex = shuffleIndex(lastIndex);
    var clip = pool[lastIndex];
    var iframe, dwellMs, video;
    captionEl.textContent = `${clip.title} — ${clip.attribution}`;

    if (clip.source === 'twitch' && clip.embedUrl) {
      iframe = document.createElement('iframe');
      // Twitch's embed requires an explicit parent=<hostname> allowlist param — the overlay's
      // own hostname (whatever OBS's browser source resolves it as) is what Twitch checks against.
      iframe.src =
        clip.embedUrl +
        '&parent=' +
        encodeURIComponent(location.hostname) +
        '&autoplay=true&muted=false';
      iframe.allow = 'autoplay';
      iframe.allowFullscreen = false;
      wrapEl.appendChild(iframe);
      // Twitch's embedded player doesn't expose an 'ended' postMessage this overlay can reliably
      // hook without the full embed SDK — falls back to a fixed dwell time instead (clips are
      // capped at 60s by Twitch itself, so this comfortably covers any clip without needing to
      // know its exact duration).
      dwellMs = maxMs || 60_000;
      cutoffTimer = setTimeout(playNext, dwellMs);
    } else if (clip.fileUrl) {
      video = document.createElement('video');
      video.src = clip.fileUrl;
      video.autoplay = true;
      video.muted = false;
      video.addEventListener('ended', playNext);
      wrapEl.appendChild(video);
      if (maxMs) cutoffTimer = setTimeout(playNext, maxMs);
    } else {
      // Malformed pool entry (neither embedUrl nor fileUrl) — skip it rather than get stuck.
      playNext();
    }
  }

  function loadPool() {
    var url = '/overlays/clips/pool';
    if (orientation === 'horizontal' || orientation === 'vertical') {
      url += `?orientation=${encodeURIComponent(orientation)}`;
    }
    fetch(url)
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => {
        pool = Array.isArray(data) ? data : [];
        playNext();
      })
      .catch(() => {
        pool = [];
        stageEl.classList.add('hidden');
      });
  }

  streamtool.ready(loadPool);
})();
