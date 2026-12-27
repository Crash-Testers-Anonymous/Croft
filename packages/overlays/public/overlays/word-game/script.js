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

  Games.round('word-game', {
    second,
    render(state, previous) {
      const rows = state.rows || [];
      const lines = [];
      for (let r = 0; r < state.maxRows; r++) {
        const guess = rows[r];
        const line = Games.el('div', `row${guess && r === rows.length - 1 ? ' pop' : ''}`);
        line.append(Games.el('span', 'who', guess ? guess.name : ''));
        for (let i = 0; i < 5; i++) {
          line.append(
            Games.el('span', `tile ${guess ? guess.marks[i] : ''}`, guess ? guess.word[i] : ''),
          );
        }
        lines.push(line);
      }
      $('grid').replaceChildren(...lines);
      finish(state);
      if (state.status === 'open') (previous ? Games.sounds.hit : Games.sounds.start)();
    },
  });
})();
