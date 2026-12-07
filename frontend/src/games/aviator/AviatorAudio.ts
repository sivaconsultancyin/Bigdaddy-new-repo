// Lightweight synthesized Aviator game sounds using the Web Audio API.
class AviatorAudioController {
  private ctx: AudioContext | null = null;
  private engineOsc: OscillatorNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;
  public enabled = true;

  private initContext() {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioContextClass = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioContextClass) this.ctx = new AudioContextClass();
    }
    return this.ctx;
  }

  // Call directly from a user gesture (tap/click) to satisfy mobile autoplay policies.
  public unlock() {
    if (!this.enabled) return;
    const ctx = this.initContext();
    if (ctx?.state === 'suspended') void ctx.resume().catch(() => undefined);
  }

  public setEnabled(enabled: boolean) {
    this.enabled = enabled;
    if (!enabled) this.stopFlight();
    else this.unlock();
  }

  public playBetPlaced() {
    if (!this.enabled) return;
    const ctx = this.initContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1450, now);
    osc.frequency.exponentialRampToValueAtTime(850, now + 0.055);
    gain.gain.setValueAtTime(0.12, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.06);
  }

  public startFlight() {
    if (!this.enabled || this.engineOsc) return;
    const ctx = this.initContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    // Keep the fundamental and its harmonics in the range phone speakers can reproduce.
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(132, ctx.currentTime);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1450, ctx.currentTime);
    filter.Q.setValueAtTime(0.7, ctx.currentTime);
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.linearRampToValueAtTime(0.11, ctx.currentTime + 0.35);
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    this.engineOsc = osc;
    this.engineFilter = filter;
    this.engineGain = gain;
  }

  public updateFlight(multiplier: number) {
    if (!this.enabled || !this.engineOsc || !this.ctx) return;
    const now = this.ctx.currentTime;
    const progress = Math.max(0, multiplier - 1);
    const pitch = Math.min(285, 132 + progress * 13);
    this.engineOsc.frequency.setTargetAtTime(pitch, now, 0.12);
    this.engineFilter?.frequency.setTargetAtTime(Math.min(3000, 1450 + progress * 85), now, 0.15);
  }

  public stopFlight() {
    if (!this.ctx || !this.engineOsc) return;
    const now = this.ctx.currentTime;
    const osc = this.engineOsc;
    const gain = this.engineGain;
    gain?.gain.cancelScheduledValues(now);
    gain?.gain.setTargetAtTime(0.0001, now, 0.045);
    this.engineOsc = null;
    this.engineFilter = null;
    this.engineGain = null;
    window.setTimeout(() => {
      try { osc.stop(); } catch { /* already stopped */ }
      osc.disconnect();
    }, 220);
  }

  public playCashout() {
    if (!this.enabled) return;
    const ctx = this.initContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    const now = ctx.currentTime;
    [660, 880, 1108.73].forEach((frequency, index) => {
      const start = now + index * 0.075;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(frequency, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.16, start + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.32);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.33);
    });
  }

  public playCrash() {
    if (!this.enabled) return;
    const ctx = this.initContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const toneGain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(190, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.42);
    toneGain.gain.setValueAtTime(0.2, now);
    toneGain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    osc.connect(toneGain);
    toneGain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.46);

    const length = Math.floor(ctx.sampleRate * 0.28);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length);
    const noise = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter();
    const noiseGain = ctx.createGain();
    noise.buffer = buffer;
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1500, now);
    filter.frequency.exponentialRampToValueAtTime(180, now + 0.28);
    noiseGain.gain.setValueAtTime(0.18, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    noise.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(ctx.destination);
    noise.start(now);
  }

  public playLoss() {
    if (!this.enabled) return;
    const ctx = this.initContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(170, now);
    osc.frequency.exponentialRampToValueAtTime(72, now + 0.2);
    gain.gain.setValueAtTime(0.13, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.21);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.22);
  }
}

export const aviatorAudio = new AviatorAudioController();
