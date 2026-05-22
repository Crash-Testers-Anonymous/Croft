/**
 * Driven entirely by overlay.trigger commands (this overlay has no StreamEvent
 * filter — see registry.ts). Expected payload.data shapes, pushed by the
 * media-queue action step landing in Phase 8:
 *   { type: 'media.play', data: { url or videoId, title, requestedBy } }
 *   { type: 'media.skip' }
 */
(() => {
  var queue = [];
  var player = null;
  var playerReady = false;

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

  global_onYouTubeIframeAPIReady();

  function global_onYouTubeIframeAPIReady() {
    window.onYouTubeIframeAPIReady = () => {
      player = new YT.Player('player', {
        width: '480',
        height: '270',
        events: {
          onReady: () => {
            playerReady = true;
            if (queue.length > 0) playNext();
          },
          onStateChange: (evt) => {
            if (evt.data === YT.PlayerState.ENDED) playNext();
          },
        },
      });
    };
  }

  streamtool.on('media.play', (event) => {
    queue.push(event.data || {});
    if (playerReady && queue.length === 1) playNext();
  });

  streamtool.on('media.skip', () => {
    if (playerReady) player.stopVideo();
    playNext();
  });
})();
