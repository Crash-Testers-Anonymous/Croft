/**
 * Driven entirely by commands (this overlay has no StreamEvent filter — see
 * registry.ts), forwarded by index.ts either as overlay.trigger payloads or
 * as first-class media.play/media.skip commands (see DIRECT_COMMAND_TARGET_OVERLAY
 * in packages/overlays/src/index.ts) from the Phase 8 media queue:
 *   { type: 'media.play', data: { url, title, requestedBy } }
 *   { type: 'media.skip' }
 */
(() => {
  var queue = [];
  var player = null;
  var playerReady = false;
  var playing = false; // a request on screen: the next one waits

  function extractVideoId(input) {
    if (!input) return null;
    var match = input.match(/(?:v=|youtu\.be\/|embed\/)([a-zA-Z0-9_-]{11})/);
    if (match) return match[1];
    if (/^[a-zA-Z0-9_-]{11}$/.test(input)) return input;
    return null;
  }

  function showPlayer() {
    document.getElementById('player-wrap').classList.remove('hidden');
  }

  function hidePlayer() {
    document.getElementById('player-wrap').classList.add('hidden');
  }

  function playNext() {
    var item = queue.shift();
    playing = Boolean(item);
    if (!item) {
      hidePlayer();
      return;
    }
    var videoId = extractVideoId(item.url || item.videoId);
    if (!videoId) {
      playNext();
      return;
    }
    document.getElementById('now-playing').textContent =
      (item.title || 'Now playing') +
      (item.requestedBy ? ` — requested by ${item.requestedBy}` : '');
    showPlayer();
    if (playerReady) {
      player.loadVideoById(videoId);
      player.playVideo();
    }
  }

  function createPlayer() {
    player = new YT.Player('player', {
      width: '480',
      height: '270',
      events: {
        onReady: () => {
          playerReady = true;
          if (queue.length > 0) playNext();
        },
        // removed, private, or not allowed outside YouTube
        onError: playNext,
        onStateChange: (evt) => {
          if (evt.data === YT.PlayerState.ENDED) playNext();
        },
      },
    });
  }

  // The IFrame API script (loaded via a separate <script> tag in index.html) calls
  // window.onYouTubeIframeAPIReady exactly once, whenever IT finishes loading — which can
  // race ahead of this script. If window.YT.Player already exists by the time we get here,
  // that callback already fired and registering it now would wait forever for an event that
  // already happened, leaving every queued request stuck.
  if (window.YT?.Player) {
    createPlayer();
  } else {
    window.onYouTubeIframeAPIReady = createPlayer;
  }

  streamtool.on('media.play', (event) => {
    queue.push(event.data || {});
    if (playerReady && !playing) playNext();
  });

  streamtool.on('media.skip', () => {
    if (playerReady) player.stopVideo();
    playNext();
  });
})();
