(() => {
  const $ = (id) => document.getElementById(id);
  function finish(state) {
    const result = $('result');
    $('timer').textContent = state.status === 'open' ? `${Games.secondsLeft(state.endsAt)}s` : '';
    result.className = 'big';
    result.textContent = '';
    if (state.phase === 'won') {
      result.className = 'big win pop';
      result.textContent = `${state.winner} got it: ${state.answer}`;
      Games.sounds.win();
    } else if (state.phase === 'lost') {
      result.className = 'big lose pop';
      result.textContent = `It was: ${state.answer}`;
      Games.sounds.lose();
    } else if (state.phase === 'cancelled') {
      result.textContent = 'Round cancelled.';
    }
  }

  const second = (state) => {
    $('timer').textContent = `${Games.secondsLeft(state.endsAt)}s`;
  };

  Games.round('whos-that-pokemon', {
    second,
    clear() {
      $('image').removeAttribute('src');
    },
    render(state, previous) {
      // The same address serves the puzzle while open and the full picture afterwards.
      const src = `${state.image}?phase=${state.phase}`;
      // A cancelled round has no picture any more.
      if (state.phase === 'cancelled') $('image').removeAttribute('src');
      else if ($('image').getAttribute('src') !== src) $('image').src = src;
      finish(state);
      if (state.status === 'open' && !previous) Games.sounds.start();
    },
  });
})();
