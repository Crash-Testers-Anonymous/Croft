/**
 * A party of six balls (set on the dashboard's Pokeball page). Changing one recalls its old
 * Pokemon, wobbles the ball and releases the new one; the others stay as they are. Empty = the
 * closed ball waits on screen.
 *   { type: 'pokeball.party', data: { party: [{ ball, pokemon: { id, name } | null }, x6] } }
 * ball is an id of shared's POKEBALLS: a PokeAPI item name, or stream for the ball drawn here.
 */
(() => {
  const SIZE = 6;
  const BALL = { width: 320, height: 360 };
  const partyEl = document.getElementById('party');
  const template = document.getElementById('ball-template');
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function createBall() {
    const stage = template.content.firstElementChild.cloneNode(true);
    const sprite = stage.querySelector('.sprite');
    const nameEl = stage.querySelector('.name');
    const halves = stage.querySelectorAll('.picture img');
    partyEl.append(stage);
    let wanted = null;
    let shownId = null;
    let busy = false;

    const load = (src) =>
      new Promise((resolve) => {
        sprite.onload = sprite.onerror = resolve;
        sprite.src = src;
      });

    // One sequence at a time, always ending on the latest pick, however fast they arrive.
    async function animate() {
      if (busy) return;
      busy = true;
      while ((wanted?.id ?? null) !== shownId) {
        if (shownId !== null) {
          stage.classList.remove('open'); // recall
          await sleep(500);
          shownId = null;
        }
        const next = wanted;
        if (!next) continue;
        await load(`/overlays/pokeball/sprite/${next.id}`);
        nameEl.textContent = next.name;
        stage.classList.add('wobble');
        await sleep(900);
        stage.classList.remove('wobble');
        stage.classList.add('open');
        shownId = next.id;
        await sleep(600);
      }
      busy = false;
    }

    return (slot) => {
      const ball = slot?.ball ?? 'stream';
      if (ball !== stage.dataset.ball && ball !== 'stream') {
        for (const half of halves) half.src = `/overlays/pokeball/ball/${ball}`;
      }
      stage.dataset.ball = ball;
      wanted = slot?.pokemon ?? null;
      animate();
    };
  }

  const balls = Array.from({ length: SIZE }, createBall);
  function show(party) {
    for (const [i, set] of balls.entries()) set(party?.[i]);
  }

  let layout = { rows: 'auto', direction: 'horizontal' };

  /** One or two lines, across or down; auto tries them all. */
  function columnChoices() {
    const lines = Number(layout.rows);
    if (!lines) return [6, 3, 2, 1];
    return [layout.direction === 'vertical' ? lines : SIZE / lines];
  }

  // The number of columns that lets the balls be biggest in this browser source.
  function fit() {
    let best = { scale: 0, columns: SIZE };
    for (const columns of columnChoices()) {
      const scale = Math.min(
        innerWidth / (columns * BALL.width),
        innerHeight / ((SIZE / columns) * BALL.height),
      );
      if (scale > best.scale) best = { scale, columns };
    }
    partyEl.style.setProperty('--columns', best.columns);
    partyEl.style.transform = `scale(${best.scale})`;
  }
  addEventListener('resize', fit);
  fit();

  streamtool.settings((s) => {
    layout = s;
    fit();
  });
  streamtool.on('pokeball.party', (event) => show(event.data.party));
  streamtool.ready(() => {
    fetch('/overlays/pokeball/state')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((body) => show(body.party))
      .catch((err) => console.error('pokeball: could not read the state', err));
  });
})();
