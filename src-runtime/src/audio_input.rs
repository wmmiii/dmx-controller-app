use cpal::Sample;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use dmx_engine::audio::{AudioAnalysis, update_audio_analysis};
use dmx_engine::beat::UserBeatInput;
use dmx_engine::project;
use serde::Serialize;
use std::sync::Arc;
use std::sync::Mutex as StdMutex;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::time::{Duration, Instant};

use crate::audio_analysis::{AudioAnalyzer, FRAMES_PER_SECOND};
use crate::beat::{self, SharedBeatSampler};
use crate::beat_tracker::{BeatGrid, BeatTracker};
use crate::events::EventSink;
use crate::util::{lock_or_recover, now_ms};

const FRAME_MS: f64 = 1000.0 / FRAMES_PER_SECOND as f64;
const QUEUE_SECONDS: usize = 2;
const POLL_INTERVAL: Duration = Duration::from_millis(5);
/// Some devices go quiet without reporting an error, so a stream that delivers
/// nothing for this long is reopened.
const STALL_TIMEOUT: Duration = Duration::from_secs(10);
/// Levels reach the renderer on every frame, but the UI only needs some of them.
const FRAMES_PER_UI_UPDATE: u32 = 4;
/// Callbacks arrive with a few milliseconds of jitter, so the clock follows them slowly.
const CLOCK_SMOOTHING: f64 = 0.01;

/// Suppress ALSA and JACK error messages during audio device enumeration.
#[cfg(target_os = "linux")]
pub fn suppress_audio_lib_errors() {
    use std::sync::Once;
    static INIT: Once = Once::new();
    INIT.call_once(|| {
        // Suppress ALSA errors (dmix warnings, OSS probe failures).
        // No-op handler; the real signature is variadic but we ignore all args.
        unsafe extern "C" fn silent_alsa_handler(
            _: *const std::ffi::c_char,
            _: std::ffi::c_int,
            _: *const std::ffi::c_char,
            _: std::ffi::c_int,
            _: *const std::ffi::c_char,
        ) {
        }
        // Suppress JACK errors (server not running, connection failures).
        unsafe extern "C" fn silent_jack_handler(_: *const std::ffi::c_char) {}

        unsafe {
            let handler: alsa_sys::snd_lib_error_handler_t =
                std::mem::transmute(silent_alsa_handler as *const ());
            alsa_sys::snd_lib_error_set_handler(handler);
        }

        // Dynamically load libjack to avoid hard dependency.
        unsafe {
            let lib = libc::dlopen(c"libjack.so.0".as_ptr(), libc::RTLD_NOW);
            if !lib.is_null() {
                type JackErrorFn = unsafe extern "C" fn(*const std::ffi::c_char);
                type SetErrorFn = unsafe extern "C" fn(Option<JackErrorFn>);

                let set_error = libc::dlsym(lib, c"jack_set_error_function".as_ptr());
                let set_info = libc::dlsym(lib, c"jack_set_info_function".as_ptr());

                if !set_error.is_null() {
                    let f: SetErrorFn = std::mem::transmute(set_error);
                    f(Some(silent_jack_handler));
                }
                if !set_info.is_null() {
                    let f: SetErrorFn = std::mem::transmute(set_info);
                    f(Some(silent_jack_handler));
                }
                // Intentionally don't dlclose - keep handlers active
            }
        }
    });
}

#[cfg(not(target_os = "linux"))]
pub fn suppress_audio_lib_errors() {}

/// Get the best available audio host for this system.
fn get_audio_host() -> cpal::Host {
    // Use platform default (ALSA on Linux, CoreAudio on macOS, WASAPI on Windows)
    // On Linux with PipeWire, ALSA backend should expose PipeWire devices
    cpal::default_host()
}

#[derive(Serialize, Clone, Debug)]
pub struct AudioInputDevice {
    name: String,
}

pub struct AudioInputState {
    /// Sender to stop the stream thread. Dropping or sending stops the stream.
    stream_stop_tx: StdMutex<Option<Sender<()>>>,
    /// Handle for the stream thread, joined during shutdown so the cpal stream
    /// is fully dropped before a new one is started.
    stream_thread: StdMutex<Option<std::thread::JoinHandle<()>>>,
    /// Name of the device currently streaming (to detect when project changes).
    active_device: StdMutex<Option<String>>,
    /// Opening is retried every tick, so a repeated error is only logged once.
    last_open_error: StdMutex<Option<String>>,
    events: Arc<dyn EventSink>,
    beat_sampler: SharedBeatSampler,
    watcher_cancel_tx: StdMutex<Option<tokio::sync::watch::Sender<bool>>>,
}

impl AudioInputState {
    pub fn new(events: Arc<dyn EventSink>, beat_sampler: SharedBeatSampler) -> Self {
        Self {
            stream_stop_tx: StdMutex::new(None),
            stream_thread: StdMutex::new(None),
            active_device: StdMutex::new(None),
            last_open_error: StdMutex::new(None),
            events,
            beat_sampler,
            watcher_cancel_tx: StdMutex::new(None),
        }
    }

    pub fn start_device_watcher(self: &Arc<Self>) {
        let (cancel_tx, cancel_rx) = tokio::sync::watch::channel(false);
        {
            let mut watcher = lock_or_recover(&self.watcher_cancel_tx, "Watcher cancel");
            *watcher = Some(cancel_tx);
        }
        let state = Arc::clone(self);
        tokio::spawn(async move {
            Self::device_watcher_loop(state, cancel_rx).await;
        });
        log::info!("Audio input device watcher started");
    }

    /// Signals the device watcher started by [`Self::start_device_watcher`] to exit.
    pub fn stop_device_watcher(&self) {
        if let Some(cancel_tx) = lock_or_recover(&self.watcher_cancel_tx, "Watcher cancel").take() {
            let _ = cancel_tx.send(true);
        }
    }

    async fn device_watcher_loop(
        state: Arc<Self>,
        mut cancel_rx: tokio::sync::watch::Receiver<bool>,
    ) {
        let mut known_devices: Vec<String> = Vec::new();

        loop {
            if *cancel_rx.borrow() {
                break;
            }

            match list_audio_inputs() {
                Ok(current_devices) => {
                    let current_names: Vec<String> =
                        current_devices.iter().map(|d| d.name.clone()).collect();

                    if current_names != known_devices {
                        state.events.audio_devices_changed(&current_names);
                        known_devices.clone_from(&current_names);
                    }

                    Self::reconcile_active_device(&state, &current_names);
                }
                Err(e) => log::error!("Failed to list audio input devices: {e}"),
            }

            tokio::select! {
                () = tokio::time::sleep(tokio::time::Duration::from_secs(1)) => {},
                _ = cancel_rx.changed() => {
                    if *cancel_rx.borrow() {
                        break;
                    }
                }
            }
        }

        log::info!("Audio input device watcher loop exited");
    }

    /// Brings the capture stream in line with the project's selected device.
    /// Returns without touching the stream when the project can't be read,
    /// leaving whatever is running in place for the next tick to retry.
    fn reconcile_active_device(state: &AudioInputState, current_names: &[String]) {
        let desired_device = match project::with_project(|p| Ok(p.selected_audio_input.clone())) {
            Ok(device_name) => device_name,
            Err(e) => {
                log::error!("Failed to read the selected audio input from project: {e}");
                return;
            }
        };

        let stream_died = lock_or_recover(&state.stream_thread, "Stream thread")
            .as_ref()
            .is_some_and(std::thread::JoinHandle::is_finished);
        if stream_died {
            stop_stream(state);
            end_audio_beat(state);
            *lock_or_recover(&state.active_device, "Active device") = None;
        }

        let current_active = lock_or_recover(&state.active_device, "Active device").clone();

        let desired = if desired_device.is_empty() {
            None
        } else {
            Some(desired_device)
        };

        match (&current_active, &desired) {
            // No change needed
            (a, b) if a == b => {}
            // Need to disconnect (desired is None or changed)
            (Some(_), None) => {
                stop_stream(state);
                end_audio_beat(state);
                *lock_or_recover(&state.active_device, "Active device") = None;
                log::info!("Audio input deselected");
            }
            // Need to connect or switch device
            (_, Some(device_name)) => {
                if current_names.contains(device_name) {
                    // Stop existing stream first if switching
                    if current_active.is_some() {
                        stop_stream(state);
                        *lock_or_recover(&state.active_device, "Active device") = None;
                    }
                    match start_stream(state, device_name) {
                        Ok(()) => {
                            *lock_or_recover(&state.active_device, "Active device") =
                                Some(device_name.clone());
                            *lock_or_recover(&state.last_open_error, "Last open error") = None;
                            log::info!("Audio input connected to device: {device_name}");
                        }
                        Err(e) => {
                            let mut last_error =
                                lock_or_recover(&state.last_open_error, "Last open error");
                            if last_error.as_ref() != Some(&e) {
                                log::error!(
                                    "Failed to connect to audio device '{device_name}': {e}"
                                );
                                *last_error = Some(e);
                            }
                            end_audio_beat(state);
                            *lock_or_recover(&state.active_device, "Active device") = None;
                        }
                    }
                } else if current_active.is_some() {
                    // Desired device not available, stop current stream
                    stop_stream(state);
                    end_audio_beat(state);
                    *lock_or_recover(&state.active_device, "Active device") = None;
                    log::info!("Audio device '{device_name}' not available, disconnected");
                }
            }
            // Both None — nothing to do
            (None, None) => {}
        }
    }
}

pub fn list_audio_inputs() -> Result<Vec<AudioInputDevice>, String> {
    let host = get_audio_host();
    let devices = host.input_devices().map_err(|e| e.to_string())?;
    let mut result = Vec::new();
    for device in devices {
        if let Ok(desc) = device.description() {
            result.push(AudioInputDevice {
                name: desc.to_string(),
            });
        }
    }
    Ok(result)
}

/// Notifies the frontend that the beat no longer follows live audio.
fn end_audio_beat(state: &AudioInputState) {
    state.events.audio_beat_active(false);
}

impl AudioInputState {
    /// Stops capture and releases the device, joining the stream thread.
    pub fn stop_capture(&self) {
        stop_stream(self);
    }
}

/// Joins the stream thread, so the device is released and nothing more is
/// published by the time this returns.
fn stop_stream(state: &AudioInputState) {
    if let Some(tx) = lock_or_recover(&state.stream_stop_tx, "Stream stop tx").take() {
        let _ = tx.send(());
    }
    let handle = lock_or_recover(&state.stream_thread, "Stream thread").take();
    if let Some(handle) = handle {
        let _ = handle.join();
    }
}

/// Starts streaming from the named audio device on a dedicated thread, returning
/// once the device has opened.
fn start_stream(state: &AudioInputState, device_name: &str) -> Result<(), String> {
    stop_stream(state);

    let (stop_tx, stop_rx) = channel::<()>();
    let (opened_tx, opened_rx) = channel::<Result<(), String>>();
    let events = Arc::clone(&state.events);
    let beat_sampler = Arc::clone(&state.beat_sampler);
    let device_name_owned = device_name.to_string();

    // cpal streams are !Send, so the thread that opens one also has to own it.
    let handle = std::thread::Builder::new()
        .name("audio-input-stream".into())
        .spawn(move || {
            let (capture, _stream) = match open_stream(&device_name_owned) {
                Ok(opened) => opened,
                Err(e) => {
                    let _ = opened_tx.send(Err(e));
                    return;
                }
            };
            let _ = opened_tx.send(Ok(()));

            // Anything the user set before now wasn't about this audio.
            lock_or_recover(&beat_sampler, "Beat sampler").take_input();

            if let Err(e) =
                analyze_until_stopped(&capture, events.as_ref(), &beat_sampler, &stop_rx)
            {
                log::error!("Audio input '{device_name_owned}' stopped: {e}");
            }

            // Otherwise audio-reactive tiles would stay stuck at their last level.
            let silence = AudioAnalysis::default();
            events.audio_analysis(&silence);
            update_audio_analysis(silence);
        })
        .map_err(|e| format!("Failed to spawn audio stream thread: {e}"))?;

    *lock_or_recover(&state.stream_thread, "Stream thread") = Some(handle);
    *lock_or_recover(&state.stream_stop_tx, "Stream stop tx") = Some(stop_tx);

    let opened = opened_rx
        .recv()
        .unwrap_or_else(|_| Err("Audio stream thread exited while opening".into()));
    if let Err(e) = opened {
        stop_stream(state);
        return Err(e);
    }

    state.events.audio_beat_active(true);

    Ok(())
}

/// Carries samples from the realtime audio callback to the analysis thread
/// without locking or allocating.
struct Capture {
    sample_rate: u32,
    /// Ring of f32 bits. Indexed by `written` and `read`, which only ever grow.
    samples: Box<[AtomicU32]>,
    written: AtomicUsize,
    read: AtomicUsize,
    /// When sample 0 was captured, in ms since the Unix epoch, as f64 bits.
    /// Refreshed by every callback.
    start_ms: AtomicU64,
    failed: AtomicBool,
}

impl Capture {
    fn new(sample_rate: u32) -> Self {
        Self {
            sample_rate,
            samples: (0..sample_rate as usize * QUEUE_SECONDS)
                .map(|_| AtomicU32::new(0))
                .collect(),
            written: AtomicUsize::new(0),
            read: AtomicUsize::new(0),
            start_ms: AtomicU64::new(0),
            failed: AtomicBool::new(false),
        }
    }

    /// Queues samples, the first of which was captured at `captured_ms`. Drops
    /// whatever doesn't fit.
    #[allow(clippy::cast_precision_loss)]
    fn write(&self, samples: impl Iterator<Item = f32>, captured_ms: f64) {
        let start = self.written.load(Ordering::Relaxed);
        let free = self.samples.len() - (start - self.read.load(Ordering::Acquire));

        let mut end = start;
        for sample in samples.take(free) {
            self.samples[end % self.samples.len()].store(sample.to_bits(), Ordering::Relaxed);
            end += 1;
        }

        let start_ms = captured_ms - start as f64 * 1000.0 / f64::from(self.sample_rate);
        self.start_ms.store(start_ms.to_bits(), Ordering::Relaxed);
        self.written.store(end, Ordering::Release);
    }

    fn read(&self) -> impl Iterator<Item = f32> {
        let end = self.written.load(Ordering::Acquire);
        (self.read.load(Ordering::Relaxed)..end).map(|i| {
            let sample = self.samples[i % self.samples.len()].load(Ordering::Relaxed);
            self.read.store(i + 1, Ordering::Release);
            f32::from_bits(sample)
        })
    }
}

/// Publishes levels and beats until told to stop, or until the stream fails.
#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss
)]
fn analyze_until_stopped(
    capture: &Capture,
    events: &dyn EventSink,
    beat_sampler: &SharedBeatSampler,
    stop_rx: &Receiver<()>,
) -> Result<(), String> {
    let mut analyzer = AudioAnalyzer::new(capture.sample_rate);
    let mut tracker = BeatTracker::new();
    let mut stream_start_ms: Option<f64> = None;
    let mut last_audio = Instant::now();
    let mut ui_update = AudioAnalysis::default();
    let mut frames_until_ui_update = FRAMES_PER_UI_UPDATE;

    loop {
        match stop_rx.recv_timeout(POLL_INTERVAL) {
            Err(RecvTimeoutError::Timeout) => {}
            Ok(()) | Err(RecvTimeoutError::Disconnected) => return Ok(()),
        }
        if capture.failed.load(Ordering::Relaxed) {
            return Err("the device is no longer available".into());
        }
        if last_audio.elapsed() > STALL_TIMEOUT {
            return Err("the device stopped delivering audio".into());
        }

        if let Some(start_ms) = stream_start_ms
            && let Some(input) = lock_or_recover(beat_sampler, "Beat sampler").take_input()
        {
            let frame_at = |t: u64| (t as f64 - start_ms) / FRAME_MS;
            match input {
                UserBeatInput::Beat(beat) => tracker.set_beat(BeatGrid {
                    period: beat.length_ms / FRAME_MS,
                    anchor: frame_at(beat.offset_ms),
                }),
                UserBeatInput::FirstBeat { t } => tracker.set_first_beat(frame_at(t)),
                UserBeatInput::Tempo { length_ms } => tracker.set_tempo(length_ms / FRAME_MS),
            }
        }

        for sample in capture.read() {
            let Some(frame) = analyzer.push_sample(sample) else {
                continue;
            };
            last_audio = Instant::now();

            let measured_start_ms = f64::from_bits(capture.start_ms.load(Ordering::Relaxed));
            let start_ms = stream_start_ms.map_or(measured_start_ms, |previous| {
                previous + (measured_start_ms - previous) * CLOCK_SMOOTHING
            });
            stream_start_ms = Some(start_ms);

            if let Some(beat) = tracker.push(frame.onset_strength) {
                let offset_ms = (start_ms + beat.anchor * FRAME_MS).round() as u64;
                beat::apply_audio_beat(events, beat.period * FRAME_MS, offset_ms, now_ms());
            }

            let analysis = frame.analysis;
            ui_update = AudioAnalysis {
                beat: ui_update.beat || analysis.beat,
                beat_bass: ui_update.beat_bass || analysis.beat_bass,
                beat_mid: ui_update.beat_mid || analysis.beat_mid,
                beat_treble: ui_update.beat_treble || analysis.beat_treble,
                ..analysis.clone()
            };
            update_audio_analysis(analysis);

            frames_until_ui_update -= 1;
            if frames_until_ui_update == 0 {
                events.audio_analysis(&ui_update);
                ui_update = AudioAnalysis::default();
                frames_until_ui_update = FRAMES_PER_UI_UPDATE;
            }
        }
    }
}

fn open_stream(device_name: &str) -> Result<(Arc<Capture>, cpal::Stream), String> {
    let device = get_audio_host()
        .input_devices()
        .map_err(|e| e.to_string())?
        .find(|d| {
            d.description()
                .is_ok_and(|desc| desc.to_string() == device_name)
        })
        .ok_or_else(|| format!("Audio device '{device_name}' not found"))?;

    let config = device
        .default_input_config()
        .map_err(|e| format!("Failed to get default input config: {e}"))?;
    let sample_format = config.sample_format();
    log::info!(
        "Audio device '{device_name}': format={sample_format:?}, rate={}Hz, channels={}",
        config.sample_rate(),
        config.channels()
    );

    let capture = Arc::new(Capture::new(config.sample_rate()));
    let config = config.into();

    macro_rules! build_stream {
        ($t:ty) => {
            build_input_stream::<$t>(&device, &config, &capture)?
        };
    }

    let stream = match sample_format {
        cpal::SampleFormat::F32 => build_stream!(f32),
        cpal::SampleFormat::F64 => build_stream!(f64),
        cpal::SampleFormat::I8 => build_stream!(i8),
        cpal::SampleFormat::I16 => build_stream!(i16),
        cpal::SampleFormat::I32 => build_stream!(i32),
        cpal::SampleFormat::I64 => build_stream!(i64),
        cpal::SampleFormat::U8 => build_stream!(u8),
        cpal::SampleFormat::U16 => build_stream!(u16),
        cpal::SampleFormat::U32 => build_stream!(u32),
        cpal::SampleFormat::U64 => build_stream!(u64),
        format => return Err(format!("Unsupported sample format: {format:?}")),
    };

    stream
        .play()
        .map_err(|e| format!("Failed to start audio stream: {e}"))?;

    Ok((capture, stream))
}

fn build_input_stream<T: cpal::SizedSample + Send + 'static>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    capture: &Arc<Capture>,
) -> Result<cpal::Stream, String>
where
    f32: cpal::FromSample<T>,
{
    let channels = usize::from(config.channels);
    let sample_rate = f64::from(config.sample_rate);
    let callback_capture = Arc::clone(capture);
    let error_capture = Arc::clone(capture);

    device
        .build_input_stream(
            config,
            #[allow(clippy::cast_precision_loss)]
            move |data: &[T], info: &cpal::InputCallbackInfo| {
                // Not every driver reports a capture time, but the buffer can't
                // have been filled faster than realtime.
                let buffer_ms = (data.len() / channels) as f64 * 1000.0 / sample_rate;
                let timestamp = info.timestamp();
                let reported_delay_ms = timestamp
                    .callback
                    .duration_since(&timestamp.capture)
                    .map_or(0.0, |delay| delay.as_secs_f64() * 1000.0);
                let delay_ms = reported_delay_ms.clamp(buffer_ms, buffer_ms + 500.0);

                // USB microphones are mono sources presented by the OS as stereo.
                // Averaging the two channels causes phase cancellation when the
                // driver duplicates the capsule signal with inverted polarity on
                // the second channel, so we use channel 0 only.
                let mono = data.chunks_exact(channels).map(|f| f32::from_sample(f[0]));
                callback_capture.write(mono, now_ms() as f64 - delay_ms);
            },
            move |err| {
                log::error!("Audio input stream error: {err}");
                if matches!(
                    err,
                    cpal::StreamError::DeviceNotAvailable | cpal::StreamError::StreamInvalidated
                ) {
                    error_capture.failed.store(true, Ordering::Relaxed);
                }
            },
            None,
        )
        .map_err(|e| format!("Failed to build input stream: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn samples_survive_the_ring_wrapping() {
        let capture = Capture::new(4);
        for block in 0..5_u8 {
            let sent: Vec<f32> = (0..6).map(|i| f32::from(block * 6 + i)).collect();
            capture.write(sent.iter().copied(), 0.0);
            assert_eq!(capture.read().collect::<Vec<_>>(), sent);
        }
    }

    #[test]
    fn a_full_queue_drops_new_samples_and_recovers() {
        let capture = Capture::new(4);
        capture.write((0..20_u8).map(f32::from), 0.0);
        assert_eq!(capture.read().last(), Some(7.0));

        capture.write([42.0].into_iter(), 0.0);
        assert_eq!(capture.read().collect::<Vec<_>>(), [42.0]);
    }

    #[test]
    fn capture_times_are_traced_back_to_the_first_sample() {
        let capture = Capture::new(1000);
        capture.write([0.0; 500].into_iter(), 10_000.0);
        capture.write([0.0; 500].into_iter(), 10_503.0);

        let start_ms = f64::from_bits(capture.start_ms.load(Ordering::Relaxed));
        assert!((start_ms - 10_003.0).abs() < 1e-6);
    }
}
