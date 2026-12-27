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

  Games.round('trivia', {
    second,
    render(state, previous) {
      $('category').textContent = state.category;
      $('question').textContent = state.question;
      $('options').replaceChildren(
        ...state.options.map((text, i) =>
          Games.el(
            'div',
            `option${state.answerIndex === i ? ' right pop' : ''}`,
            `${'ABCD'[i]}. ${text}`,
          ),
        ),
      );
      finish(state);
      if (state.status === 'open' && !previous) Games.sounds.start();
    },
  });
})();
