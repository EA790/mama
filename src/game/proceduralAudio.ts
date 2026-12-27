/**
 * TSBE Phase A4 — Procedural Web Audio Router for Stories of Empires.
 *
 * Replaces legacy standalone `src/audio/engine.ts` & `mix.ts` by routing
 * 3 synthesized historical music beds (`menu`, `story`, `battle`) and
 * 7 procedural SFX cues through Web Audio API gain buses with zero external
 * audio file dependencies. Safe in headless Node/SSR environments.
 */

export type GameMusicBed = 'none' | 'menu' | 'story' | 'battle';
export type GameSfxKind = 'tap' | 'select' | 'march' | 'hit' | 'coin' | 'deny' | 'victory';

interface BedSpec {
  bpm: number;
  droneHz: number;
  notesMidi: number[];
  wave: OscillatorType;
}

const BED_SPECS: Record<Exclude<GameMusicBed, 'none'>, BedSpec> = {
  // D Dorian ceremonial brass/harp pulse
  menu: { bpm: 64, droneHz: 73.42, notesMidi: [62, 65, 69, 67, 65, 64, 62, 60], wave: 'triangle' },
  // A Phrygian / chronicle contemplative motif
  story: { bpm: 72, droneHz: 110.0, notesMidi: [57, 60, 64, 65, 64, 62, 60, 57], wave: 'sine' },
  // D Minor tactical war march
  battle: { bpm: 108, droneHz: 73.42, notesMidi: [50, 50, 57, 53, 50, 55, 53, 52], wave: 'sawtooth' },
};

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export class StoriesProceduralAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicBus: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private droneOsc: OscillatorNode | null = null;
  private droneGain: GainNode | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stepIdx = 0;
  private bed: GameMusicBed = 'none';
  private muted = false;
  private volume = 0.6;

  isSupported(): boolean {
    return typeof window !== 'undefined' && ('AudioContext' in window || 'webkitAudioContext' in window);
  }

  isMuted(): boolean {
    return this.muted;
  }

  getBed(): GameMusicBed {
    return this.bed;
  }

  private ensureContext(): AudioContext | null {
    if (!this.isSupported()) return null;
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctor();
      this.ctx = ctx;

      this.masterGain = ctx.createGain();
      this.musicBus = ctx.createGain();
      this.sfxBus = ctx.createGain();

      this.masterGain.gain.value = this.muted ? 0 : this.volume;
      this.musicBus.gain.value = 0.22;
      this.sfxBus.gain.value = 0.45;

      this.musicBus.connect(this.masterGain);
      this.sfxBus.connect(this.masterGain);
      this.masterGain.connect(ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : this.volume, this.ctx.currentTime, 0.04);
    }
  }

  setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx && !this.muted) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.04);
    }
  }

  setBed(next: GameMusicBed): void {
    if (this.bed === next) return;
    this.bed = next;
    this.stopScheduler();
    if (next === 'none' || !this.isSupported()) return;

    const ctx = this.ensureContext();
    if (!ctx || !this.musicBus) return;
    const spec = BED_SPECS[next];

    // Warm low drone
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = next === 'battle' ? 420 : 280;

    const drone = ctx.createOscillator();
    const dGain = ctx.createGain();
    drone.type = 'triangle';
    drone.frequency.setValueAtTime(spec.droneHz, ctx.currentTime);
    dGain.gain.setValueAtTime(0.001, ctx.currentTime);
    dGain.gain.linearRampToValueAtTime(0.14, ctx.currentTime + 0.6);
    drone.connect(filter);
    filter.connect(dGain);
    dGain.connect(this.musicBus);
    drone.start();
    this.droneOsc = drone;
    this.droneGain = dGain;

    this.stepIdx = 0;
    const intervalMs = Math.round((60 / spec.bpm) * 1000);
    this.timer = setInterval(() => {
      if (!this.ctx || !this.musicBus || this.muted) return;
      const midi = spec.notesMidi[this.stepIdx % spec.notesMidi.length];
      this.stepIdx += 1;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const lp = this.ctx.createBiquadFilter();
      const env = this.ctx.createGain();
      osc.type = spec.wave;
      osc.frequency.setValueAtTime(midiToHz(midi), now);
      lp.type = 'lowpass';
      lp.frequency.value = next === 'battle' ? 900 : 1200;
      env.gain.setValueAtTime(0.001, now);
      env.gain.linearRampToValueAtTime(0.16, now + 0.04);
      env.gain.exponentialRampToValueAtTime(0.001, now + Math.max(0.25, (60 / spec.bpm) * 0.85));
      osc.connect(lp);
      lp.connect(env);
      env.connect(this.musicBus);
      osc.start(now);
      osc.stop(now + 1.0);
    }, intervalMs);
  }

  playSfx(kind: GameSfxKind): boolean {
    if (this.muted) return false;
    const ctx = this.ensureContext();
    if (!ctx || !this.sfxBus) return false;
    const now = ctx.currentTime;

    const playTone = (
      type: OscillatorType,
      fStart: number,
      fEnd: number,
      dur: number,
      peak: number,
      delay = 0,
    ) => {
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(fStart, now + delay);
      if (fEnd !== fStart) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, fEnd), now + delay + dur);
      }
      env.gain.setValueAtTime(0.001, now + delay);
      env.gain.linearRampToValueAtTime(peak, now + delay + 0.012);
      env.gain.exponentialRampToValueAtTime(0.001, now + delay + dur);
      osc.connect(env);
      env.connect(this.sfxBus!);
      osc.start(now + delay);
      osc.stop(now + delay + dur + 0.02);
    };

    switch (kind) {
      case 'tap':
        playTone('triangle', 540, 420, 0.055, 0.14);
        break;
      case 'select':
        playTone('triangle', 440, 587.33, 0.11, 0.18);
        break;
      case 'coin':
        playTone('sine', 784, 1046.5, 0.12, 0.18);
        playTone('sine', 1046.5, 1318.5, 0.14, 0.14, 0.06);
        break;
      case 'march':
        playTone('sine', 135, 58, 0.11, 0.25);
        break;
      case 'hit':
        playTone('sawtooth', 180, 62, 0.14, 0.22);
        break;
      case 'deny':
        playTone('triangle', 220, 165, 0.16, 0.18);
        break;
      case 'victory':
        playTone('triangle', 440, 440, 0.16, 0.2, 0);
        playTone('triangle', 554.37, 554.37, 0.16, 0.2, 0.11);
        playTone('triangle', 659.25, 659.25, 0.34, 0.24, 0.22);
        break;
    }
    return true;
  }

  private stopScheduler(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.droneOsc && this.droneGain && this.ctx) {
      try {
        this.droneGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.08);
        this.droneOsc.stop(this.ctx.currentTime + 0.2);
      } catch {
        // Already stopped
      }
    }
    this.droneOsc = null;
    this.droneGain = null;
  }

  dispose(): void {
    this.stopScheduler();
    this.bed = 'none';
  }
}
