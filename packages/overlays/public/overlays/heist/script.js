(() => {
  const $ = (id) => document.getElementById(id);
  const STEP_MS = 3000;
  let timers = [];

  function clear() {
    for (const t of timers) clearTimeout(t);
    timers = [];
  }

  function row(left, right, className) {
    const li = Games.el('li');
    li.append(Games.el('span', '', left), Games.el('span', className, right));
    return li;
  }

  function results(state) {
    const won = state.results.some((r) => r.escaped);
    $('status').className = `big pop ${won ? 'win' : 'lose'}`;
    $('status').textContent = won ? 'They got out!' : 'Everyone was caught!';
    $('crew').replaceChildren(
      ...state.results.map((r) =>
        row(r.name, r.escaped ? `+${r.payout}` : 'caught', r.escaped ? 'win' : 'lose'),
      ),
    );
  }

  Games.round('heist', {
    clear,
    second(state) {
      $('timer').textContent =
        state.phase === 'joining' ? `Leaving in ${Games.secondsLeft(state.endsAt)}s` : '';
    },
    render(state, previous) {
      clear();
      const status = $('status');
      const story = state.events || [];
      $('timer').textContent = '';
      if (state.phase === 'joining') {
        $('story').replaceChildren();
        status.className = 'sub';
        status.textContent = `Pot: ${state.pot} — type !heist <points> to join`;
        $('crew').replaceChildren(...state.crew.map((m) => row(m.name, m.stake)));
        if (!previous) Games.sounds.start();
        else Games.sounds.tick();
      } else if (state.phase === 'escaping') {
        status.className = 'sub';
        status.textContent = 'The job is on...';
        $('story').replaceChildren();
        story.forEach((text, i) => {
          timers.push(
            setTimeout(() => {
              const li = Games.el('li', 'pop', text);
              $('story').append(li);
              Games.sounds.hit();
            }, i * STEP_MS),
          );
        });
        timers.push(
          setTimeout(() => {
            results(state);
            (state.results.some((r) => r.escaped) ? Games.sounds.win : Games.sounds.lose)();
          }, story.length * STEP_MS),
        );
      } else if (state.phase === 'over') {
        $('story').replaceChildren(...story.map((text) => Games.el('li', '', text)));
        results(state);
      } else {
        status.className = 'big lose';
        status.textContent =
          state.phase === 'called-off' ? 'Not enough crew. Stakes refunded.' : 'Heist cancelled.';
        $('story').replaceChildren();
      }
    },
  });
})();
