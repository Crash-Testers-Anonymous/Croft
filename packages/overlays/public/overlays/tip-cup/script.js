(() => {
  var cupFill = document.getElementById('cup-fill');
  var totalEl = document.getElementById('total');
  var goalEl = document.getElementById('goal');
  var unitLabelEl = document.getElementById('unit-label');

  function render(total, goal, unitLabel) {
    var percent = goal > 0 ? Math.min(100, (total / goal) * 100) : 0;
    cupFill.style.height = `${percent}%`;
    totalEl.textContent = Math.round(total * 100) / 100;
    goalEl.textContent = Math.round(goal * 100) / 100;
    unitLabelEl.textContent = unitLabel || '';
  }

  streamtool.ready(() => {
    fetch('/overlays/tip-cup/total')
      .then((res) => res.json())
      .then((data) => {
        render(data.total, data.goal, data.unitLabel);
      })
      .catch(() => {});
  });

  streamtool.on('tip-cup.update', (event) => {
    render(event.data.total, event.data.goal, event.data.unitLabel);
  });
})();
