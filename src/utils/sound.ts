class SoundEngine {
  private ctx: AudioContext | null = null;
  public enabled = true;

  private getContext(): AudioContext | null {
    if (!this.enabled || typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private tone(freq: number, duration: number, type: OscillatorType = 'sine', gainVal = 0.08, delay = 0) {
    const ctx = this.getContext();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(gainVal, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playDiceRoll() {
    for (let i = 0; i < 4; i++) {
      this.tone(240 + Math.random() * 180, 0.045, 'triangle', 0.06, i * 0.065);
    }
  }

  playStep() {
    this.tone(540, 0.06, 'sine', 0.07);
  }

  playCapture() {
    this.tone(620, 0.09, 'sawtooth', 0.06, 0);
    this.tone(880, 0.14, 'triangle', 0.08, 0.07);
  }

  playHome() {
    this.tone(523.25, 0.12, 'triangle', 0.08, 0);
    this.tone(659.25, 0.12, 'triangle', 0.08, 0.09);
    this.tone(783.99, 0.2, 'triangle', 0.09, 0.18);
  }

  playWin() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, idx) => this.tone(n, 0.24, 'triangle', 0.1, idx * 0.11));
  }

  playUnlock() {
    this.tone(587.33, 0.08, 'sine', 0.07, 0);
    this.tone(880, 0.14, 'sine', 0.08, 0.08);
  }

  playMessageChime() {
    this.tone(784, 0.08, 'sine', 0.05, 0);
    this.tone(1046.5, 0.12, 'sine', 0.06, 0.07);
  }
}

export const soundFX = new SoundEngine();
