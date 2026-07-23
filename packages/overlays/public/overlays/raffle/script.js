(() => {
  const root = document.getElementById('root');
  const title = document.getElementById('title');
  const meta = document.getElementById('meta');
  const entries = document.getElementById('entries');
  const winner = document.getElementById('winner');
  const winnerName = document.getElementById('winner-name');

  function renderRaffle(data) {
    title.textContent = data.name || 'Raffle';
    const costText = data.entryCost ? `Cost: ${data.entryCost} points` : 'Free to enter';
    const endsText = data.endsAt ? `Ends at ${new Date(data.endsAt).toLocaleTimeString()}` : '';
    meta.textContent = [costText, endsText].filter(Boolean).join(' • ');
    entries.textContent = `${data.entryCount ?? 0} entr${(data.entryCount ?? 0) === 1 ? 'y' : 'ies'}`;
    root.classList.remove('hidden');
    winner.classList.add('hidden');
  }

  function renderClosed(data) {
    title.textContent = data.name || 'Raffle Closed';
    meta.textContent = '';
    entries.textContent = `${data.entryCount ?? 0} entries`;
    root.classList.remove('hidden');
    winner.classList.add('hidden');
  }

  function renderWinners(data) {
    const winners = data.winners || [];
    if (winners.length === 0) {
      renderClosed(data);
      return;
    }
    const names = winners.map((w) => w.displayName || w.username).join(', ');
    winnerName.textContent = names;
    winner.classList.remove('hidden');
    root.classList.remove('hidden');
    setTimeout(() => {
      winner.classList.add('hidden');
    }, 6000);
  }

  function reset() {
    root.classList.add('hidden');
    winner.classList.add('hidden');
  }

  async function init() {
    try {
      const res = await fetch('/overlays/raffle/state');
      if (!res.ok) return;
      const snapshot = await res.json();
      renderRaffle(snapshot);
    } catch {
      // no open raffle on load
    }
  }

  streamtool.ready(() => {
    void init();

    streamtool.on('raffle.open', (_event, data) => {
      renderRaffle(data);
    });

    streamtool.on('raffle.update', (_event, data) => {
      renderRaffle(data);
    });

    streamtool.on('raffle.winner', (_event, data) => {
      renderWinners(data);
    });

    streamtool.on('raffle.close', (_event, data) => {
      renderClosed(data);
    });

    streamtool.on('raffle.cancel', () => {
      reset();
    });
  });
})();
