//! Turns a mono sample stream into band levels for tiles and shaders, and an
//! onset strength for [`crate::beat_tracker`].
//!
//! This file is almost-entirely AI generated.

use dmx_engine::audio::{AudioAnalysis, NUM_BANDS};
use rustfft::num_complex::Complex;
use rustfft::{Fft, FftPlanner};
use std::f32::consts::TAU;
use std::ops::Range;
use std::sync::Arc;

/// Frames produced per second of audio, whatever the device's sample rate.
pub const FRAMES_PER_SECOND: u32 = 100;
#[allow(clippy::cast_precision_loss)]
const FRAME_SECONDS: f32 = 1.0 / FRAMES_PER_SECOND as f32;

/// Long enough to put a bin in every level band, short enough to time an onset.
const WINDOW_SECONDS: f32 = 0.043;

const LEVEL_MIN_HZ: f32 = 80.0;
const LEVEL_MAX_HZ: f32 = 8000.0;
/// Levels jump up instantly, then fall by whichever of these two is slower.
const LEVEL_RELEASE_SECONDS: f32 = 0.19;
const LEVEL_MAX_FALL_DB_PER_SECOND: f32 = 72.0;
/// A sound outside a band's usual range widens it this quickly. A bump against
/// the microphone is over before it can widen it much.
const RANGE_WIDEN_SECONDS: f32 = 0.15;
/// How long a band's quietest and loudest are remembered for.
const RANGE_MEMORY_SECONDS: f32 = 10.0;
/// How far steady background noise swings the lowest band, the highest band and the
/// overall level. Low bands swing more because they average fewer FFT bins.
const LOWEST_NOISE_SWING_DB: f32 = 7.5;
const HIGHEST_NOISE_SWING_DB: f32 = 2.5;
const OVERALL_NOISE_SWING_DB: f32 = 4.0;
/// A band that swings this much more than noise would is shown in full. In between,
/// it is faded so that noise isn't blown up to look like music.
const NOISE_FADE_DB: f32 = 3.0;
/// Below this a muted or disconnected microphone would have its last bit of noise
/// amplified, and pauses would be learned as part of the music.
const GATE_OPEN_RMS: f32 = 0.0003;
const GATE_CLOSE_RMS: f32 = 0.002;
const SILENCE_DB: f32 = -120.0;

const ONSET_BANDS: usize = 24;
const ONSET_MIN_HZ: f32 = 40.0;
const ONSET_MAX_HZ: f32 = 10_000.0;
/// Bands above this mostly hold hi-hats, which often play between the beats.
const TREBLE_MIN_HZ: f32 = 4000.0;
const BASS_MAX_HZ: f32 = 250.0;
const TREBLE_WEIGHT: f32 = 0.5;
/// Consecutive windows overlap, so a rise is measured across several frames.
const FLUX_LAG_FRAMES: usize = 3;
/// How far above its noise floor a band must be before it adds much onset strength.
const NOISE_MARGIN: f32 = 4.0;
/// Stands in for the noise floor when noise suppression mutes the gaps between hits.
const FLOOR_BELOW_PEAK: f32 = 3e-5;
const PEAK_DECAY_SECONDS: f32 = 4.0;
const NOISE_FLOOR_FRAMES: u32 = 2 * FRAMES_PER_SECOND;

const ONSET_STATS_SECONDS: f32 = 1.0;
const ONSET_THRESHOLD_DEVIATIONS: f32 = 1.5;
const ONSET_MIN_FLUX: f32 = 0.1;
const ONSET_COOLDOWN_FRAMES: u32 = 18;

fn smoothing(seconds: f32) -> f32 {
    1.0 - (-FRAME_SECONDS / seconds).exp()
}

/// Scales loudness to between the quietest and loudest it has recently been, so
/// that levels don't depend on the microphone, the volume or the kind of music.
struct AutoLevel {
    noise_swing_db: f32,
    loudness_db: f32,
    quietest_db: f32,
    loudest_db: f32,
    /// Grows to [`RANGE_MEMORY_SECONDS`], so that a new stream settles quickly.
    memory_seconds: f32,
}

impl AutoLevel {
    fn new(noise_swing_db: f32) -> Self {
        Self {
            noise_swing_db,
            loudness_db: SILENCE_DB,
            quietest_db: SILENCE_DB,
            loudest_db: SILENCE_DB,
            memory_seconds: 0.0,
        }
    }

    /// `power` is `None` while there is only silence, which leaves the range as is.
    fn update(&mut self, power: Option<f32>) -> f32 {
        let target = power.map_or(SILENCE_DB, |p| (10.0 * p.log10()).max(SILENCE_DB));
        let eased =
            self.loudness_db + (target - self.loudness_db) * smoothing(LEVEL_RELEASE_SECONDS);
        let loudness = target
            .max(eased)
            .max(self.loudness_db - LEVEL_MAX_FALL_DB_PER_SECOND * FRAME_SECONDS);
        self.loudness_db = loudness;

        if power.is_some() {
            let narrow = smoothing(self.memory_seconds);
            let widen = narrow.max(smoothing(RANGE_WIDEN_SECONDS));
            self.quietest_db += (loudness - self.quietest_db)
                * if loudness < self.quietest_db {
                    widen
                } else {
                    narrow
                };
            self.loudest_db += (loudness - self.loudest_db)
                * if loudness > self.loudest_db {
                    widen
                } else {
                    narrow
                };
            self.memory_seconds = (self.memory_seconds + FRAME_SECONDS).min(RANGE_MEMORY_SECONDS);
        }

        let swing = self.loudest_db - self.quietest_db;
        let presence = (swing - self.noise_swing_db) / NOISE_FADE_DB;
        if presence <= 0.0 {
            return 0.0;
        }
        ((loudness - self.quietest_db) / swing).clamp(0.0, 1.0) * presence.min(1.0)
    }
}

/// The quietest a band has been over the last two blocks, which is the background
/// noise as long as the music leaves gaps.
struct NoiseFloor {
    smoothed: f32,
    block_min: f32,
    previous_block_min: f32,
}

impl NoiseFloor {
    fn new() -> Self {
        Self {
            smoothed: 0.0,
            block_min: f32::MAX,
            previous_block_min: f32::MAX,
        }
    }

    fn update(&mut self, power: f32, block_ended: bool) -> f32 {
        self.smoothed += (power - self.smoothed) * 0.2;
        if block_ended {
            self.previous_block_min = self.block_min;
            self.block_min = f32::MAX;
        }
        self.block_min = self.block_min.min(self.smoothed);
        self.block_min.min(self.previous_block_min)
    }
}

struct OnsetBand {
    bins: Range<usize>,
    group: usize,
    noise_floor: NoiseFloor,
    recent_loudness: [f32; FLUX_LAG_FRAMES],
}

/// Flags the moments a group of bands rises unusually fast.
struct OnsetDetector {
    mean: f32,
    variance: f32,
    cooldown: u32,
}

impl OnsetDetector {
    fn new() -> Self {
        Self {
            mean: 0.0,
            variance: 0.0,
            cooldown: 0,
        }
    }

    fn detect(&mut self, flux: f32) -> bool {
        let threshold =
            (self.mean + ONSET_THRESHOLD_DEVIATIONS * self.variance.sqrt()).max(ONSET_MIN_FLUX);
        let alpha = smoothing(ONSET_STATS_SECONDS);
        let deviation = flux - self.mean;
        self.mean += alpha * deviation;
        self.variance += alpha * (deviation * deviation - self.variance);

        self.cooldown = self.cooldown.saturating_sub(1);
        let is_onset = flux > threshold && self.cooldown == 0;
        if is_onset {
            self.cooldown = ONSET_COOLDOWN_FRAMES;
        }
        is_onset
    }
}

pub struct AnalysisFrame {
    pub analysis: AudioAnalysis,
    /// How sharply the sound rose across the spectrum. Independent of volume.
    pub onset_strength: f32,
}

pub struct AudioAnalyzer {
    sample_rate: u32,
    frame: u64,
    samples_until_frame: u32,

    /// Ring of the most recent samples, oldest at `next_sample`.
    samples: Vec<f32>,
    next_sample: usize,
    window: Vec<f32>,
    spectrum: Vec<Complex<f32>>,
    fft_scratch: Vec<Complex<f32>>,
    fft: Arc<dyn Fft<f32>>,

    level_bins: [Range<usize>; NUM_BANDS],
    levels: [AutoLevel; NUM_BANDS],
    overall_level: AutoLevel,
    gate_open: bool,

    onset_bands: Vec<OnsetBand>,
    peak_power: f32,
    any_onset: OnsetDetector,
    group_onsets: [OnsetDetector; 3],
}

impl AudioAnalyzer {
    #[must_use]
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_precision_loss,
        clippy::cast_sign_loss
    )]
    pub fn new(sample_rate: u32) -> Self {
        let window_size = 1_usize
            << (sample_rate as f32 * WINDOW_SECONDS)
                .log2()
                .round()
                .max(6.0) as u32;
        let fft = FftPlanner::new().plan_fft_forward(window_size);

        let nyquist_bin = window_size / 2;
        let bin_at = |hz: f32| {
            ((hz * window_size as f32 / sample_rate as f32).ceil() as usize).min(nyquist_bin)
        };

        let level_edge = |i: usize| {
            LEVEL_MIN_HZ * (LEVEL_MAX_HZ / LEVEL_MIN_HZ).powf(i as f32 / NUM_BANDS as f32)
        };

        let to_mel = |hz: f32| 2595.0 * (1.0 + hz / 700.0).log10();
        let from_mel = |mel: f32| 700.0 * (10.0_f32.powf(mel / 2595.0) - 1.0);
        let onset_edge = |i: usize| {
            let (low, high) = (to_mel(ONSET_MIN_HZ), to_mel(ONSET_MAX_HZ));
            from_mel(low + (high - low) * i as f32 / ONSET_BANDS as f32)
        };
        let onset_bands = (0..ONSET_BANDS)
            .map(|i| (onset_edge(i), onset_edge(i + 1)))
            .map(|(low, high)| OnsetBand {
                bins: bin_at(low)..bin_at(high),
                group: match f32::midpoint(low, high) {
                    center if center < BASS_MAX_HZ => 0,
                    center if center < TREBLE_MIN_HZ => 1,
                    _ => 2,
                },
                noise_floor: NoiseFloor::new(),
                recent_loudness: [f32::MAX; FLUX_LAG_FRAMES],
            })
            .filter(|band| !band.bins.is_empty())
            .collect();

        let mut analyzer = Self {
            sample_rate,
            frame: 0,
            samples_until_frame: 0,
            samples: vec![0.0; window_size],
            next_sample: 0,
            window: (0..window_size)
                .map(|i| 0.5 * (1.0 - (TAU * i as f32 / window_size as f32).cos()))
                .collect(),
            spectrum: vec![Complex::default(); window_size],
            fft_scratch: vec![Complex::default(); fft.get_inplace_scratch_len()],
            fft,
            level_bins: std::array::from_fn(|i| bin_at(level_edge(i))..bin_at(level_edge(i + 1))),
            levels: std::array::from_fn(|i| {
                let height = i as f32 / (NUM_BANDS - 1) as f32;
                AutoLevel::new(
                    LOWEST_NOISE_SWING_DB
                        + (HIGHEST_NOISE_SWING_DB - LOWEST_NOISE_SWING_DB) * height,
                )
            }),
            overall_level: AutoLevel::new(OVERALL_NOISE_SWING_DB),
            gate_open: false,
            onset_bands,
            peak_power: 0.0,
            any_onset: OnsetDetector::new(),
            group_onsets: std::array::from_fn(|_| OnsetDetector::new()),
        };
        analyzer.samples_until_frame = analyzer.next_frame_samples();
        analyzer
    }

    /// Spreads the remainder when the sample rate isn't a multiple of the frame rate.
    #[allow(clippy::cast_possible_truncation)]
    fn next_frame_samples(&self) -> u32 {
        let samples_at =
            |frame: u64| frame * u64::from(self.sample_rate) / u64::from(FRAMES_PER_SECOND);
        (samples_at(self.frame + 1) - samples_at(self.frame)) as u32
    }

    /// Returns a frame each time another 1/[`FRAMES_PER_SECOND`] of audio has arrived.
    pub fn push_sample(&mut self, sample: f32) -> Option<AnalysisFrame> {
        // One bad sample would otherwise poison every running average for good.
        self.samples[self.next_sample] = if sample.is_finite() { sample } else { 0.0 };
        self.next_sample = (self.next_sample + 1) % self.samples.len();

        self.samples_until_frame -= 1;
        if self.samples_until_frame > 0 {
            return None;
        }
        self.frame += 1;
        self.samples_until_frame = self.next_frame_samples();

        self.transform();
        let peak_power = |bins: &[Complex<f32>]| {
            self.gate_open
                .then(|| bins.iter().map(Complex::norm_sqr).fold(0.0, f32::max))
        };
        let bands = std::array::from_fn(|i| {
            self.levels[i].update(peak_power(&self.spectrum[self.level_bins[i].clone()]))
        });
        let positive_bins = &self.spectrum[..self.spectrum.len() / 2];
        let all = self.overall_level.update(peak_power(positive_bins));
        Some(self.detect_onsets(bands, all))
    }

    #[allow(clippy::cast_precision_loss)]
    fn transform(&mut self) {
        let (newer, older) = self.samples.split_at(self.next_sample);
        let window_size = self.samples.len() as f32;
        let mean = self.samples.iter().sum::<f32>() / window_size;

        let mut power = 0.0;
        for ((bin, &sample), &weight) in self
            .spectrum
            .iter_mut()
            .zip(older.iter().chain(newer))
            .zip(&self.window)
        {
            let sample = sample - mean;
            power += sample * sample;
            *bin = Complex::new(sample * weight / window_size, 0.0);
        }
        self.fft
            .process_with_scratch(&mut self.spectrum, &mut self.fft_scratch);

        let rms = (power / window_size).sqrt();
        self.gate_open = rms
            >= if self.gate_open {
                GATE_CLOSE_RMS
            } else {
                GATE_OPEN_RMS
            };
    }

    #[allow(clippy::cast_precision_loss)]
    fn detect_onsets(&mut self, bands: [f32; NUM_BANDS], all: f32) -> AnalysisFrame {
        let block_ended = self.frame.is_multiple_of(u64::from(NOISE_FLOOR_FRAMES));
        self.peak_power *= 1.0 - smoothing(PEAK_DECAY_SECONDS);

        let mut flux_sums = [0.0_f32; 3];
        let mut band_counts = [0.0_f32; 3];
        for band in &mut self.onset_bands {
            let bins = &self.spectrum[band.bins.clone()];
            let power = bins.iter().map(Complex::norm_sqr).sum::<f32>();
            self.peak_power = self.peak_power.max(power);

            let floor = band
                .noise_floor
                .update(power, block_ended)
                .max(self.peak_power * FLOOR_BELOW_PEAK)
                .max(f32::MIN_POSITIVE);
            let loudness = (power / (NOISE_MARGIN * floor)).ln_1p();

            flux_sums[band.group] += (loudness - band.recent_loudness[0]).max(0.0);
            band_counts[band.group] += 1.0;
            band.recent_loudness.rotate_left(1);
            band.recent_loudness[FLUX_LAG_FRAMES - 1] = loudness;
        }

        let flux: [f32; 3] = std::array::from_fn(|i| flux_sums[i] / band_counts[i].max(1.0));
        let [bass, mid, treble] = flux;
        let onset_strength = bass + mid + TREBLE_WEIGHT * treble;
        let [beat_bass, beat_mid, beat_treble] =
            std::array::from_fn(|i| self.group_onsets[i].detect(flux[i]));

        AnalysisFrame {
            analysis: AudioAnalysis {
                bands,
                all,
                beat: self.any_onset.detect(onset_strength),
                beat_bass,
                beat_mid,
                beat_treble,
                calculated_at_ms: 0,
            },
            onset_strength,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn play_tone(sample_rate: u32, hz: f32, amplitude: f32) -> Vec<AnalysisFrame> {
        let mut analyzer = AudioAnalyzer::new(sample_rate);
        (0..sample_rate)
            .filter_map(|i| {
                let seconds = i as f32 / sample_rate as f32;
                analyzer.push_sample(amplitude * (TAU * hz * seconds).sin())
            })
            .collect()
    }

    #[test]
    fn frame_rate_does_not_depend_on_sample_rate() {
        for sample_rate in [8_000, 16_000, 22_050, 44_100, 48_000, 96_000] {
            let frames = play_tone(sample_rate, 440.0, 0.1).len();
            assert_eq!(frames, FRAMES_PER_SECOND as usize, "{sample_rate}");
        }
    }

    /// Levels over the second half of 20 s of background noise, plus a 1 kHz tone
    /// that swells and fades twice a second.
    fn levels_in_noise(sample_rate: u32, tone: f32, noise: f32) -> Vec<AudioAnalysis> {
        let mut analyzer = AudioAnalyzer::new(sample_rate);
        let mut random = 1_u32;
        let mut frames: Vec<_> = (0..20 * sample_rate)
            .filter_map(|i| {
                random ^= random << 13;
                random ^= random >> 17;
                random ^= random << 5;
                let hiss = random as f32 / u32::MAX as f32 - 0.5;
                let seconds = i as f32 / sample_rate as f32;
                let swell = 0.5 - 0.5 * (TAU * 2.0 * seconds).cos();
                analyzer.push_sample(tone * swell * (TAU * 1000.0 * seconds).sin() + noise * hiss)
            })
            .map(|frame| frame.analysis)
            .collect();
        frames.split_off(frames.len() / 2)
    }

    #[test]
    fn levels_fill_the_range_at_any_volume() {
        for sample_rate in [16_000, 48_000] {
            for volume in [1.0, 0.1, 0.02] {
                let frames = levels_in_noise(sample_rate, 0.5 * volume, 0.02 * volume);
                for level in [|a: &AudioAnalysis| a.bands[8], |a: &AudioAnalysis| a.all] {
                    let quietest = frames.iter().map(level).fold(1.0, f32::min);
                    let loudest = frames.iter().map(level).fold(0.0, f32::max);
                    assert!(quietest < 0.05, "{sample_rate} {volume}: {quietest}");
                    assert!(loudest > 0.95, "{sample_rate} {volume}: {loudest}");
                }
            }
        }
    }

    #[test]
    fn background_noise_stays_dark() {
        for (tone, noise) in [(0.0, 0.02), (0.05, 0.02)] {
            for AudioAnalysis { bands, .. } in levels_in_noise(48_000, tone, noise) {
                assert!(bands[0] < 0.1 && bands[15] < 0.1, "{bands:?}");
            }
        }
    }

    #[test]
    fn silence_has_no_level_or_onsets() {
        let frames = play_tone(48_000, 0.0, 0.0);
        assert!(frames.iter().all(|frame| {
            let analysis = &frame.analysis;
            analysis.all == 0.0 && !analysis.beat && frame.onset_strength == 0.0
        }));
    }
}
