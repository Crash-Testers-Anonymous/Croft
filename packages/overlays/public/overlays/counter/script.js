(() => {
  var nameEl = document.getElementById('name');
  var valueEl = document.getElementById('value');
  // Which counter to show — set via ?id=<counterId> on the browser source URL, since a stream
  // can have several counters (deaths, wins, ...) all sharing this one overlay template.
  var counterId = Number(new URLSearchParams(location.search).get('id'));

  function render(name, value) {
    nameEl.textContent = name || '';
    valueEl.textContent = value;
    valueEl.classList.remove('bump');
    // Force reflow so re-adding the class retriggers the animation on every update, not just the first.
    void valueEl.offsetWidth;
    valueEl.classList.add('bump');
  }

  streamtool.ready(() => {
    if (!Number.isInteger(counterId)) {
      nameEl.textContent = "Set ?id=<counter id> in this overlay's URL";
      return;
    }
    fetch(`/overlays/counter/value?id=${counterId}`)
      .then((res) => res.json())
      .then((data) => {
        if (data && typeof data.value === 'number') render(data.name, data.value);
      })
      .catch(() => {});
  });

  streamtool.on('counter.update', (event) => {
    if (event.data.counterId !== counterId) return;
    render(event.data.name, event.data.value);
  });
})();
