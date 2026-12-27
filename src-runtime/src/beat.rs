use crate::events::EventSink;
use dmx_engine::beat::{BeatSampler, UserBeatInput, transition_beat};
use dmx_engine::project;
#[cfg(feature = "audio")]
use dmx_engine::proto::BeatMetadata;
use std::sync::{Arc, Mutex};

/// Corrections smaller than these can't be seen, and each one sends the whole
/// project to the frontend.
#[cfg(feature = "audio")]
const MIN_PHASE_CORRECTION_MS: f64 = 5.0;
#[cfg(feature = "audio")]
const MIN_BPM_CORRECTION: f64 = 0.05;
/// Most recorded music has a whole-number tempo.
#[cfg(feature = "audio")]
const BPM_SNAP_TOLERANCE: f64 = 0.1;

pub type SharedBeatSampler = Arc<Mutex<BeatSampler>>;

pub fn add_user_sample(sampler: &mut BeatSampler, events: &dyn EventSink, t: u64) {
    if let Some(new_beat) = sampler.add_sample(t) {
        match project::with_project_mut(|project| transition_beat(project, &new_beat, t)) {
            Ok(()) => {
                sampler.set_input(UserBeatInput::Beat(new_beat));
                events.project_updated();
            }
            Err(e) => log::error!("Failed to apply beat transition: {e}"),
        }
    }

    events.beat_sampled();
}

/// Moves the project onto a beat heard in live audio.
#[cfg(feature = "audio")]
pub(crate) fn apply_audio_beat(events: &dyn EventSink, length_ms: f64, offset_ms: u64, t: u64) {
    let bpm = 60_000.0 / length_ms;
    let snaps = (bpm - bpm.round()).abs() < BPM_SNAP_TOLERANCE;
    let heard = BeatMetadata {
        length_ms: if snaps {
            60_000.0 / bpm.round()
        } else {
            length_ms
        },
        offset_ms,
    };

    let corrected = project::with_project_mut(|project| {
        let is_beat_close = project
            .live_beat
            .is_some_and(|current| is_beat_close(&current, &heard, t));
        if !is_beat_close {
            transition_beat(project, &heard, t)?;
        }
        Ok(!is_beat_close)
    });
    match corrected {
        Ok(true) => events.project_updated(),
        Ok(false) => {}
        Err(e) => log::error!("Failed to apply beat transition: {e}"),
    }

    events.beat_sampled();
}

#[cfg(feature = "audio")]
fn is_beat_close(current: &BeatMetadata, heard: &BeatMetadata, t: u64) -> bool {
    let (Ok(current_beat_t), Ok(heard_beat_t)) = (current.beat_t(t), heard.beat_t(t)) else {
        return false;
    };
    let beats_apart = current_beat_t - heard_beat_t;
    let phase_error_ms = (beats_apart - beats_apart.round()).abs() * heard.length_ms;
    let bpm_error = (60_000.0 / current.length_ms - 60_000.0 / heard.length_ms).abs();

    phase_error_ms < MIN_PHASE_CORRECTION_MS && bpm_error < MIN_BPM_CORRECTION
}

#[cfg(all(test, feature = "audio"))]
mod tests {
    use super::*;

    #[test]
    fn whole_beats_apart_counts_as_the_same_beat() {
        let current = BeatMetadata {
            length_ms: 500.0,
            offset_ms: 1_000,
        };
        let at = |offset_ms| BeatMetadata {
            length_ms: 500.0,
            offset_ms,
        };

        assert!(is_beat_close(&current, &at(61_002), 61_100));
        assert!(!is_beat_close(&current, &at(61_020), 61_100));
        assert!(!is_beat_close(&current, &at(61_250), 61_100));
    }
}
