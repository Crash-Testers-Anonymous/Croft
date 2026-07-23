(() => {
  const root = document.getElementById('root');
  const question = document.getElementById('question');
  const ends = document.getElementById('ends');
  const options = document.getElementById('options');

  let currentOptions = [];

  function renderPoll(data) {
    question.textContent = data.question || 'Poll';
    ends.textContent = data.endsAt ? `Ends at ${new Date(data.endsAt).toLocaleTimeString()}` : '';
    currentOptions = data.options || [];
    updateVotes(data.votes || data.votes, data.winnerIndexes ?? []);
    root.classList.remove('hidden');
  }

  function updateVotes(votes, winnerIndexes) {
    if (!Array.isArray(votes)) return;
    const total = votes.reduce((sum, n) => sum + (Number(n) || 0), 0);
    const fragment = document.createDocumentFragment();
    for (let i = 0; i < currentOptions.length; i++) {
      const value = votes[i] || 0;
      const pct = total > 0 ? Math.round((value / total) * 100) : 0;
      const optionEl = document.createElement('div');
      optionEl.className = 'option';
      if (winnerIndexes.indexOf(i) >= 0) {
        optionEl.classList.add('winner');
      }
      optionEl.innerHTML =
        '<div class="option-bar" style="width:' +
        pct +
        '%"></div>' +
        '<div class="option-text">' +
        (i + 1) +
        '. ' +
        currentOptions[i] +
        '</div>' +
        '<div class="option-count">' +
        value +
        ' vote' +
        (value === 1 ? '' : 's') +
        ' (' +
        pct +
        '%)</div>';
      fragment.appendChild(optionEl);
    }
    options.innerHTML = '';
    options.appendChild(fragment);
  }

  function renderClosed(data) {
    renderPoll(data);
    ends.textContent = 'Poll closed';
  }

  function reset() {
    root.classList.add('hidden');
  }

  async function init() {
    try {
      const res = await fetch('/overlays/poll/state');
      if (!res.ok) return;
      const snapshot = await res.json();
      renderPoll(snapshot);
    } catch {
      // no open poll on load
    }
  }

  streamtool.ready(() => {
    void init();

    streamtool.on('poll.open', (_event, data) => {
      renderPoll(data);
    });

    streamtool.on('poll.update', (_event, data) => {
      if (data.options && Array.isArray(data.options)) {
        currentOptions = data.options;
      }
      updateVotes(data.votes, []);
      root.classList.remove('hidden');
    });

    streamtool.on('poll.close', (_event, data) => {
      renderClosed(data);
    });

    streamtool.on('poll.cancel', () => {
      reset();
    });
  });
})();
