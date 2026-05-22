(() => {
  var params = new URLSearchParams(window.location.search);
  var density = Number(params.get('density')) || 1; // scales max spawn rate + concurrency
  var size = Number(params.get('size')) || 48; // px
  var style = params.get('style') || 'float-up'; // float-up | explode | rain

  var BASE_MAX_PER_SEC = 6;
  var BASE_MAX_CONCURRENT = 40;
  var maxPerSecond = Math.max(1, Math.round(BASE_MAX_PER_SEC * density));
  var maxConcurrent = Math.max(4, Math.round(BASE_MAX_CONCURRENT * density));

  var FALLBACK_EMOJI = ['🎉', '😂', '🔥', '💯', '👀', '❤️', '😱', '👍'];

  var wall = document.getElementById('wall');
  var spawnedThisWindow = 0;
  var onScreen = 0;

  setInterval(() => {
    spawnedThisWindow = 0;
  }, 1000);

  function twitchEmoteIds(event) {
    var offsets = event.data?.emoteOffsets;
    if (!offsets) return [];
    return Object.keys(offsets);
  }

  function spawnOne(imgUrlOrEmoji) {
    if (onScreen >= maxConcurrent) return; // throttle: drop rather than let it become an unreadable wall
    spawnedThisWindow++;
    onScreen++;

    var el = document.createElement(imgUrlOrEmoji.indexOf('http') === 0 ? 'img' : 'span');
    el.className = 'emote';
    if (el.tagName === 'IMG') {
      el.src = imgUrlOrEmoji;
    } else {
      el.textContent = imgUrlOrEmoji;
    }
    el.style.fontSize = `${size}px`;
    el.style.width = `${size}px`;
    el.style.height = `${size}px`;

    var x = Math.random() * (window.innerWidth - size);
    var duration = 3 + Math.random() * 2.5;

    if (style === 'rain') {
      el.style.left = `${x}px`;
      el.style.top = '-10vh';
      el.style.animation = `rain ${duration}s linear forwards`;
    } else if (style === 'explode') {
      const angle = Math.random() * Math.PI * 2;
      const distance = 150 + Math.random() * 250;
      el.style.left = `${window.innerWidth / 2 - size / 2}px`;
      el.style.top = `${window.innerHeight / 2 - size / 2}px`;
      el.style.setProperty('--dx', `${Math.cos(angle) * distance}px`);
      el.style.setProperty('--dy', `${Math.sin(angle) * distance}px`);
      el.style.animation = `explode ${duration}s ease-out forwards`;
    } else {
      el.style.left = `${x}px`;
      el.style.top = '100vh';
      el.style.animation = `float-up ${duration}s ease-in forwards`;
    }

    wall.appendChild(el);
    setTimeout(
      () => {
        if (el.parentNode) el.parentNode.removeChild(el);
        onScreen--;
      },
      duration * 1000 + 100,
    );
  }

  streamtool.on('chat.message', (event) => {
    if (spawnedThisWindow >= maxPerSecond) return; // throttle at high chat volume

    var ids = event.platform === 'twitch' ? twitchEmoteIds(event) : [];
    if (ids.length > 0) {
      ids.forEach((id) => {
        spawnOne(`https://static-cdn.jtvnw.net/emoticons/v2/${id}/default/dark/3.0`);
      });
    } else {
      spawnOne(FALLBACK_EMOJI[Math.floor(Math.random() * FALLBACK_EMOJI.length)]);
    }
  });
})();
