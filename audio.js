/* Synthesized sound effects for the physical-game feel. No audio files needed. */
window.BattleshipAudio = (() => {
  let context = null;
  let output = null;
  let unlocked = false;

  function unlock() {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;

    if (!context) {
      context = new AudioContextClass();
      output = context.createGain();
      output.gain.value = 0.62;
      output.connect(context.destination);
    }
    unlocked = true;
    if (context.state === "suspended") context.resume().catch(() => {});
  }

  function envelope(gain, start, peak, duration) {
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(peak, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  }

  function tone(start, duration, peak, type, frequency, endFrequency) {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, start);
    oscillator.frequency.exponentialRampToValueAtTime(endFrequency, start + duration);
    envelope(gain, start, peak, duration);
    oscillator.connect(gain);
    gain.connect(output);
    oscillator.start(start);
    oscillator.stop(start + duration + 0.02);
  }

  function noise(start, duration, peak, filterType, frequency, endFrequency) {
    const source = context.createBufferSource();
    const buffer = context.createBuffer(1, Math.ceil(context.sampleRate * duration), context.sampleRate);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    source.buffer = buffer;

    const filter = context.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(frequency, start);
    filter.frequency.exponentialRampToValueAtTime(endFrequency, start + duration);

    const gain = context.createGain();
    envelope(gain, start, peak, duration);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(output);
    source.start(start);
    source.stop(start + duration + 0.02);
  }

  function miss(start) {
    // A broad splash, a low plop, and a few falling droplets.
    noise(start, 0.7, 0.24, "bandpass", 1800, 260);
    tone(start, 0.32, 0.09, "sine", 220, 70);
    for (let i = 0; i < 3; i++) {
      tone(start + 0.08 + i * 0.07, 0.14, 0.025, "sine", 650 + i * 120, 260 + i * 35);
    }
  }

  function hit(start) {
    // Layered blast, low boom, and metallic debris.
    noise(start, 0.62, 0.38, "lowpass", 3200, 140);
    noise(start + 0.025, 0.22, 0.16, "highpass", 1600, 450);
    tone(start, 0.48, 0.3, "sine", 125, 32);
    tone(start, 0.18, 0.13, "square", 220, 65);
    tone(start + 0.1, 0.32, 0.055, "triangle", 90, 42);
  }

  function sink(start) {
    // A long hull groan, water rush, and rising bubbles.
    noise(start, 1.65, 0.16, "lowpass", 650, 55);
    tone(start, 1.8, 0.18, "sawtooth", 115, 24);
    tone(start + 0.08, 1.25, 0.07, "triangle", 72, 28);
    noise(start + 0.18, 0.75, 0.1, "bandpass", 1000, 180);
    for (let i = 0; i < 7; i++) {
      tone(start + 0.12 + i * 0.16, 0.13, 0.028, "sine", 380 + i * 65, 150 + i * 25);
    }
  }

  function warning(start) {
    // A two-tone emergency horn for a ship with one hit remaining.
    tone(start, 0.58, 0.12, "sawtooth", 196, 174);
    tone(start, 0.58, 0.075, "triangle", 294, 261);
    tone(start + 0.64, 0.46, 0.11, "sawtooth", 174, 146);
    tone(start + 0.64, 0.46, 0.065, "triangle", 261, 233);
  }

  function play(kind, delay = 0) {
    if (!unlocked || !context) return;

    const startSound = () => {
      if (context.state !== "running") return;
      const start = context.currentTime + 0.01 + delay;
      if (kind === "sink") sink(start);
      else if (kind === "hit") hit(start);
      else if (kind === "warning") warning(start);
      else miss(start);
    };

    if (context.state === "suspended") context.resume().then(startSound).catch(() => {});
    else startSound();
  }

  function playShot(shot) {
    if (!shot) return;
    play(shot.sunk ? "sink" : shot.hit ? "hit" : "miss");
  }

  function playWarning() {
    play("warning", 0.35);
  }

  // Browsers only allow audio to start after a user gesture.
  document.addEventListener("pointerdown", unlock, { passive: true });
  document.addEventListener("keydown", unlock);

  return { unlock, play, playShot, playWarning };
})();
