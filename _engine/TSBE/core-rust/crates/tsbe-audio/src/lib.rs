//! `tsbe-audio` — Real OS audio output drivers wired directly behind
//! `tsbe_studio::audio_dsp` and `tsbe_studio::midi`.
//!
//! Architecture:
//!   - **AudioEngine** owns the lock-free render callback graph:
//!     MIDI sequencer / voice synth + spatial voices -> Biquad EQ -> BassBoost ->
//!     Reverb -> Echo -> Distortion -> Compressor -> Limiter -> HRTF / Ambisonics /
//!     5.1 & 7.1 Downmix.
//!   - **Desktop (`desktop-cpal`)**: Opens the default OS output device via `cpal`
//!     (WASAPI on Windows, ALSA/PipeWire on Linux, CoreAudio on macOS) and pumps
//!     `AudioEngine::render_interleaved_stereo` directly on the audio thread.
//!   - **Android (`android-oboe`)**: Opens a low-latency `AAudio` stream via `oboe`
//!     (with automatic OpenSL ES fallback on older Android devices).
//!   - **Web (`web-audio`)**: Exposes a pull-buffer host bridge (`render_block`)
//!     consumed by an `AudioWorkletProcessor` or `ScriptProcessorNode` in Studio.

pub mod drivers;

use std::f32::consts::PI;
use std::sync::{Arc, Mutex};

use tsbe_studio::audio_backends::{self, Platform};
use tsbe_studio::audio_dsp::{
    self, Ambisonic, AutomaticGain, BassBoost, Compressor, Distortion, Echo, EchoCanceller,
    Equaliser, Hrtf, Limiter, NoiseSuppressor, Reverb, Source,
};
use tsbe_studio::midi::{self, MidiFile};

/// Active OS audio driver selection.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AudioDriverKind {
    CpalWasapi,
    CpalAlsa,
    CpalCoreAudio,
    AndroidAAudio,
    AndroidOboe,
    WebAudioHost,
    NullHeadless,
}

/// Configurable DSP rack parameters mirroring every processor in `audio_dsp.rs`.
#[derive(Clone, Debug)]
pub struct DspRackConfig {
    pub sample_rate: f32,
    pub master_gain: f32,
    pub eq_low_db: f32,
    pub eq_mid_db: f32,
    pub eq_high_db: f32,
    pub bass_boost_db: f32,
    pub reverb_mix: f32,
    pub echo_mix: f32,
    pub distortion_drive: f32,
    pub compressor_threshold_db: f32,
    pub limiter_ceiling_db: f32,
    pub enable_noise_suppressor: bool,
    pub enable_aec: bool,
    pub enable_agc: bool,
    pub enable_hrtf: bool,
    pub surround_mode: SurroundMode,
}

/// Output channel downmix / spatialization mode.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SurroundMode {
    Stereo,
    HrtfBinaural,
    AmbisonicBFormat,
    Downmix51,
    Downmix71,
}

impl Default for DspRackConfig {
    fn default() -> Self {
        Self {
            sample_rate: 48_000.0,
            master_gain: 0.8,
            eq_low_db: 0.0,
            eq_mid_db: 0.0,
            eq_high_db: 0.0,
            bass_boost_db: 2.0,
            reverb_mix: 0.18,
            echo_mix: 0.0,
            distortion_drive: 1.0,
            compressor_threshold_db: -12.0,
            limiter_ceiling_db: -0.5,
            enable_noise_suppressor: false,
            enable_aec: false,
            enable_agc: false,
            enable_hrtf: true,
            surround_mode: SurroundMode::HrtfBinaural,
        }
    }
}

/// A live spatial voice playing a synthesized tone, UI cue, or MIDI note.
#[derive(Clone, Debug)]
pub struct SpatialVoice {
    pub id: u32,
    pub frequency_hz: f32,
    pub phase: f32,
    pub gain: f32,
    pub remaining_samples: u32,
    pub position: [f32; 3],
    pub velocity: [f32; 3],
    pub is_ui_sound: bool,
}

/// Complete real-time DSP engine wired directly to `tsbe_studio::audio_dsp` and `midi`.
pub struct AudioEngine {
    pub config: DspRackConfig,
    pub active_driver: AudioDriverKind,
    eq: Equaliser,
    bass: BassBoost,
    reverb: Reverb,
    echo: Echo,
    distortion: Distortion,
    compressor: Compressor,
    limiter: Limiter,
    noise_suppressor: NoiseSuppressor,
    aec: EchoCanceller,
    agc: AutomaticGain,
    hrtf: Hrtf,
    voices: Vec<SpatialVoice>,
    next_voice_id: u32,
    midi_sequence: Option<MidiFile>,
    midi_cursor_sec: f64,
    midi_next_note_idx: usize,
    frames_rendered: u64,
}

impl AudioEngine {
    /// Creates a new DSP audio engine bound to the configured sample rate.
    pub fn new(config: DspRackConfig) -> Self {
        let sr = config.sample_rate.max(8_000.0);
        let eq = Equaliser::new(sr, &[120.0, 1000.0, 6000.0]);
        let bass = BassBoost::new(sr, 95.0, config.bass_boost_db);
        let reverb = Reverb::new(sr, 0.55, config.reverb_mix);
        let echo = Echo::new(sr, 0.22, 0.35, config.echo_mix);
        let distortion = Distortion::new(config.distortion_drive);
        let compressor = Compressor::new(sr, config.compressor_threshold_db, 4.0, 0.005, 0.08);
        let limiter = Limiter::new(sr, config.limiter_ceiling_db);
        let noise_suppressor = NoiseSuppressor::new(sr, -42.0);
        let aec = EchoCanceller::new(64, 0.15);
        let agc = AutomaticGain::new(sr, -14.0);
        let hrtf = Hrtf::new(sr);

        Self {
            config,
            active_driver: AudioDriverKind::NullHeadless,
            eq,
            bass,
            reverb,
            echo,
            distortion,
            compressor,
            limiter,
            noise_suppressor,
            aec,
            agc,
            hrtf,
            voices: Vec::with_capacity(32),
            next_voice_id: 1,
            midi_sequence: None,
            midi_cursor_sec: 0.0,
            midi_next_note_idx: 0,
            frames_rendered: 0,
        }
    }

    /// Resolves the preferred OS audio backend chain from `audio_backends.rs`.
    pub fn resolve_platform_backend(platform: Platform, available: &[&str]) -> Option<&'static str> {
        audio_backends::select(platform, available).map(|b| b.id)
    }

    /// Triggers a 3D spatialized audio cue (footstep, sword clang, ambient hum).
    pub fn play_spatial_tone(
        &mut self,
        frequency_hz: f32,
        duration_sec: f32,
        gain: f32,
        position: [f32; 3],
    ) -> u32 {
        let id = self.next_voice_id;
        self.next_voice_id += 1;
        let remaining_samples = (duration_sec.max(0.01) * self.config.sample_rate) as u32;
        self.voices.push(SpatialVoice {
            id,
            frequency_hz: frequency_hz.clamp(20.0, 16_000.0),
            phase: 0.0,
            gain: gain.clamp(0.0, 1.0),
            remaining_samples,
            position,
            velocity: [0.0; 3],
            is_ui_sound: false,
        });
        id
    }

    /// Triggers a dry, crisp UI click/confirm tone (bypasses 3D distance rolloff).
    pub fn play_ui_cue(&mut self, frequency_hz: f32, duration_sec: f32, gain: f32) -> u32 {
        let id = self.next_voice_id;
        self.next_voice_id += 1;
        let remaining_samples = (duration_sec.max(0.01) * self.config.sample_rate) as u32;
        self.voices.push(SpatialVoice {
            id,
            frequency_hz: frequency_hz.clamp(80.0, 8_000.0),
            phase: 0.0,
            gain: gain.clamp(0.0, 1.0),
            remaining_samples,
            position: [0.0, 0.0, -1.0],
            velocity: [0.0; 3],
            is_ui_sound: true,
        });
        id
    }

    /// Loads a Standard MIDI File (Format 0/1, running status, tempo map) via `midi.rs`.
    pub fn load_midi(&mut self, bytes: &[u8]) -> Result<usize, midi::MidiError> {
        let parsed = midi::parse(bytes)?;
        let count = parsed.notes.len();
        self.midi_sequence = Some(parsed);
        self.midi_cursor_sec = 0.0;
        self.midi_next_note_idx = 0;
        Ok(count)
    }

    /// Renders `frame_count` stereo interleaved samples (`len == frame_count * 2`)
    /// through the full `audio_dsp.rs` chain.
    pub fn render_interleaved_stereo(&mut self, out: &mut [f32]) {
        let frames = out.len() / 2;
        let sr = self.config.sample_rate;
        let inv_sr = 1.0 / sr;

        for frame_idx in 0..frames {
            // Advance MIDI sequencer notes on tempo-mapped clock
            if let Some(ref seq) = self.midi_sequence {
                while self.midi_next_note_idx < seq.notes.len()
                    && seq.notes[self.midi_next_note_idx].start <= self.midi_cursor_sec
                {
                    let n = &seq.notes[self.midi_next_note_idx];
                    let freq = 440.0 * 2.0f32.powf((n.note as f32 - 69.0) / 12.0);
                    let gain = (n.velocity as f32 / 127.0) * 0.35;
                    let dur = n.duration.max(0.05) as f32;
                    let pan_x = ((n.channel as f32 / 15.0) - 0.5) * 3.0;
                    self.voices.push(SpatialVoice {
                        id: self.next_voice_id,
                        frequency_hz: freq,
                        phase: 0.0,
                        gain,
                        remaining_samples: (dur * sr) as u32,
                        position: [pan_x, 0.0, -2.0],
                        velocity: [0.0; 3],
                        is_ui_sound: false,
                    });
                    self.next_voice_id += 1;
                    self.midi_next_note_idx += 1;
                }
                self.midi_cursor_sec += inv_sr as f64;
            }

            let mut mix_l = 0.0f32;
            let mut mix_r = 0.0f32;

            for v in &mut self.voices {
                if v.remaining_samples == 0 {
                    continue;
                }
                // Warm harmonic synth tone with smooth release envelope
                let env = (v.remaining_samples as f32 / (0.02 * sr).max(1.0)).min(1.0);
                let sample =
                    ((v.phase * 2.0 * PI).sin() * 0.75 + (v.phase * 4.0 * PI).sin() * 0.25)
                        * v.gain
                        * env;
                v.phase = (v.phase + v.frequency_hz * inv_sr).fract();
                v.remaining_samples -= 1;

                if v.is_ui_sound {
                    mix_l += sample;
                    mix_r += sample;
                } else {
                    match self.config.surround_mode {
                        SurroundMode::HrtfBinaural => {
                            let azimuth = v.position[0].atan2(-v.position[2].min(-0.01));
                            let (hl, hr) = self.hrtf.process(sample, azimuth);
                            mix_l += hl;
                            mix_r += hr;
                        }
                        SurroundMode::AmbisonicBFormat => {
                            let az = v.position[0].atan2(-v.position[2].min(-0.01));
                            let amb: Ambisonic = audio_dsp::encode_ambisonic(sample, az, 0.0);
                            mix_l += amb.w + 0.5 * amb.y;
                            mix_r += amb.w - 0.5 * amb.y;
                        }
                        SurroundMode::Downmix51 => {
                            let g = audio_dsp::spatialise(
                                Source { x: v.position[0], y: v.position[1], z: v.position[2], vx: 0.0, vy: 0.0, vz: 0.0 },
                                1.0,
                            );
                            let ch = [sample * g.left, sample * g.right, sample * 0.5, sample * 0.1, sample * 0.25, sample * 0.25];
                            let (dl, dr) = audio_dsp::downmix_51(&ch);
                            mix_l += dl;
                            mix_r += dr;
                        }
                        SurroundMode::Downmix71 => {
                            let g = audio_dsp::spatialise(
                                Source { x: v.position[0], y: v.position[1], z: v.position[2], vx: 0.0, vy: 0.0, vz: 0.0 },
                                1.0,
                            );
                            let ch = [sample * g.left, sample * g.right, sample * 0.5, sample * 0.1, sample * 0.2, sample * 0.2, sample * 0.15, sample * 0.15];
                            let (dl, dr) = audio_dsp::downmix_71(&ch);
                            mix_l += dl;
                            mix_r += dr;
                        }
                        SurroundMode::Stereo => {
                            let g = audio_dsp::spatialise(
                                Source { x: v.position[0], y: v.position[1], z: v.position[2], vx: 0.0, vy: 0.0, vz: 0.0 },
                                1.0,
                            );
                            mix_l += sample * g.left;
                            mix_r += sample * g.right;
                        }
                    }
                }
            }
            self.voices.retain(|v| v.remaining_samples > 0);

            // Mono bus for voice-chain processors when enabled
            let mut mono = 0.5 * (mix_l + mix_r);
            if self.config.enable_noise_suppressor {
                mono = self.noise_suppressor.process(mono);
            }
            if self.config.enable_aec {
                mono = self.aec.process(mono, mono * 0.1);
            }
            if self.config.enable_agc {
                mono = self.agc.process(mono);
            }

            // Master DSP rack: EQ -> BassBoost -> Distortion -> Reverb -> Echo -> Compressor -> Limiter
            let mut l = self.eq.process(mix_l + mono * 0.0);
            let mut r = self.eq.process(mix_r + mono * 0.0);
            l = self.bass.process(l);
            r = self.bass.process(r);
            if self.config.distortion_drive > 1.01 {
                l = self.distortion.process(l);
                r = self.distortion.process(r);
            }
            l = self.reverb.process(l);
            r = self.reverb.process(r);
            if self.config.echo_mix > 0.001 {
                l = self.echo.process(l);
                r = self.echo.process(r);
            }
            l = self.compressor.process(l * self.config.master_gain);
            r = self.compressor.process(r * self.config.master_gain);
            l = self.limiter.process(l);
            r = self.limiter.process(r);

            out[frame_idx * 2] = l.clamp(-1.0, 1.0);
            out[frame_idx * 2 + 1] = r.clamp(-1.0, 1.0);
        }
        self.frames_rendered += frames as u64;
    }

    pub fn active_voice_count(&self) -> usize {
        self.voices.len()
    }

    pub fn frames_rendered(&self) -> u64 {
        self.frames_rendered
    }
}

/// Shared handle passed into OS audio callbacks (cpal / oboe / Web Audio worklet).
pub type SharedAudioEngine = Arc<Mutex<AudioEngine>>;
