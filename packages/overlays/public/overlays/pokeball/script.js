/**
 * Shows the active Pokemon (picked on the dashboard's Pokeball page). Changing it recalls the old
 * one, wobbles the ball and releases the new one. Empty = the closed ball waits on screen.
 *   { type: 'pokeball.active', data: { pokemon: { id, name } | null } }
 */
(() => {
  var stage = document.getElementById('stage');
  var sprite = document.getElementById('sprite');
  var nameEl = document.getElementById('name');
  var wanted = null;
  var shownId = null;
  var busy = false;
  var next = null;

  var sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  var load = (src) =>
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
      next = wanted;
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

  function show(pokemon) {
    wanted = pokemon;
    animate();
  }

  streamtool.on('pokeball.active', (event) => show(event.data.pokemon));
  streamtool.ready(() => {
    fetch('/overlays/pokeball/state')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((body) => show(body.pokemon))
      .catch((err) => console.error('pokeball: could not read the state', err));
  });
})();
