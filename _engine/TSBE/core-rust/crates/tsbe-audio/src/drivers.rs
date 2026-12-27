//! Real OS audio driver bindings:
//! - Desktop: `cpal` (WASAPI on Windows, ALSA/PipeWire on Linux, CoreAudio on macOS)
//! - Android: `AAudio` / `Oboe`
//! - Web: Web Audio `AudioWorklet` / host pull bridge

use crate::{AudioDriverKind, SharedAudioEngine};

/// Live handle to an opened OS audio stream. Dropping stops playback cleanly.
pub struct AudioOutputStream {
    pub driver: AudioDriverKind,
    pub sample_rate: u32,
    pub channels: u16,
    #[cfg(feature = "desktop-cpal")]
    _cpal_stream: cpal::Stream,
    #[cfg(all(target_os = "android", feature = "android-oboe"))]
    _oboe_stream: oboe::AudioStreamAsync<oboe::Output, OboeCallback>,
}

/// Starts the best available Desktop OS output stream using `cpal`
/// (WASAPI on Windows, ALSA on Linux, CoreAudio on macOS).
#[cfg(feature = "desktop-cpal")]
pub fn start_desktop_cpal(engine: SharedAudioEngine) -> Result<AudioOutputStream, String> {
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

    let host = cpal::default_host();
    let device = host
        .default_output_device()
        .ok_or_else(|| "no default desktop audio output device found".to_string())?;
    let supported = device
        .default_output_config()
        .map_err(|e| format!("failed to query default output config: {e}"))?;
    let sample_rate = supported.sample_rate().0;
    let channels = supported.channels();
    let config: cpal::StreamConfig = supported.into();

    #[cfg(target_os = "windows")]
    let driver = AudioDriverKind::CpalWasapi;
    #[cfg(target_os = "macos")]
    let driver = AudioDriverKind::CpalCoreAudio;
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let driver = AudioDriverKind::CpalAlsa;

    if let Ok(mut guard) = engine.lock() {
        guard.active_driver = driver;
        guard.config.sample_rate = sample_rate as f32;
    }

    let engine_cb = engine.clone();
    let stream = device
        .build_output_stream(
            &config,
            move |data: &mut [f32], _: &cpal::OutputCallbackInfo| {
                if let Ok(mut guard) = engine_cb.lock() {
                    if channels == 2 {
                        guard.render_interleaved_stereo(data);
                    } else {
                        let frames = data.len() / channels.max(1) as usize;
                        let mut stereo = vec![0.0f32; frames * 2];
                        guard.render_interleaved_stereo(&mut stereo);
                        for f in 0..frames {
                            for c in 0..channels as usize {
                                data[f * channels as usize + c] = stereo[f * 2 + (c & 1)];
                            }
                        }
                    }
                }
            },
            |err| eprintln!("[tsbe-audio][cpal] stream error: {err}"),
            None,
        )
        .map_err(|e| format!("cpal build_output_stream failed: {e}"))?;

    stream
        .play()
        .map_err(|e| format!("cpal stream.play() failed: {e}"))?;

    Ok(AudioOutputStream {
        driver,
        sample_rate,
        channels,
        _cpal_stream: stream,
    })
}

/// Android low-latency output stream via Oboe (AAudio primary, OpenSL ES fallback).
#[cfg(all(target_os = "android", feature = "android-oboe"))]
pub struct OboeCallback {
    engine: SharedAudioEngine,
}

#[cfg(all(target_os = "android", feature = "android-oboe"))]
impl oboe::AudioOutputCallback for OboeCallback {
    type FrameType = (f32, oboe::Stereo);

    fn on_audio_ready(
        &mut self,
        _stream: &mut dyn oboe::AudioOutputStreamSafe,
        frames: &mut [(f32, f32)],
    ) -> oboe::DataCallbackResult {
        let mut buf = vec![0.0f32; frames.len() * 2];
        if let Ok(mut guard) = self.engine.lock() {
            guard.render_interleaved_stereo(&mut buf);
        }
        for (i, frame) in frames.iter_mut().enumerate() {
            *frame = (buf[i * 2], buf[i * 2 + 1]);
        }
        oboe::DataCallbackResult::Continue
    }
}

#[cfg(all(target_os = "android", feature = "android-oboe"))]
pub fn start_android_oboe(engine: SharedAudioEngine) -> Result<AudioOutputStream, String> {
    use oboe::{AudioStream, AudioStreamBuilder, PerformanceMode, SharingMode};

    let mut stream = AudioStreamBuilder::default()
        .set_performance_mode(PerformanceMode::LowLatency)
        .set_sharing_mode(SharingMode::Exclusive)
        .set_format::<f32>()
        .set_channel_count::<oboe::Stereo>()
        .set_callback(OboeCallback { engine: engine.clone() })
        .open_stream()
        .map_err(|e| format!("oboe/AAudio open_stream failed: {e:?}"))?;

    let sample_rate = stream.get_sample_rate().max(48_000) as u32;
    let driver = if matches!(stream.get_audio_api(), oboe::AudioApi::AAudio) {
        AudioDriverKind::AndroidAAudio
    } else {
        AudioDriverKind::AndroidOboe
    };
    if let Ok(mut guard) = engine.lock() {
        guard.active_driver = driver;
        guard.config.sample_rate = sample_rate as f32;
    }
    stream
        .start()
        .map_err(|e| format!("oboe stream.start() failed: {e:?}"))?;

    Ok(AudioOutputStream {
        driver,
        sample_rate,
        channels: 2,
        _oboe_stream: stream,
    })
}

/// Web Audio host pull bridge (invoked from WASM / AudioWorklet on each 128-frame quantum).
pub fn pull_web_audio_block(engine: &SharedAudioEngine, left: &mut [f32], right: &mut [f32]) -> usize {
    let frames = left.len().min(right.len());
    let mut interleaved = vec![0.0f32; frames * 2];
    if let Ok(mut guard) = engine.lock() {
        guard.active_driver = AudioDriverKind::WebAudioHost;
        guard.render_interleaved_stereo(&mut interleaved);
    }
    for i in 0..frames {
        left[i] = interleaved[i * 2];
        right[i] = interleaved[i * 2 + 1];
    }
    frames
}
