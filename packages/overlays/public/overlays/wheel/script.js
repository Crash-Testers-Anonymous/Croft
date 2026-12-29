(() => {
  const canvas = document.getElementById('wheel');
  const ctx = canvas.getContext('2d');
  const title = document.getElementById('title');
  const result = document.getElementById('result');
  const TURN = Math.PI * 2;
  let frame = 0;

  function draw(slices, rotation) {
    const mid = canvas.width / 2;
    const radius = mid - 8;
    const total = slices.reduce((sum, s) => sum + s.weight, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.translate(mid, mid);
    ctx.rotate(rotation);
    let from = 0;
    for (const slice of slices) {
      const size = (slice.weight / total) * TURN;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, radius, from, from + size);
      ctx.closePath();
      ctx.fillStyle = slice.color;
      ctx.fill();
      ctx.strokeStyle = streamtool.theme.dark;
      ctx.lineWidth = 3;
      ctx.stroke();
      // Labels on slivers would only overlap.
      if (size > 0.07) {
        ctx.save();
        ctx.rotate(from + size / 2);
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.font = `800 ${size > 0.3 ? 30 : 20}px system-ui, sans-serif`;
        ctx.lineWidth = 6;
        ctx.strokeText(slice.label, radius - 24, 0, radius * 0.7);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(slice.label, radius - 24, 0, radius * 0.7);
        ctx.restore();
      }
      from += size;
    }
    ctx.restore();
    ctx.beginPath();
    ctx.arc(mid, mid, 48, 0, TURN);
    ctx.fillStyle = streamtool.theme.dark;
    ctx.fill();
    ctx.lineWidth = 8;
    ctx.strokeStyle = streamtool.theme.accent;
    ctx.stroke();
  }

  /** The rotation that leaves the winning slice under the pointer at the top. */
  function restingAngle(state) {
    const total = state.slices.reduce((sum, s) => sum + s.weight, 0);
    const before = state.slices.slice(0, state.winner).reduce((sum, s) => sum + s.weight, 0);
    // Stop a little off centre, the same way for every screen showing this round.
    const offset = 0.2 + ((state.roundId * 37) % 60) / 100;
    const at = ((before + state.slices[state.winner].weight * offset) / total) * TURN;
    return TURN * 6 - Math.PI / 2 - at;
  }

  function stop() {
    cancelAnimationFrame(frame);
  }

  Games.round('wheel', {
    clear: stop,
    render(state) {
      stop();
      title.textContent = state.wheel || 'Prize wheel';
      const target = restingAngle(state);
      result.classList.toggle('on', state.status === 'done');
      if (state.status !== 'open') {
        draw(state.slices, target);
        if (state.status === 'done') {
          result.replaceChildren(Games.el('div', 'big win pop', state.prize));
          Games.sounds.win();
        }
        return;
      }
      const total = state.spinSeconds * 1000;
      const remaining = Math.min(total, Games.secondsLeft(state.endsAt) * 1000);
      const started = performance.now() - (total - remaining);
      let lastTick = 0;
      const step = (now) => {
        const t = Math.min(1, (now - started) / total);
        const angle = target * (1 - (1 - t) ** 3);
        draw(state.slices, angle);
        const tick = Math.floor(angle / (TURN / 12));
        if (tick !== lastTick) {
          lastTick = tick;
          Games.sounds.tick();
        }
        if (t < 1) frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    },
  });
})();
