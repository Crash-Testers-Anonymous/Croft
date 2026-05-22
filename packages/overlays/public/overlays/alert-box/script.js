(() => {
  var VISIBLE_MS = 5000;
  var queue = [];
  var showing = false;

  var ICONS = {
    follow: '💜',
    subscribe: '⭐',
    'subscribe.gift': '🎁',
    'subscribe.milestone': '🏆',
    cheer: '💎',
    superchat: '💰',
    gift: '🎁',
    donation: '💸',
    raid: '⚔️',
    host: '📺',
  };

  function titleFor(event) {
    var name = event.source?.displayName ? event.source.displayName : 'Someone';
    switch (event.type) {
      case 'follow':
        return `${name} followed!`;
      case 'subscribe':
        return `${name} subscribed!`;
      case 'subscribe.gift':
        return `${name} gifted ${event.data.total || 1} sub(s)!`;
      case 'subscribe.milestone':
        return `${name} subscribed for ${event.data.cumulativeMonths || '?'} months!`;
      case 'cheer':
        return `${name} cheered ${event.data.bits || 0} bits!`;
      case 'superchat':
        return `${name} sent a Super Chat!`;
      case 'gift':
        return `${name} sent a gift!`;
      case 'donation':
        return `${name} donated!`;
      case 'raid':
        return `${name} raided with ${event.data.viewers || 0} viewers!`;
      case 'host':
        return `${name} is hosting!`;
      default:
        return name;
    }
  }

  function messageFor(event) {
    return event.data.message || event.data.comment || event.data.text || '';
  }

  function showNext() {
    if (showing || queue.length === 0) return;
    showing = true;
    var event = queue.shift();

    var box = document.getElementById('alert-box');
    document.getElementById('alert-icon').textContent = ICONS[event.type] || '🎉';
    document.getElementById('alert-title').textContent = titleFor(event);
    document.getElementById('alert-message').textContent = messageFor(event);

    box.classList.remove('hidden');
    requestAnimationFrame(() => {
      box.classList.add('visible');
    });

    setTimeout(() => {
      box.classList.remove('visible');
      setTimeout(() => {
        box.classList.add('hidden');
        showing = false;
        showNext();
      }, 300);
    }, VISIBLE_MS);
  }

  streamtool.on('*', (event) => {
    queue.push(event);
    showNext();
  });
})();
