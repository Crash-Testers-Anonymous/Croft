/**
 * Bingo board browser source — driven entirely by overlay.trigger pushes from core's
 * game.bingo_new/game.bingo_mark action steps (packages/core/src/plugins/builtin/games.ts), same
 * as the counter overlay's pattern. On load, fetches the current board snapshot from
 * /overlays/bingo/board (in case a board is already in progress when this browser source
 * connects); after that, bingo.new/bingo.mark/bingo.win pushes keep it live.
 *
 * Recognized event types:
 *   bingo.new  — data: { squares } — full board replaced (fresh !bingonew draw)
 *   bingo.mark — data: { squares } — one square newly marked, no win yet
 *   bingo.win  — data: { squares } — the winning mark; shows the BINGO banner for WIN_VISIBLE_MS
 */
(() => {
  var boardEl = document.getElementById('board');
  var winEl = document.getElementById('win');
  var WIN_VISIBLE_MS = 8000;
  var winTimer = null;

  function render(squares) {
    boardEl.innerHTML = '';
    var i, square, div;
    for (i = 0; i < squares.length; i++) {
      square = squares[i];
      div = document.createElement('div');
      div.className = 'bingo-square';
      if (square === null) {
        div.className += ' free';
        div.textContent = 'FREE';
      } else {
        div.textContent = square.text;
        if (square.marked) div.className += ' marked';
      }
      boardEl.appendChild(div);
    }
  }

  function showWin() {
    winEl.classList.add('showing');
    if (winTimer) clearTimeout(winTimer);
    winTimer = setTimeout(() => {
      winEl.classList.remove('showing');
    }, WIN_VISIBLE_MS);
  }

  streamtool.ready(() => {
    fetch('/overlays/bingo/board')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && Array.isArray(data.squares)) render(data.squares);
      })
      .catch(() => {});
  });

  streamtool.on('bingo.new', (event) => {
    winEl.classList.remove('showing');
    if (Array.isArray(event.data.squares)) render(event.data.squares);
  });

  streamtool.on('bingo.mark', (event) => {
    if (Array.isArray(event.data.squares)) render(event.data.squares);
  });

  streamtool.on('bingo.win', (event) => {
    if (Array.isArray(event.data.squares)) render(event.data.squares);
    showWin();
  });
})();
