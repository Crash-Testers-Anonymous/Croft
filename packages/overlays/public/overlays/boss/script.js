(() => {
  const $ = (id) => document.getElementById(id);
  const boss = $('boss');

  Games.round('boss', {
    second(state) {
      $('timer').textContent = `${Games.secondsLeft(state.endsAt)}s`;
    },
    render(state, previous) {
      $('name').textContent = state.name;
      $('fill').style.width = `${(100 * state.hp) / state.maxHp}%`;
      $('hp').textContent = `${state.hp} / ${state.maxHp}`;
      boss.classList.toggle('down', state.phase === 'won');
      $('timer').textContent = state.status === 'open' ? `${Games.secondsLeft(state.endsAt)}s` : '';
      const hit = $('hit');
      const list = state.phase === 'won' ? state.rewards : state.top;
      $('top').replaceChildren(
        ...(list || []).map((row) => {
          const li = Games.el('li');
          li.append(
            Games.el('span', '', row.name),
            Games.el('span', 'win', state.phase === 'won' ? `+${row.points}` : row.damage),
          );
          return li;
        }),
      );
      if (state.phase === 'won') {
        hit.className = 'big win pop';
        hit.textContent = 'Defeated! Rewards:';
        Games.sounds.win();
      } else if (state.phase === 'escaped') {
        hit.className = 'big lose pop';
        hit.textContent = 'It got away!';
        Games.sounds.lose();
      } else if (state.phase === 'cancelled') {
        hit.className = 'sub';
        hit.textContent = 'The fight was called off.';
      } else if (state.lastHit) {
        hit.className = 'sub pop';
        hit.textContent = `${state.lastHit.name} hits for ${state.lastHit.damage}!`;
        if (previous) {
          boss.classList.remove('shake');
          void boss.getBoundingClientRect();
          boss.classList.add('shake');
          Games.sounds.hit();
        }
      } else {
        hit.className = 'sub';
        hit.textContent = 'Type !attack to fight';
        Games.sounds.start();
      }
    },
  });
})();
