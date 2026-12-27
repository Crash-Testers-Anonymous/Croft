/** Alert sounds synthesised with WebAudio, so they work with nothing uploaded. */
((global) => {
  var context = null;

  // [frequency Hz, start s, length s, waveform]
  var SOUNDS = {
    chime: [
      [880, 0, 0.5, 'sine'],
      [1318.5, 0.12, 0.7, 'sine'],
    ],
    fanfare: [
      [523.25, 0, 0.16, 'square'],
      [659.25, 0.16, 0.16, 'square'],
      [783.99, 0.32, 0.16, 'square'],
      [1046.5, 0.48, 0.6, 'square'],
      [783.99, 0.48, 0.6, 'triangle'],
    ],
    coin: [
      [987.77, 0, 0.09, 'square'],
      [1318.5, 0.09, 0.4, 'square'],
    ],
    pop: [
      [220, 0, 0.08, 'sine'],
      [660, 0.04, 0.1, 'sine'],
    ],
    sparkle: [
      [1568, 0, 0.12, 'triangle'],
      [2093, 0.08, 0.12, 'triangle'],
      [2637, 0.16, 0.12, 'triangle'],
      [3136, 0.24, 0.3, 'triangle'],
    ],
  };

  /** Returns a stop function. volume is 0..1. */
  function play(name, volume) {
    var notes = SOUNDS[name];
    var Ctx = global.AudioContext || global.webkitAudioContext;
    if (!notes || !Ctx || volume <= 0) return () => {};
    context = context || new Ctx();
    if (context.state === 'suspended') context.resume();
    var master = context.createGain();
    master.gain.value = volume * 0.4; // square waves are loud
    master.connect(context.destination);
    var start = context.currentTime + 0.02;
    var ends = 0;
    notes.forEach(([frequency, at, length, type]) => {
      var osc = context.createOscillator();
      var gain = context.createGain();
      osc.type = type;
      osc.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start + at);
      gain.gain.exponentialRampToValueAtTime(1, start + at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + at + length);
      osc.connect(gain).connect(master);
      osc.start(start + at);
      osc.stop(start + at + length);
      ends = Math.max(ends, at + length);
    });
    var timer = setTimeout(() => master.disconnect(), (ends + 0.2) * 1000);
    return () => {
      clearTimeout(timer);
      master.disconnect();
    };
  }

  global.alertSounds = { play, names: Object.keys(SOUNDS) };
})(globalThis);
