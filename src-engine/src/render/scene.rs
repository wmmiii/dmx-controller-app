use std::cmp::Ordering;

use crate::{
    audio::AudioAnalysis,
    beat::effective_beat_metadata,
    palette::interpolated_scene_palette,
    proto::{
        BeatMetadata, Duration, Effect, Project, TargetedEffect,
        scene::{
            TileMap,
            tile::{LoopDetails, OneShotDetails, TimingDetails, Transition},
        },
    },
    render::{render_target::RenderTarget, util::apply_effect},
};

impl Eq for TileMap {}

impl PartialOrd for TileMap {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for TileMap {
    fn cmp(&self, other: &Self) -> Ordering {
        other
            .priority
            .cmp(&self.priority)
            .then_with(|| self.x.cmp(&other.x))
            .then_with(|| self.y.cmp(&other.y))
    }
}

impl Duration {
    #[must_use]
    pub fn as_ms(&self, beat_metadata: &BeatMetadata) -> f64 {
        match self.amount {
            Some(crate::proto::duration::Amount::Ms(ms)) => f64::from(ms),
            Some(crate::proto::duration::Amount::Beat(b)) => b * beat_metadata.length_ms,
            None => panic!("Unknown duration type!"),
        }
    }
}

pub fn render_scene<T: RenderTarget<T>>(
    scene_id: u64,
    render_target: &mut T,
    system_t: u64,
    frame: u32,
    project: &Project,
    audio_analysis: &AudioAnalysis,
) -> Result<(), String> {
    let Some(scene) = project.scenes.get(&scene_id) else {
        return Err(format!("Could not find scene {scene_id}"));
    };

    let Some(beat_metadata) = effective_beat_metadata(project, system_t) else {
        return Err("Live beat not set!".to_string());
    };

    let beat_t = beat_metadata.beat_t(system_t)?;

    let color_palette = interpolated_scene_palette(project, scene_id, system_t);

    // Sort tiles by priority, then y (descending), then x (descending)
    let mut tile_map = scene.tile_map.clone();
    tile_map.sort();
    tile_map.reverse();

    for tile_map_entry in &tile_map {
        let Some(tile) = &tile_map_entry.tile else {
            continue;
        };

        // Calculate amount (fade in/out)
        let mut amount: f64 = match &tile.transition {
            Some(Transition::AbsoluteStrength(a)) => f64::from(*a),
            Some(Transition::StartFadeInMs(fade_in_time)) => match &tile.timing_details {
                Some(TimingDetails::OneShot(OneShotDetails {
                    duration: Some(duration),
                })) => {
                    #[allow(clippy::cast_sign_loss)]
                    #[allow(clippy::cast_possible_truncation)]
                    if system_t
                        .checked_sub(*fade_in_time)
                        .is_some_and(|elapsed| elapsed <= duration.as_ms(&beat_metadata) as u64)
                    {
                        1.0
                    } else {
                        0.0
                    }
                }
                Some(TimingDetails::Loop(LoopDetails {
                    fade_in: Some(fade_in_duration),
                    fade_out: _,
                })) =>
                {
                    #[allow(clippy::cast_precision_loss)]
                    ((system_t as f64 - *fade_in_time as f64)
                        / fade_in_duration.as_ms(&beat_metadata))
                    .clamp(0.0, 1.0)
                }
                _ => 0.0,
            },
            Some(Transition::StartFadeOutMs(fade_out_time)) => match &tile.timing_details {
                Some(TimingDetails::Loop(LoopDetails {
                    fade_in: _,
                    fade_out: Some(fade_out_duration),
                })) =>
                {
                    #[allow(clippy::cast_precision_loss)]
                    (1.0 - ((system_t as f64 - *fade_out_time as f64)
                        / fade_out_duration.as_ms(&beat_metadata)))
                    .clamp(0.0, 1.0)
                }
                _ => 0.0,
            },
            _ => panic!("Unknown transition type!"),
        };

        amount *= match tile.audio_details {
            Some(audio_details) => {
                let low = audio_details.low_band as usize;
                let high = (audio_details.high_band as usize).min(audio_analysis.bands.len() - 1);
                let attenuation = if low <= high {
                    audio_analysis.bands[low..=high]
                        .iter()
                        .copied()
                        .fold(0.0_f32, f32::max)
                } else {
                    audio_analysis.all
                };
                let range = audio_details.max_range - audio_details.min_range;
                if range == 0.0 {
                    0.0
                } else {
                    f64::from(((attenuation - audio_details.min_range) / range).clamp(0.0, 1.0))
                }
            }
            None => 1.0,
        };

        if amount == 0.0 {
            continue;
        }

        // Calculate effect timing
        let effect_t: Option<f64> = match (tile.timing_details, tile.transition) {
            (
                Some(TimingDetails::OneShot(OneShotDetails {
                    duration: Some(duration),
                })),
                Some(Transition::StartFadeInMs(fade_in_time)),
            ) => Some(
                #[allow(clippy::cast_precision_loss)]
                ((system_t - fade_in_time) as f64 / duration.as_ms(&beat_metadata)).clamp(0.0, 1.0),
            ),
            _ => None,
        };

        let before = render_target.clone();
        let mut after = render_target.clone();

        // Process tile based on description type
        for channel in &tile.targeted_effects {
            if let TargetedEffect {
                effect:
                    Some(Effect {
                        effect: Some(effect),
                        ..
                    }),
                output_target: Some(output_target),
            } = channel
            {
                apply_effect(
                    project,
                    &mut after,
                    output_target,
                    system_t,
                    effect_t.as_ref(),
                    beat_t,
                    frame,
                    effect,
                    &color_palette,
                );
            }
        }

        // Interpolate between before and after based on amount
        render_target.interpolate(&before, &after, amount);
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;
    use crate::proto::{
        DisplayRenderTarget, FixtureState, OutputTarget, Scene, duration, effect::StaticEffect,
        output_target::Output, scene::Tile,
    };

    const NOW: u64 = 10_000;

    fn render_dimmer(timing: TimingDetails, transition: Transition) -> f32 {
        let tile = Tile {
            timing_details: Some(timing),
            transition: Some(transition),
            targeted_effects: vec![TargetedEffect {
                effect: Some(Effect {
                    effect: Some(crate::proto::effect::Effect::StaticEffect(StaticEffect {
                        state: Some(FixtureState {
                            dimmer: Some(1.0),
                            ..Default::default()
                        }),
                    })),
                }),
                output_target: Some(OutputTarget {
                    output: Some(Output::Display(1)),
                }),
            }],
            ..Default::default()
        };
        let scene = Scene {
            tile_map: vec![TileMap {
                tile: Some(tile),
                ..Default::default()
            }],
            ..Default::default()
        };
        let project = Project {
            scenes: HashMap::from([(1, scene)]),
            live_beat: Some(BeatMetadata {
                length_ms: 500.0,
                offset_ms: NOW + 100,
            }),
            ..Default::default()
        };
        let mut render_target = DisplayRenderTarget {
            id: 1,
            ..Default::default()
        };

        render_scene(
            1,
            &mut render_target,
            NOW,
            0,
            &project,
            &AudioAnalysis::default(),
        )
        .unwrap();

        render_target.dimmer
    }

    #[test]
    fn transitions_starting_after_the_frame_have_not_begun() {
        let one_beat = Duration {
            amount: Some(duration::Amount::Beat(1.0)),
        };
        let looping = TimingDetails::Loop(LoopDetails {
            fade_in: Some(one_beat),
            fade_out: Some(one_beat),
        });
        let one_shot = TimingDetails::OneShot(OneShotDetails {
            duration: Some(one_beat),
        });
        let future = NOW + 5;

        assert_eq!(
            render_dimmer(looping, Transition::StartFadeInMs(future)),
            0.0
        );
        assert_eq!(
            render_dimmer(one_shot, Transition::StartFadeInMs(future)),
            0.0
        );
        assert_eq!(
            render_dimmer(looping, Transition::StartFadeOutMs(future)),
            1.0
        );
    }
}
