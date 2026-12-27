/**
 * TSBE Phase A3 — Web Audio Host Bridge + DSP Rack + Standard MIDI File (SMF) Parser.
 *
 * Mirrors `tsbe-studio/src/audio_dsp.rs` & `tsbe-studio/src/midi.rs`:
 *   - Real Web Audio API (`AudioContext`) stereo/spatial output with Biquad EQ,
 *     Bass Boost low-shelf, Convolver Reverb, DynamicsCompressor/Limiter,
 *     HRTF PannerNode spatialization, and dry UI cues.
 *   - Pure TypeScript Standard MIDI File (Format 0/1) parser honoring running status
 *     and tempo-map meta events (`0xFF 0x51`) so MIDI playback works live in Studio
 *     and passes deterministic unit tests in Node/CI.
 */

export interface MidiNoteEvent {
  track: number;
  channel: number;
  note: number;
  velocity: number;
  startSec: number;
  durationSec: number;
}

export interface ParsedMidiFile {
  format: number;
  division: number;
  notes: MidiNoteEvent[];
  programChanges: Array<{ track: number; channel: number; program: number }>;
  durationSec: number;
}

export interface AudioDspParams {
  masterGain: number;
  eqLowDb: number;
  eqMidDb: number;
  eqHighDb: number;
  bassBoostDb: number;
  reverbMix: number;
  compressorThresholdDb: number;
  spatialX: number;
  spatialY: number;
  spatialZ: number;
  surroundMode: 'stereo' | 'hrtf' | 'ambisonics' | '5.1' | '7.1';
}

export const DEFAULT_AUDIO_DSP_PARAMS: AudioDspParams = {
  masterGain: 0.72,
  eqLowDb: 1.5,
  eqMidDb: 0,
  eqHighDb: 1.0,
  bassBoostDb: 2.5,
  reverbMix: 0.22,
  compressorThresholdDb: -12,
  spatialX: 0.8,
  spatialY: 0.3,
  spatialZ: -1.4,
  surroundMode: 'hrtf',
};

/* -------------------------------------------------------------------------- */
/*  Standard MIDI File Parser (mirrors tsbe-studio/src/midi.rs)               */
/* -------------------------------------------------------------------------- */

export function parseStandardMidi(bytes: Uint8Array): ParsedMidiFile {
  let at = 0;
  const u8 = (): number => {
    if (at >= bytes.length) throw new Error('unexpected end of MIDI file');
    return bytes[at++];
  };
  const u16 = (): number => (u8() << 8) | u8();
  const u32 = (): number => ((u16() << 16) | u16()) >>> 0;
  const take = (len: number): Uint8Array => {
    if (at + len > bytes.length) throw new Error('truncated MIDI chunk');
    const slice = bytes.subarray(at, at + len);
    at += len;
    return slice;
  };
  const readVlq = (buf: Uint8Array, ref: { pos: number }): number => {
    let value = 0;
    for (let i = 0; i < 4; i++) {
      if (ref.pos >= buf.length) throw new Error('unexpected end of VLQ');
      const b = buf[ref.pos++];
      value = (value << 7) | (b & 0x7f);
      if ((b & 0x80) === 0) return value;
    }
    throw new Error('variable-length quantity too long');
  };

  let foundHeader = false;
  let format = 1;
  let division = 480;
  let usPerBeat = 500_000;
  let durationSec = 0;
  const notes: MidiNoteEvent[] = [];
  const programChanges: Array<{ track: number; channel: number; program: number }> = [];
  let trackIdx = 0;

  while (at + 8 <= bytes.length) {
    const tag = String.fromCharCode(u8(), u8(), u8(), u8());
    const len = u32();
    if (tag === 'MThd') {
      foundHeader = true;
      format = u16();
      u16(); // track count
      division = Math.max(1, u16());
      if (len > 6) take(len - 6);
    } else if (tag === 'MTrk') {
      const track = take(len);
      const ref = { pos: 0 };
      let tick = 0;
      let runningStatus = 0;
      let curTimeSec = 0;
      const open: Array<{ channel: number; note: number; velocity: number; startSec: number }> = [];

      while (ref.pos < track.length) {
        const deltaTicks = readVlq(track, ref);
        tick += deltaTicks;
        curTimeSec += (deltaTicks / division) * (usPerBeat / 1_000_000);
        if (curTimeSec > durationSec) durationSec = curTimeSec;

        let byte = track[ref.pos++];
        if ((byte & 0x80) === 0) {
          // Running status
          ref.pos -= 1;
          if (runningStatus === 0) throw new Error('running status with no prior status byte');
          byte = runningStatus;
        } else if (byte < 0xf0) {
          runningStatus = byte;
        }

        const kind = byte & 0xf0;
        const channel = byte & 0x0f;
        if (kind === 0x90) {
          const note = track[ref.pos++];
          const velocity = track[ref.pos++];
          if (velocity === 0) {
            const idx = open.findIndex((o) => o.channel === channel && o.note === note);
            if (idx !== -1) {
              const started = open.splice(idx, 1)[0];
              notes.push({
                track: trackIdx,
                channel,
                note,
                velocity: started.velocity,
                startSec: Number(started.startSec.toFixed(4)),
                durationSec: Number(Math.max(0.01, curTimeSec - started.startSec).toFixed(4)),
              });
            }
          } else {
            open.push({ channel, note, velocity, startSec: curTimeSec });
          }
        } else if (kind === 0x80) {
          const note = track[ref.pos++];
          ref.pos++; // release velocity
          const idx = open.findIndex((o) => o.channel === channel && o.note === note);
          if (idx !== -1) {
            const started = open.splice(idx, 1)[0];
            notes.push({
              track: trackIdx,
              channel,
              note,
              velocity: started.velocity,
              startSec: Number(started.startSec.toFixed(4)),
              durationSec: Number(Math.max(0.01, curTimeSec - started.startSec).toFixed(4)),
            });
          }
        } else if (kind === 0xc0) {
          const program = track[ref.pos++];
          programChanges.push({ track: trackIdx, channel, program });
        } else if (kind === 0xd0) {
          ref.pos += 1;
        } else if (kind === 0xa0 || kind === 0xb0 || kind === 0xe0) {
          ref.pos += 2;
        } else if (byte === 0xff) {
          const metaType = track[ref.pos++];
          const metaLen = readVlq(track, ref);
          if (metaType === 0x51 && metaLen === 3) {
            usPerBeat =
              (track[ref.pos] << 16) | (track[ref.pos + 1] << 8) | track[ref.pos + 2];
          }
          ref.pos += metaLen;
        } else if (byte === 0xf0 || byte === 0xf7) {
          const syxLen = readVlq(track, ref);
          ref.pos += syxLen;
        }
      }
      void tick;
      trackIdx += 1;
    } else {
      take(len);
    }
  }

  if (!foundHeader) throw new Error('missing MThd MIDI header');
  notes.sort((a, b) => a.startSec - b.startSec);
  return {
    format,
    division,
    notes,
    programChanges,
    durationSec: Number(durationSec.toFixed(4)),
  };
}

/** Builds a real Standard MIDI File byte buffer (with tempo map + running status) for testing & demo playback. */
export function buildDemoMidiBytes(): Uint8Array {
  // MThd: format 0, 1 track, division 480
  const header = [
    0x4d, 0x54, 0x68, 0x64,
    0x00, 0x00, 0x00, 0x06,
    0x00, 0x00,
    0x00, 0x01,
    0x01, 0xe0,
  ];
  // Track events: Tempo 120 BPM (500,000 us = 0x07A120), then 4-note arpeggio using running status!
  const trackData = [
    0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20, // 120 BPM
    0x00, 0xc0, 0x00,                         // Program change ch 0 -> 0
    0x00, 0x90, 60, 100,                      // C4 on
    0x81, 0x70, 60, 0,                        // running status C4 off (240 ticks = 0.25s)
    0x00, 64, 104,                            // running status E4 on
    0x81, 0x70, 64, 0,                        // E4 off
    0x00, 67, 108,                            // G4 on
    0x81, 0x70, 67, 0,                        // G4 off
    0x00, 72, 114,                            // C5 on
    0x83, 0x60, 72, 0,                        // C5 off (480 ticks = 0.5s)
    0x00, 0xff, 0x2f, 0x00,                   // End of track
  ];
  const trkLen = trackData.length;
  const trackHeader = [
    0x4d, 0x54, 0x72, 0x6b,
    (trkLen >>> 24) & 0xff,
    (trkLen >>> 16) & 0xff,
    (trkLen >>> 8) & 0xff,
    trkLen & 0xff,
  ];
  return new Uint8Array([...header, ...trackHeader, ...trackData]);
}

/* -------------------------------------------------------------------------- */
/*  Real-Time DSP Math Helpers (5.1/7.1 Downmix + Spatial Gain)               */
/* -------------------------------------------------------------------------- */

export function downmix51ToStereo(ch: readonly [number, number, number, number, number, number]): [number, number] {
  const c = ch[2] * 0.70710678;
  const lfe = ch[3] * 0.5;
  return [ch[0] + c + lfe + ch[4] * 0.70710678, ch[1] + c + lfe + ch[5] * 0.70710678];
}

export function downmix71ToStereo(
  ch: readonly [number, number, number, number, number, number, number, number],
): [number, number] {
  const c = ch[2] * 0.70710678;
  const lfe = ch[3] * 0.5;
  return [
    ch[0] + c + lfe + ch[4] * 0.70710678 + ch[6] * 0.5,
    ch[1] + c + lfe + ch[5] * 0.70710678 + ch[7] * 0.5,
  ];
}

/* -------------------------------------------------------------------------- */
/*  Live Web Audio API Host Engine                                            */
/* -------------------------------------------------------------------------- */

export class TsbeWebAudioHost {
  private ctx: AudioContext | null = null;
  private masterGainNode: GainNode | null = null;
  private eqLow: BiquadFilterNode | null = null;
  private eqMid: BiquadFilterNode | null = null;
  private eqHigh: BiquadFilterNode | null = null;
  private bassBoost: BiquadFilterNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private panner: PannerNode | null = null;
  private reverbDry: GainNode | null = null;
  private reverbWet: GainNode | null = null;
  private convolver: ConvolverNode | null = null;
  private params: AudioDspParams = { ...DEFAULT_AUDIO_DSP_PARAMS };

  isSupported(): boolean {
    return typeof window !== 'undefined' && ('AudioContext' in window || 'webkitAudioContext' in window);
  }

  private ensureContext(): AudioContext | null {
    if (!this.isSupported()) return null;
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctor();
      this.ctx = ctx;

      this.panner = ctx.createPanner();
      this.panner.panningModel = 'HRTF';
      this.panner.distanceModel = 'inverse';

      this.eqLow = ctx.createBiquadFilter();
      this.eqLow.type = 'lowshelf';
      this.eqLow.frequency.value = 120;

      this.eqMid = ctx.createBiquadFilter();
      this.eqMid.type = 'peaking';
      this.eqMid.frequency.value = 1000;
      this.eqMid.Q.value = 1.1;

      this.eqHigh = ctx.createBiquadFilter();
      this.eqHigh.type = 'highshelf';
      this.eqHigh.frequency.value = 6000;

      this.bassBoost = ctx.createBiquadFilter();
      this.bassBoost.type = 'lowshelf';
      this.bassBoost.frequency.value = 85;

      // Procedural impulse response for Schroeder-style reverb
      this.convolver = ctx.createConvolver();
      const irLen = Math.floor(ctx.sampleRate * 0.9);
      const irBuf = ctx.createBuffer(2, irLen, ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const data = irBuf.getChannelData(ch);
        let seed = ch === 0 ? 1337 : 7331;
        for (let i = 0; i < irLen; i++) {
          seed = (seed * 1664525 + 1013904223) >>> 0;
          const noise = (seed / 0xffffffff) * 2 - 1;
          const decay = Math.pow(1 - i / irLen, 2.8);
          data[i] = noise * decay * 0.35;
        }
      }
      this.convolver.buffer = irBuf;

      this.reverbDry = ctx.createGain();
      this.reverbWet = ctx.createGain();

      this.compressor = ctx.createDynamicsCompressor();
      this.compressor.ratio.value = 6;
      this.compressor.attack.value = 0.004;
      this.compressor.release.value = 0.08;

      this.masterGainNode = ctx.createGain();

      // Wire graph: panner -> EQ -> bassBoost -> (dry + convolver wet) -> compressor -> master -> speakers
      this.panner.connect(this.eqLow);
      this.eqLow.connect(this.eqMid);
      this.eqMid.connect(this.eqHigh);
      this.eqHigh.connect(this.bassBoost);

      this.bassBoost.connect(this.reverbDry);
      this.bassBoost.connect(this.convolver);
      this.convolver.connect(this.reverbWet);

      this.reverbDry.connect(this.compressor);
      this.reverbWet.connect(this.compressor);

      this.compressor.connect(this.masterGainNode);
      this.masterGainNode.connect(ctx.destination);
      this.applyParams(this.params);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  applyParams(next: Partial<AudioDspParams>): AudioDspParams {
    this.params = { ...this.params, ...next };
    if (!this.ctx) return this.params;
    const t = this.ctx.currentTime;
    this.eqLow?.gain.setValueAtTime(this.params.eqLowDb, t);
    this.eqMid?.gain.setValueAtTime(this.params.eqMidDb, t);
    this.eqHigh?.gain.setValueAtTime(this.params.eqHighDb, t);
    this.bassBoost?.gain.setValueAtTime(this.params.bassBoostDb, t);
    this.compressor?.threshold.setValueAtTime(this.params.compressorThresholdDb, t);
    this.masterGainNode?.gain.setValueAtTime(this.params.masterGain, t);
    this.reverbWet?.gain.setValueAtTime(this.params.reverbMix, t);
    this.reverbDry?.gain.setValueAtTime(1 - this.params.reverbMix * 0.5, t);
    if (this.panner) {
      this.panner.panningModel = this.params.surroundMode === 'hrtf' ? 'HRTF' : 'equalpower';
      this.panner.positionX.setValueAtTime(this.params.spatialX, t);
      this.panner.positionY.setValueAtTime(this.params.spatialY, t);
      this.panner.positionZ.setValueAtTime(this.params.spatialZ, t);
    }
    return this.params;
  }

  /** Plays a spatialized 3D tone through the full DSP + HRTF chain. */
  playSpatialCue(freqHz = 330, durationSec = 0.45): boolean {
    const ctx = this.ensureContext();
    if (!ctx || !this.panner) return false;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = 'triangle';
    osc2.type = 'sine';
    osc.frequency.setValueAtTime(freqHz, now);
    osc2.frequency.setValueAtTime(freqHz * 1.5, now);
    env.gain.setValueAtTime(0.001, now);
    env.gain.exponentialRampToValueAtTime(0.28, now + 0.02);
    env.gain.exponentialRampToValueAtTime(0.001, now + durationSec);
    osc.connect(env);
    osc2.connect(env);
    env.connect(this.panner);
    osc.start(now);
    osc2.start(now);
    osc.stop(now + durationSec + 0.02);
    osc2.stop(now + durationSec + 0.02);
    return true;
  }

  /** Plays a crisp dry UI interaction cue (footstep / click / confirm). */
  playUiCue(kind: 'click' | 'footstep' | 'confirm' = 'click'): boolean {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGainNode) return false;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    if (kind === 'footstep') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(145, now);
      osc.frequency.exponentialRampToValueAtTime(52, now + 0.09);
      env.gain.setValueAtTime(0.22, now);
      env.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    } else if (kind === 'confirm') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.setValueAtTime(659.25, now + 0.06);
      env.gain.setValueAtTime(0.18, now);
      env.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    } else {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, now);
      env.gain.setValueAtTime(0.12, now);
      env.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
    }
    osc.connect(env);
    env.connect(this.masterGainNode);
    osc.start(now);
    osc.stop(now + 0.2);
    return true;
  }

  /** Schedules and plays a parsed Standard MIDI File through the live spatial DSP rack. */
  playMidi(midi: ParsedMidiFile): boolean {
    const ctx = this.ensureContext();
    if (!ctx || !this.panner) return false;
    const base = ctx.currentTime + 0.03;
    for (const n of midi.notes) {
      const freq = 440 * Math.pow(2, (n.note - 69) / 12);
      const start = base + n.startSec;
      const dur = Math.max(0.06, n.durationSec);
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      const peak = (n.velocity / 127) * 0.24;
      env.gain.setValueAtTime(0.001, start);
      env.gain.exponentialRampToValueAtTime(Math.max(0.01, peak), start + 0.015);
      env.gain.exponentialRampToValueAtTime(0.001, start + dur);
      osc.connect(env);
      env.connect(this.panner);
      osc.start(start);
      osc.stop(start + dur + 0.02);
    }
    return true;
  }

  getSampleRate(): number {
    return this.ctx?.sampleRate ?? 48_000;
  }
}
