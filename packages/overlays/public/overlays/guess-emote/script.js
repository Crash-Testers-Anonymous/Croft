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

  // The server sends the emote's shadow while the round is open and the full emote afterwards. One
  // without a shape comes as blocks that get finer: asking again every two seconds picks that up.
  function picture(state) {
    // A cancelled round has no picture any more.
    if (state.phase === 'cancelled') return $('image').removeAttribute('src');
    const step = state.status === 'open' ? Math.ceil(Games.secondsLeft(state.endsAt) / 2) : '';
    const src = `${state.image}?phase=${state.phase}&step=${step}`;
    if ($('image').getAttribute('src') !== src) $('image').src = src;
  }

  const second = (state) => {
    $('timer').textContent = `${Games.secondsLeft(state.endsAt)}s`;
    picture(state);
  };

  Games.round('guess-emote', {
    second,
    clear() {
      $('image').removeAttribute('src');
    },
    render(state, previous) {
      picture(state);
      finish(state);
      if (state.status === 'open' && !previous) Games.sounds.start();
    },
  });
})();
