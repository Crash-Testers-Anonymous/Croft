/**
 * "This is not an airport": a split-flap departures board for somebody who announces that they
 * leave. Mods type "!airport name" ("!airport off" takes it away early).
 * Idea: https://github.com/ChiefGyk3D/thisisnotanairport.com
 *   { type: 'departure.show', data: { name } } and { type: 'departure.hide' }
 */
(() => {
  const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const CELLS = 16;
  const board = document.getElementById('board');
  const rows = document.getElementById('rows');
  let options = { title: '', subtitle: '', destinations: [], seconds: 12 };
  let hideTimer = null;
  let spin = null;

  const pick = (list) => list[Math.floor(Math.random() * list.length)];

  function addRow(label) {
    const row = document.createElement('div');
    row.className = 'row';
    const text = document.createElement('div');
    text.className = 'label';
    text.textContent = label;
    const flaps = document.createElement('div');
    flaps.className = 'flaps';
    const cells = Array.from({ length: CELLS }, () => {
      const cell = document.createElement('div');
      cell.className = 'flap';
      flaps.append(cell);
      return cell;
    });
    row.append(text, flaps);
    rows.append(row);
    return cells;
  }
  const passenger = addRow('Passenger');
  const destination = addRow('To');
  const status = addRow('Status');

  /** Every flap turns through random letters and stops on its own, left to right. */
  function turn(lines) {
    clearInterval(spin);
    const flaps = lines.flatMap(([cells, text]) => {
      const letters = [...String(text).toUpperCase()].slice(0, CELLS);
      return cells.map((cell, i) => ({ cell, letter: letters[i] ?? '', stop: 8 + i * 2 }));
    });
    let tick = 0;
    spin = setInterval(() => {
      tick++;
      for (const { cell, letter, stop } of flaps) {
        const turning = tick < stop;
        cell.classList.toggle('turning', turning);
        cell.textContent = turning ? pick(LETTERS) : letter;
      }
      if (tick > 8 + CELLS * 2) clearInterval(spin);
    }, 70);
  }

  const hide = () => board.classList.remove('show');

  streamtool.settings((s) => {
    options = s;
    document.getElementById('title').textContent = s.title;
    document.getElementById('subtitle').textContent = s.subtitle;
  });
  streamtool.on('departure.show', ({ data }) => {
    board.classList.add('show');
    turn([
      [passenger, data.name ?? 'Somebody'],
      [destination, pick(options.destinations) ?? 'ANYWHERE ELSE'],
      [status, pick(['FINAL CALL', 'NOW BOARDING', 'GATE CLOSING', 'ONE WAY ONLY'])],
    ]);
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, options.seconds * 1000);
  });
  streamtool.on('departure.hide', hide);
})();
