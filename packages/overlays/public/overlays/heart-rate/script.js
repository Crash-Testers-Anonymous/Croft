(() => {
  var params = new URLSearchParams(window.location.search);
  var dangerThreshold = Number(params.get('danger')) || 160;

  var container = document.getElementById('heart-rate');
  var heart = document.getElementById('heart');
  var bpmValue = document.getElementById('bpm-value');

  streamtool.on('heartrate.update', (event) => {
    var bpm = Number(event.data.bpm);
    if (Number.isNaN(bpm)) return;
    bpmValue.textContent = Math.round(bpm);
    container.classList.toggle('danger', bpm >= dangerThreshold);

    // beat animation speed roughly matches the actual pulse
    var beatDurationS = Math.max(0.3, 60 / bpm);
    heart.style.animationDuration = `${beatDurationS}s`;
  });
})();
