//! Finds the tempo and phase of a stream of onset strengths, and keeps the last
//! trustworthy beat whenever the music stops supporting one.
//!
//! Every half second the recent onsets are scored by how well they repeat at each
//! candidate tempo. Individual onsets are never treated as beats, so missed or
//! extra hits only weaken the score. The result then has to earn its place:
//!
//! * Below [`MIN_CONFIDENCE`] it is ignored and the current beat keeps running.
//! * If it agrees with the current beat, it nudges it.
//! * If it disagrees, it replaces the current beat only after explaining the same
//!   audio clearly better for several estimates in a row.
//!
//! A beat set by the user is taken as right, so whatever the audio suggests instead
//! is remembered as misheard. From then on it only helps to fine-tune the user's
//! beat, which lasts until something new is heard, such as the next song.
//!
//! This file is almost-entirely AI generated.

use crate::audio_analysis::FRAMES_PER_SECOND;
use std::collections::VecDeque;

const FPS: usize = FRAMES_PER_SECOND as usize;

const MIN_BPM: f64 = 80.0;
const MAX_BPM: f64 = 200.0;
const MIN_PERIOD: f64 = bpm_to_period(MAX_BPM);
const MAX_PERIOD: f64 = bpm_to_period(MIN_BPM);
const PERIOD_STEP: f64 = 0.1;
/// Settles ties between a tempo and its half or double.
const PREFERRED_BPM: f64 = 125.0;
const TEMPO_SPREAD_OCTAVES: f64 = 0.9;

const HISTORY_FRAMES: usize = 10 * FPS;
const MIN_HISTORY_FRAMES: usize = 4 * FPS;
const FRAMES_PER_ESTIMATE: u64 = FPS as u64 / 2;
const LOCAL_MEAN_RADIUS: usize = FPS / 2;
/// Live timing is loose, so onsets a frame or two apart should still match.
const ONSET_BLUR: [f64; 5] = [0.0625, 0.25, 0.375, 0.25, 0.0625];
/// Stops one loud knock from outweighing the rest of the history.
const MAX_ONSET_DEVIATIONS: f64 = 3.0;

/// Repetition is checked this many beats back, so a whole bar counts.
const BEATS_COMPARED: u32 = 4;
/// Longest lag to trust, as a fraction of the history.
const MAX_LAG_FRACTION: f64 = 0.6;
const PHASE_MEMORY_FRAMES: f64 = 5.0 * FRAMES_PER_SECOND as f64;
const PHASE_STEP: f64 = 0.5;

/// Steady noise and speech score around 0.1, music from 0.25 up to 0.95.
const MIN_CONFIDENCE: f64 = 0.25;
const SAME_TEMPO_TOLERANCE: f64 = 0.04;
/// Fraction of a beat.
const SAME_PHASE_TOLERANCE: f64 = 0.2;
/// How far a fully confident estimate moves a beat it agrees with. Weaker ones
/// move it less, tempo especially, since a tempo error keeps growing during a hold.
const TEMPO_GAIN: f64 = 0.5;
const PHASE_GAIN: f64 = 0.4;

const SUPPORT_TO_ACQUIRE: f64 = 0.5;
const SUPPORT_TO_REPLACE: f64 = 1.5;
const SUPPORT_TO_REPLACE_USER: f64 = 3.0;

/// How far the user's tempo can be from the one they mean. Four taps are easily a
/// few percent off, while a typed tempo is only rounded.
const TAPPED_TEMPO_TOLERANCE: f64 = 0.08;
const EXACT_TEMPO_TOLERANCE: f64 = 0.02;
/// For this long after the user sets the beat, the audio is still what they set it to.
const USER_CONTEXT_FRAMES: f64 = 5.0 * FRAMES_PER_SECOND as f64;
/// Forgets a mishearing after 45 s of music without it. Shorter than a song, so that
/// the next one can be followed even if it sounds like what was overruled.
const MISHEARING_MEMORY_ESTIMATES: u32 = 90;

/// How long after a sound its onset strength peaks.
const ONSET_DELAY_FRAMES: f64 = 3.5;

const fn bpm_to_period(bpm: f64) -> f64 {
    60.0 * FRAMES_PER_SECOND as f64 / bpm
}

/// A beat every `period` frames, one of them at frame `anchor`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BeatGrid {
    pub period: f64,
    pub anchor: f64,
}

impl BeatGrid {
    /// Fraction of a beat from this grid to the nearest beat of `other` around
    /// `frame`, positive when `other` is later.
    fn phase_error(&self, other: &BeatGrid, frame: f64) -> f64 {
        let nearest = other.anchor + ((frame - other.anchor) / other.period).round() * other.period;
        let beats = (nearest - self.anchor) / self.period;
        beats - beats.round()
    }

    fn has_same_tempo(&self, other: &BeatGrid) -> bool {
        (other.period / self.period - 1.0).abs() < SAME_TEMPO_TOLERANCE
    }

    fn agrees_with(&self, other: &BeatGrid, frame: f64) -> bool {
        self.has_same_tempo(other) && self.phase_error(other, frame).abs() < SAME_PHASE_TOLERANCE
    }

    /// This beat at half or double speed, if that matches the tempo of `current`.
    fn in_octave_of(&self, current: &BeatGrid, frame: f64) -> Option<BeatGrid> {
        [0.5, 2.0]
            .into_iter()
            .flat_map(|ratio| {
                [0.0, self.period].map(|shift| BeatGrid {
                    period: self.period * ratio,
                    anchor: self.anchor + shift,
                })
            })
            .filter(|beat| current.has_same_tempo(beat))
            .min_by(|a, b| {
                let distance = |beat| current.phase_error(beat, frame).abs();
                distance(a).total_cmp(&distance(b))
            })
    }

    /// Changes the tempo from `frame` onwards.
    fn retune(&mut self, period: f64, frame: f64) {
        self.anchor += ((frame - self.anchor) / self.period).round() * self.period;
        self.period = period;
    }

    fn nudge_towards(&mut self, other: &BeatGrid, confidence: f64, frame: f64) {
        let error = self.phase_error(other, frame) * self.period;
        let tempo_change = TEMPO_GAIN * confidence.powi(2) * (other.period - self.period);
        self.retune(self.period + tempo_change, frame);
        self.anchor += PHASE_GAIN * confidence * error;
    }
}

/// Something the audio suggested while the user knew better.
struct Mishearing {
    /// Relative to the user's beat period.
    period_ratio: f64,
    /// Sixteenth notes after the user's beat. Zero if the tempo itself was misheard.
    sixteenths_late: i32,
    estimates_since_heard: u32,
}

impl Mishearing {
    /// Describes how `heard` differs from the user's beat, or returns `None` if they are
    /// close enough to be the same.
    fn new(heard: &BeatGrid, user: &BeatGrid, tempo_tolerance: f64, frame: f64) -> Option<Self> {
        let period_ratio = heard.period / user.period;
        let phase_error = user.phase_error(heard, frame);
        // Mistaking the off-beat for the beat is common, so taps can be equally far
        // from either. That leaves little room for the sixteenth notes between them.
        let sixteenths_late = match phase_error.abs() {
            _ if (period_ratio - 1.0).abs() >= tempo_tolerance => 0,
            error if error < SAME_PHASE_TOLERANCE => return None,
            error if error > 0.5 - SAME_PHASE_TOLERANCE => 2,
            _ if phase_error < 0.0 => -1,
            _ => 1,
        };
        Some(Self {
            period_ratio,
            sixteenths_late,
            estimates_since_heard: 0,
        })
    }

    fn is_same_as(&self, other: &Self) -> bool {
        self.sixteenths_late == other.sixteenths_late
            && (other.period_ratio / self.period_ratio - 1.0).abs() < SAME_TEMPO_TOLERANCE
    }
}

struct UserChoice {
    tempo_tolerance: f64,
    phase: Phase,
    set_at: f64,
    mishearings: Vec<Mishearing>,
}

#[derive(PartialEq)]
enum Phase {
    SetByUser,
    Heard,
    NotYetHeard,
}

impl UserChoice {
    /// Corrects a beat heard in the audio for known mishearings, so that it can still
    /// fine-tune the user's beat. Returns the corrected beat and its confidence, or
    /// `None` if the audio has no usable beat.
    fn interpret(
        &mut self,
        heard: BeatGrid,
        beat: &BeatGrid,
        evidence: &Evidence,
    ) -> Option<(BeatGrid, f64)> {
        let now = evidence.end_frame;
        let confidence = evidence.repetition(heard.period);
        if confidence < MIN_CONFIDENCE {
            return None;
        }
        self.mishearings.retain_mut(|m| {
            m.estimates_since_heard += 1;
            m.estimates_since_heard < MISHEARING_MEMORY_ESTIMATES
        });
        let heard = heard.in_octave_of(beat, now).unwrap_or(heard);

        let Some(mishearing) = Mishearing::new(&heard, beat, self.tempo_tolerance, now) else {
            return Some((heard, confidence));
        };
        let sixteenths_late = mishearing.sixteenths_late;
        let has_user_tempo = sixteenths_late != 0;
        if has_user_tempo && self.phase != Phase::SetByUser {
            return Some((heard, confidence));
        }

        let known = self
            .mishearings
            .iter_mut()
            .find(|known| known.is_same_as(&mishearing));
        if let Some(known) = known {
            known.estimates_since_heard = 0;
        } else if now - self.set_at < USER_CONTEXT_FRAMES {
            self.mishearings.push(mishearing);
        } else {
            return Some((heard, confidence));
        }

        if has_user_tempo {
            let anchor = heard.anchor - f64::from(sixteenths_late) / 4.0 * heard.period;
            Some((BeatGrid { anchor, ..heard }, confidence))
        } else {
            let near = evidence.best_beat_near(beat.period, self.tempo_tolerance)?;
            self.interpret(near, beat, evidence)
        }
    }
}

/// A beat the audio suggests instead of the current one, which it replaces once it has
/// enough support.
struct ProposedBeat {
    beat: BeatGrid,
    /// Confidence built up over consecutive estimates, less whatever the current
    /// beat can claim from the same audio.
    support: f64,
}

pub struct BeatTracker {
    onsets: VecDeque<f32>,
    frame: u64,
    beat: Option<BeatGrid>,
    proposal: Option<ProposedBeat>,
    /// Set for as long as the current beat is the user's.
    user_choice: Option<UserChoice>,
}

impl BeatTracker {
    #[must_use]
    pub fn new() -> Self {
        Self {
            onsets: VecDeque::with_capacity(HISTORY_FRAMES + 1),
            frame: 0,
            beat: None,
            proposal: None,
            user_choice: None,
        }
    }

    /// Replaces the beat with one the user has just tapped.
    #[allow(clippy::cast_precision_loss)]
    pub fn set_beat(&mut self, mut beat: BeatGrid) {
        beat.anchor += ONSET_DELAY_FRAMES;
        // Only the last tap is exactly on the beat. Counting from an earlier one would
        // add up any error in the tapped tempo.
        beat.retune(beat.period, self.frame as f64);
        self.adopt(beat, TAPPED_TEMPO_TOLERANCE, Phase::SetByUser);
    }

    /// Moves the current beat, if any, to fall on `frame`.
    pub fn set_first_beat(&mut self, frame: f64) {
        let Some(beat) = self.beat else {
            return;
        };
        let tempo_tolerance = self
            .user_choice
            .as_ref()
            .map_or(EXACT_TEMPO_TOLERANCE, |user| user.tempo_tolerance);
        self.adopt(
            BeatGrid {
                anchor: frame + ONSET_DELAY_FRAMES,
                ..beat
            },
            tempo_tolerance,
            Phase::SetByUser,
        );
    }

    /// Changes the tempo, leaving it to the audio to say when the beat falls unless the
    /// user already has.
    #[allow(clippy::cast_precision_loss)]
    pub fn set_tempo(&mut self, period: f64) {
        let now = self.frame as f64;
        let mut beat = BeatGrid {
            period,
            anchor: now,
        };
        let mut phase = Phase::NotYetHeard;
        if let Some(mut current) = self.beat {
            // Halving or doubling the tempo doesn't move a beat the user placed earlier.
            if (current.has_same_tempo(&beat) || beat.in_octave_of(&current, now).is_some())
                && self
                    .user_choice
                    .as_ref()
                    .is_some_and(|user| user.phase == Phase::SetByUser)
            {
                phase = Phase::SetByUser;
            }
            current.retune(period, now);
            beat = current;
        }
        self.adopt(beat, EXACT_TEMPO_TOLERANCE, phase);
    }

    /// Replaces the beat with the user's. If only its timing has changed, the old one is
    /// remembered as misheard.
    #[allow(clippy::cast_precision_loss)]
    fn adopt(&mut self, beat: BeatGrid, tempo_tolerance: f64, phase: Phase) {
        let now = self.frame as f64;
        let (mut mishearings, old_tolerance) =
            self.user_choice.take().map_or((Vec::new(), 0.0), |user| {
                (user.mishearings, user.tempo_tolerance)
            });
        if let Some(old) = self.beat {
            for mishearing in &mut mishearings {
                mishearing.period_ratio *= old.period / beat.period;
            }
            let old = old.in_octave_of(&beat, now).unwrap_or(old);
            let tolerance = tempo_tolerance.max(old_tolerance);
            if let Some(mishearing) = Mishearing::new(&old, &beat, tolerance, now) {
                if mishearing.sixteenths_late == 0 {
                    // The tempo is different, so this is probably another song.
                    mishearings.clear();
                } else {
                    // Any other offsets were measured from where the beat used to fall.
                    mishearings.retain(|known| known.sixteenths_late == 0);
                    mishearings.push(mishearing);
                }
            }
        }

        self.beat = Some(beat);
        self.proposal = None;
        self.user_choice = Some(UserChoice {
            tempo_tolerance,
            phase,
            set_at: now,
            mishearings,
        });
    }

    /// Returns the current beat whenever fresh audio confirms or replaces it.
    #[allow(clippy::cast_precision_loss)]
    pub fn push(&mut self, onset_strength: f32) -> Option<BeatGrid> {
        self.onsets.push_back(onset_strength);
        self.frame += 1;
        if self.onsets.len() > HISTORY_FRAMES {
            self.onsets.pop_front();
        }
        if self.onsets.len() < MIN_HISTORY_FRAMES || !self.frame.is_multiple_of(FRAMES_PER_ESTIMATE)
        {
            return None;
        }

        let evidence = Evidence::new(&self.onsets, self.frame as f64);
        let estimate = evidence.best_beat();
        if !self.weigh(&estimate, &evidence) {
            return None;
        }
        self.beat.map(|beat| BeatGrid {
            anchor: beat.anchor - ONSET_DELAY_FRAMES,
            ..beat
        })
    }

    fn weigh(&mut self, estimate: &BeatGrid, evidence: &Evidence) -> bool {
        let now = evidence.end_frame;
        let interpreted = if let (Some(beat), Some(user)) = (&mut self.beat, &mut self.user_choice)
        {
            if now - user.set_at < USER_CONTEXT_FRAMES
                && let Some(near) = evidence.best_beat_near(beat.period, user.tempo_tolerance)
            {
                beat.period = near.period;
                if user.phase == Phase::NotYetHeard {
                    beat.anchor = near.anchor;
                    user.phase = Phase::Heard;
                }
            }
            user.interpret(*estimate, beat, evidence)
        } else {
            let estimate = self
                .beat
                .and_then(|beat| estimate.in_octave_of(&beat, now))
                .filter(|same_octave| evidence.repetition(same_octave.period) >= MIN_CONFIDENCE)
                .unwrap_or(*estimate);
            Some((estimate, evidence.repetition(estimate.period)))
        };
        let Some((estimate, confidence)) = interpreted else {
            return false;
        };
        let estimate = &estimate;
        if confidence < MIN_CONFIDENCE {
            return false;
        }

        let current_claim = match &mut self.beat {
            None => 0.0,
            Some(beat) if beat.agrees_with(estimate, now) => {
                beat.nudge_towards(estimate, confidence, now);
                self.proposal = None;
                return true;
            }
            Some(beat) if beat.has_same_tempo(estimate) => {
                confidence * evidence.onbeat_strength(beat) / evidence.onbeat_strength(estimate)
            }
            Some(beat) => evidence.repetition(beat.period).max(0.0),
        };
        let advantage = confidence * (confidence - current_claim);

        let support = match &self.proposal {
            Some(proposal) if proposal.beat.agrees_with(estimate, now) => {
                proposal.support + advantage
            }
            _ => advantage,
        };
        let required = match (&self.beat, &self.user_choice) {
            (None, _) => SUPPORT_TO_ACQUIRE,
            (Some(_), None) => SUPPORT_TO_REPLACE,
            (Some(_), Some(_)) => SUPPORT_TO_REPLACE_USER,
        };
        if support < required {
            self.proposal = Some(ProposedBeat {
                beat: *estimate,
                support,
            });
            return false;
        }

        // A tempo the user typed still stands if only the phase has changed.
        let keeps_tempo = self.beat.is_some_and(|beat| beat.has_same_tempo(estimate));
        self.user_choice
            .take_if(|user| user.phase == Phase::SetByUser || !keeps_tempo);
        self.beat = Some(*estimate);
        self.proposal = None;
        true
    }
}

/// The recent onsets, prepared for scoring candidate beats against.
struct Evidence {
    /// Deviation from the local average, oldest first.
    onsets: Vec<f64>,
    /// Similarity of the onsets to themselves shifted by each number of frames.
    correlation: Vec<f64>,
    end_frame: f64,
}

#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss
)]
impl Evidence {
    fn new(raw: &VecDeque<f32>, end_frame: f64) -> Self {
        let len = raw.len();
        let mut running_sum = Vec::with_capacity(len + 1);
        running_sum.push(0.0);
        for &onset in raw {
            running_sum.push(running_sum[running_sum.len() - 1] + f64::from(onset));
        }
        let centered: Vec<f64> = raw
            .iter()
            .enumerate()
            .map(|(i, &onset)| {
                let start = i.saturating_sub(LOCAL_MEAN_RADIUS);
                let end = (i + LOCAL_MEAN_RADIUS + 1).min(len);
                f64::from(onset) - (running_sum[end] - running_sum[start]) / (end - start) as f64
            })
            .collect();

        let mut onsets: Vec<f64> = (0..len)
            .map(|i| {
                ONSET_BLUR
                    .iter()
                    .enumerate()
                    .map(|(j, weight)| weight * centered[(i + j).saturating_sub(2).min(len - 1)])
                    .sum()
            })
            .collect();
        let deviation = (onsets.iter().map(|x| x * x).sum::<f64>() / len as f64).sqrt();
        let limit = MAX_ONSET_DEVIATIONS * deviation;
        for onset in &mut onsets {
            *onset = onset.clamp(-limit, limit);
        }

        let max_lag = (f64::from(BEATS_COMPARED) * MAX_PERIOD).min(MAX_LAG_FRACTION * len as f64);
        let correlation = (0..=max_lag as usize + 1)
            .map(|lag| {
                let (mut product, mut newer_energy, mut older_energy) = (0.0, 0.0, 0.0);
                for (newer, older) in onsets[lag..].iter().zip(&onsets) {
                    product += newer * older;
                    newer_energy += newer * newer;
                    older_energy += older * older;
                }
                let energy = (newer_energy * older_energy).sqrt();
                if energy > 0.0 { product / energy } else { 0.0 }
            })
            .collect();

        Self {
            onsets,
            correlation,
            end_frame,
        }
    }

    fn best_beat(&self) -> BeatGrid {
        self.best_beat_between(MIN_PERIOD, MAX_PERIOD)
    }

    /// The best beat of about the given tempo, unless the audio has none.
    fn best_beat_near(&self, period: f64, tolerance: f64) -> Option<BeatGrid> {
        let (shortest, longest) = (period * (1.0 - tolerance), period * (1.0 + tolerance));
        let best = self.best_beat_between(shortest, longest);
        // At the edge, it would be the flank of a peak at some other tempo.
        let is_peak = (shortest + PERIOD_STEP..longest - PERIOD_STEP).contains(&best.period);
        (is_peak && self.repetition(best.period) >= MIN_CONFIDENCE).then_some(best)
    }

    fn best_beat_between(&self, shortest: f64, longest: f64) -> BeatGrid {
        let score = |period: f64| {
            let octaves = (bpm_to_period(PREFERRED_BPM) / period).log2();
            let preference = (-0.5 * (octaves / TEMPO_SPREAD_OCTAVES).powi(2)).exp();
            self.repetition(period) * preference
        };
        let steps = ((longest - shortest) / PERIOD_STEP) as u32;
        let (coarse_period, peak) = (0..=steps)
            .map(|step| shortest + f64::from(step) * PERIOD_STEP)
            .map(|period| (period, score(period)))
            .max_by(|(_, a), (_, b)| a.total_cmp(b))
            .unwrap_or((shortest, 0.0));

        // The peak lies between steps, and rounding it would drift during a long hold.
        let below = score(coarse_period - PERIOD_STEP);
        let above = score(coarse_period + PERIOD_STEP);
        let curvature = below - 2.0 * peak + above;
        let peak_offset = if curvature < 0.0 {
            (0.5 * (below - above) / curvature).clamp(-0.5, 0.5)
        } else {
            0.0
        };
        let period = coarse_period + peak_offset * PERIOD_STEP;

        (0..(period / PHASE_STEP) as u32)
            .map(|step| BeatGrid {
                period,
                anchor: self.end_frame - f64::from(step) * PHASE_STEP,
            })
            .map(|beat| (beat, self.onbeat_strength(&beat)))
            .max_by(|(_, a), (_, b)| a.total_cmp(b))
            .map_or(
                BeatGrid {
                    period,
                    anchor: self.end_frame,
                },
                |(beat, _)| beat,
            )
    }

    /// How well the onsets repeat every `period` frames, from 0 (not at all) to 1.
    fn repetition(&self, period: f64) -> f64 {
        let longest = (self.correlation.len() - 1) as f64;
        let (sum, count) = (1..=BEATS_COMPARED)
            .map(|beats| f64::from(beats) * period)
            .take_while(|&lag| lag < longest)
            .fold((0.0, 0.0), |(sum, count), lag| {
                (sum + interpolate(&self.correlation, lag), count + 1.0)
            });
        if count > 0.0 { sum / count } else { 0.0 }
    }

    /// Average onset on the beats, favoring recent ones.
    fn onbeat_strength(&self, beat: &BeatGrid) -> f64 {
        let latest = (self.end_frame - beat.anchor).rem_euclid(beat.period);
        let (mut sum, mut total_weight) = (0.0, 0.0);
        let mut age = latest;
        while age <= (self.onsets.len() - 1) as f64 {
            let weight = (-age / PHASE_MEMORY_FRAMES).exp();
            let index = (self.onsets.len() - 1) as f64 - age;
            sum += weight * interpolate(&self.onsets, index).max(0.0);
            total_weight += weight;
            age += beat.period;
        }
        if total_weight > 0.0 {
            sum / total_weight
        } else {
            0.0
        }
    }
}

#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss
)]
fn interpolate(values: &[f64], index: f64) -> f64 {
    let x = index.fract();
    let at = |offset: usize| {
        values[(index as usize + offset)
            .saturating_sub(1)
            .min(values.len() - 1)]
    };
    let (before, below, above, after) = (at(0), at(1), at(2), at(3));

    // Catmull-Rom. Linear interpolation would flatten any peak between two
    // values, which pulls the tempo towards whole numbers of frames.
    let slope = 0.5 * (above - before);
    let bend = before - 2.5 * below + 2.0 * above - 0.5 * after;
    let twist = 0.5 * (after - before) + 1.5 * (below - above);
    below + x * (slope + x * (bend + x * twist))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio_analysis::AudioAnalyzer;

    struct Noise(u32);

    impl Noise {
        /// Uniform in 0..1.
        fn next(&mut self) -> f32 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 17;
            self.0 ^= self.0 << 5;
            (self.0 >> 8) as f32 / (1 << 24) as f32
        }
    }

    /// Feeds `seconds` of onsets, `strength(frames since the last beat, beat number)`
    /// on top of noise, and returns every beat reported.
    fn play(
        tracker: &mut BeatTracker,
        noise: &mut Noise,
        seconds: usize,
        rhythm: &BeatGrid,
        strength: impl Fn(f64, i64) -> f32,
    ) -> Vec<BeatGrid> {
        (0..seconds * FPS)
            .filter_map(|_| {
                let beats = (tracker.frame as f64 + 1.0 - rhythm.anchor) / rhythm.period;
                let since_beat = (beats - beats.floor()) * rhythm.period;
                tracker.push(strength(since_beat, beats.floor() as i64) + 0.3 * noise.next())
            })
            .collect()
    }

    fn rhythm(bpm: f64) -> BeatGrid {
        BeatGrid {
            period: bpm_to_period(bpm),
            anchor: 17.0,
        }
    }

    fn pulse(since_beat: f64, _: i64) -> f32 {
        if since_beat < 3.0 { 1.0 } else { 0.0 }
    }

    fn no_pulse(_: f64, _: i64) -> f32 {
        0.0
    }

    /// Whether `heard` is `actual`, allowing for the pulses' width and onset delay.
    fn matches(heard: &BeatGrid, actual: &BeatGrid, frame: f64) -> bool {
        let phase_error = actual.phase_error(heard, frame) * actual.period;
        (heard.period / actual.period - 1.0).abs() < 0.01 && phase_error.abs() < 4.0
    }

    #[test]
    fn finds_tempo_and_phase() {
        for bpm in [82.0, 100.0, 128.0, 150.0] {
            let mut tracker = BeatTracker::new();
            let beats = play(&mut tracker, &mut Noise(1), 10, &rhythm(bpm), pulse);
            let heard = beats.last().expect("no beat found");
            assert!(matches(heard, &rhythm(bpm), 1000.0), "{bpm}: {heard:?}");
        }
    }

    #[test]
    fn reports_nothing_without_a_steady_beat() {
        let mut tracker = BeatTracker::new();
        let mut noise = Noise(2);
        let beats = (0..120 * FPS)
            .filter_map(|_| {
                let onset = if noise.next() < 0.03 { 1.0 } else { 0.0 };
                tracker.push(onset + 0.3 * noise.next())
            })
            .count();
        assert_eq!(beats, 0);
    }

    /// The drums have to return close enough to the held beat to rejoin it.
    #[test]
    fn keeps_the_beat_through_a_breakdown() {
        for seed in 1..=8 {
            let (mut tracker, mut noise) = (BeatTracker::new(), Noise(seed));
            play(&mut tracker, &mut noise, 20, &rhythm(126.0), pulse);
            play(&mut tracker, &mut noise, 30, &rhythm(126.0), no_pulse);

            let held = tracker.beat.expect("beat was dropped");
            let actual = rhythm(126.0);
            assert!(actual.agrees_with(&held, 5000.0), "{seed}: {held:?}");
        }
    }

    #[test]
    fn a_brief_tempo_change_does_not_replace_the_beat() {
        let (mut tracker, mut noise) = (BeatTracker::new(), Noise(4));
        play(&mut tracker, &mut noise, 20, &rhythm(126.0), pulse);
        play(&mut tracker, &mut noise, 5, &rhythm(95.0), pulse);
        let beats = play(&mut tracker, &mut noise, 20, &rhythm(126.0), pulse);

        assert!(beats.iter().all(|b| rhythm(126.0).has_same_tempo(b)));
    }

    #[test]
    fn follows_a_lasting_tempo_change() {
        let (mut tracker, mut noise) = (BeatTracker::new(), Noise(5));
        play(&mut tracker, &mut noise, 20, &rhythm(120.0), pulse);
        let beats = play(&mut tracker, &mut noise, 12, &rhythm(140.0), pulse);

        let heard = beats.last().expect("no beat found");
        assert!(matches(heard, &rhythm(140.0), 3200.0), "{heard:?}");
    }

    #[test]
    fn dropping_every_other_hit_does_not_halve_the_tempo() {
        let (mut tracker, mut noise) = (BeatTracker::new(), Noise(6));
        play(&mut tracker, &mut noise, 20, &rhythm(160.0), pulse);
        let beats = play(&mut tracker, &mut noise, 20, &rhythm(160.0), |t, beat| {
            if beat % 2 == 0 { pulse(t, beat) } else { 0.0 }
        });

        assert!(!beats.is_empty());
        assert!(beats.iter().all(|b| rhythm(160.0).has_same_tempo(b)));
    }

    /// Louder between the beats than on them, which is what the tracker locks on to.
    fn loud_off_beat(since_beat: f64, _: i64) -> f32 {
        match since_beat {
            t if t < 3.0 => 0.5,
            t if (20.0..23.0).contains(&t) => 1.0,
            _ => 0.0,
        }
    }

    #[test]
    fn a_tapped_beat_outranks_the_audio_until_the_music_changes() {
        let actual = rhythm(150.0);
        let (mut tracker, mut noise) = (BeatTracker::new(), Noise(8));
        play(&mut tracker, &mut noise, 20, &actual, loud_off_beat);
        assert!(!actual.agrees_with(&tracker.beat.unwrap(), 2000.0));

        let period = actual.period * 1.03;
        let last_tap = actual.anchor + 50.0 * actual.period + 3.0 - ONSET_DELAY_FRAMES;
        let tapped = BeatGrid {
            period,
            anchor: last_tap - 15.0 * period,
        };
        tracker.set_beat(tapped);
        play(&mut tracker, &mut noise, 60, &actual, loud_off_beat);
        play(&mut tracker, &mut noise, 20, &actual, no_pulse);
        play(&mut tracker, &mut noise, 40, &actual, loud_off_beat);
        let held = tracker.beat.unwrap();
        assert!(matches(&held, &actual, 14_000.0), "{held:?}");

        let next = rhythm(110.0);
        let beats = play(&mut tracker, &mut noise, 15, &next, pulse);
        assert!(matches(beats.last().unwrap(), &next, 15_500.0));
    }

    #[test]
    fn a_first_beat_moves_the_beat_off_what_the_audio_suggests() {
        let actual = rhythm(150.0);
        let (mut tracker, mut noise) = (BeatTracker::new(), Noise(11));
        play(&mut tracker, &mut noise, 20, &actual, loud_off_beat);
        assert!(!actual.agrees_with(&tracker.beat.unwrap(), 2000.0));

        tracker.set_first_beat(actual.anchor + 50.0 * actual.period);
        play(&mut tracker, &mut noise, 60, &actual, loud_off_beat);
        let held = tracker.beat.unwrap();
        assert!(matches(&held, &actual, 8000.0), "{held:?}");
    }

    #[test]
    fn a_first_beat_set_in_a_breakdown_outlasts_it() {
        let actual = rhythm(150.0);
        let (mut tracker, mut noise) = (BeatTracker::new(), Noise(13));
        play(&mut tracker, &mut noise, 20, &actual, loud_off_beat);
        play(&mut tracker, &mut noise, 12, &actual, no_pulse);
        let misheard = tracker.beat.unwrap();
        assert!(!actual.agrees_with(&misheard, 3200.0));

        tracker.set_first_beat(actual.anchor + 80.0 * actual.period);
        play(&mut tracker, &mut noise, 8, &actual, no_pulse);
        play(&mut tracker, &mut noise, 40, &actual, loud_off_beat);
        let held = tracker.beat.unwrap();
        assert!(held.has_same_tempo(&misheard), "{held:?}");
        assert!(matches(&held, &actual, 8000.0), "{held:?}");
    }

    #[test]
    fn taps_in_a_breakdown_outlast_it() {
        let actual = rhythm(150.0);
        let nothing: fn(&mut BeatTracker) = |_| {};
        let type_tempo: fn(&mut BeatTracker) = |tracker| tracker.set_tempo(bpm_to_period(150.0));
        let press_first_beat: fn(&mut BeatTracker) =
            |tracker| tracker.set_first_beat(tracker.beat.unwrap().anchor);

        for then in [nothing, type_tempo, press_first_beat] {
            let (mut tracker, mut noise) = (BeatTracker::new(), Noise(14));
            play(&mut tracker, &mut noise, 20, &actual, loud_off_beat);
            play(&mut tracker, &mut noise, 12, &actual, no_pulse);
            assert!(!actual.agrees_with(&tracker.beat.unwrap(), 3200.0));

            for (i, sloppiness) in [-1.0, 1.0, -0.5, 0.0].into_iter().enumerate() {
                tracker.set_beat(BeatGrid {
                    period: actual.period * (1.0 + 0.03 * sloppiness),
                    anchor: actual.anchor + (80 + i) as f64 * actual.period + 2.0 * sloppiness,
                });
            }
            then(&mut tracker);
            play(&mut tracker, &mut noise, 8, &actual, no_pulse);
            play(&mut tracker, &mut noise, 40, &actual, loud_off_beat);

            let held = tracker.beat.unwrap();
            assert!(matches(&held, &actual, 8000.0), "{held:?}");
        }
    }

    #[test]
    fn tapping_a_new_song_does_not_rule_out_the_last_one() {
        let (last, new) = (rhythm(126.0), rhythm(110.0));
        let (mut tracker, mut noise) = (BeatTracker::new(), Noise(15));
        play(&mut tracker, &mut noise, 20, &last, pulse);
        play(&mut tracker, &mut noise, 10, &last, no_pulse);
        tracker.set_beat(new);
        play(&mut tracker, &mut noise, 15, &new, pulse);
        assert!(new.has_same_tempo(&tracker.beat.unwrap()));

        play(&mut tracker, &mut noise, 15, &last, pulse);
        assert!(last.has_same_tempo(&tracker.beat.unwrap()));
    }

    #[test]
    fn a_typed_tempo_takes_its_phase_from_the_audio() {
        let actual = rhythm(174.0);
        let every_other = |t, beat| if beat % 2 == 0 { pulse(t, beat) } else { 0.0 };
        let (mut tracker, mut noise) = (BeatTracker::new(), Noise(9));
        play(&mut tracker, &mut noise, 20, &actual, every_other);
        assert!(tracker.beat.unwrap().has_same_tempo(&rhythm(87.0)));

        tracker.set_tempo(actual.period);
        let beats = play(&mut tracker, &mut noise, 30, &actual, every_other);
        assert!(matches(beats.last().unwrap(), &actual, 5000.0));
    }

    #[test]
    fn typing_half_the_tempo_keeps_the_tapped_phase() {
        let actual = rhythm(150.0);
        let (mut tracker, mut noise) = (BeatTracker::new(), Noise(10));
        play(&mut tracker, &mut noise, 20, &actual, loud_off_beat);
        tracker.set_beat(BeatGrid {
            anchor: actual.anchor + 50.0 * actual.period,
            ..actual
        });
        play(&mut tracker, &mut noise, 15, &actual, loud_off_beat);

        tracker.set_tempo(2.0 * actual.period);
        play(&mut tracker, &mut noise, 30, &actual, loud_off_beat);

        let held = tracker.beat.unwrap();
        assert!(held.has_same_tempo(&rhythm(75.0)), "{held:?}");
        let on_beat = actual.phase_error(&held, 6500.0) * actual.period;
        assert!(on_beat.abs() < 4.0, "{held:?}");
    }

    #[test]
    fn placing_a_beat_does_not_loosen_a_typed_tempo() {
        let (typed, music) = (bpm_to_period(128.0), rhythm(132.0));
        let first_beat_after: fn(&mut BeatTracker) = |tracker| {
            tracker.set_tempo(bpm_to_period(128.0));
            tracker.set_first_beat(2010.0);
        };
        let taps_before: fn(&mut BeatTracker) = |tracker| {
            tracker.set_beat(BeatGrid {
                anchor: 1990.0,
                ..rhythm(127.0)
            });
            tracker.set_tempo(bpm_to_period(128.0));
        };

        for set in [first_beat_after, taps_before] {
            let (mut tracker, mut noise) = (BeatTracker::new(), Noise(12));
            play(&mut tracker, &mut noise, 20, &music, pulse);
            set(&mut tracker);
            play(&mut tracker, &mut noise, 20, &music, pulse);

            let held = tracker.beat.unwrap();
            assert!((held.period / typed - 1.0).abs() < 0.01, "{held:?}");
        }
    }

    /// A quiet kick with everything below 300 Hz missing, buried in hiss.
    #[test]
    fn hears_a_kick_through_a_poor_microphone() {
        for sample_rate in [16_000, 44_100] {
            let mut analyzer = AudioAnalyzer::new(sample_rate);
            let (mut tracker, mut noise) = (BeatTracker::new(), Noise(7));
            let actual = rhythm(124.0);

            let heard = (0..sample_rate * 10)
                .filter_map(|i| {
                    let frame = f64::from(i) / f64::from(sample_rate) * FPS as f64;
                    let since_kick =
                        ((frame - actual.anchor).rem_euclid(actual.period) / FPS as f64) as f32;
                    let kick = (std::f32::consts::TAU * 400.0 * since_kick).sin()
                        * (-since_kick / 0.03).exp();
                    let hiss = noise.next() - 0.5;
                    let analysis = analyzer.push_sample(0.004 * kick + 0.002 * hiss)?;
                    tracker.push(analysis.onset_strength)
                })
                .last()
                .expect("no beat found");
            assert!(matches(&heard, &actual, 1000.0), "{sample_rate}: {heard:?}");
        }
    }
}
