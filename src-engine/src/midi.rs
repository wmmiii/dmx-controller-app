use std::borrow::Cow;
use std::collections::HashMap;

use crate::beat::{set_bpm, set_first_beat};
use crate::palette::activate_palette;
use crate::project;
use crate::proto::{
    self,
    controller_bindings::{
        ColorPaletteId, InputBinding, MidiChannel, TileStrengthAction, TileStrengthId,
        input_binding::{Action, Binding, Id},
        midi_channel::InputType,
    },
};
use crate::tile::{calculate_tile_strength, enable_tile, toggle_tile};

static NOTE_ON: &str = "144,";
static NOTE_OFF: &str = "128,";

/// Result of applying every action bound to a MIDI input
#[derive(Debug, Clone, Default)]
pub struct ActionResult {
    /// Whether the project was modified
    pub modified: bool,
    /// The actions that ran, some of which (e.g. beat actions) the runtime also handles
    pub actions: Vec<Action>,
}

/// Whether a binding applies right now. Anything belonging to a scene only applies while that
/// scene is active.
fn is_in_context(project: &proto::Project, id: &Id) -> bool {
    match id {
        Id::BeatMatchId(_) | Id::FirstBeatId(_) | Id::SetTempoId(_) => true,
        Id::TileStrengthId(TileStrengthId { scene_id, .. })
        | Id::ColorPaletteId(ColorPaletteId { scene_id, .. }) => *scene_id == project.active_scene,
    }
}

fn midi_bindings_in_context(
    project: &proto::Project,
    device_binding_id: u64,
) -> impl Iterator<Item = (&MidiChannel, Id, Action)> {
    project
        .controller_bindings
        .as_ref()
        .and_then(|bindings| bindings.device_bindings.get(&device_binding_id))
        .into_iter()
        .flat_map(|device| device.input_bindings.values())
        .filter_map(|input| {
            let InputBinding {
                binding: Some(Binding::MidiChannel(channel)),
                id: Some(id),
                action: Some(action),
            } = input
            else {
                return None;
            };
            Some((channel, *id, *action))
        })
        .filter(|(_, id, _)| is_in_context(project, id))
}

/// Applies every action bound to a MIDI input in the current context.
///
/// Returns information about whether the project was modified and which actions need to be
/// handled by the runtime.
pub fn perform_action(
    device_binding_id: u64,
    original_channel: &str,
    original_value: f64,
    t: u64,
) -> Result<ActionResult, String> {
    project::with_project_mut(|project| {
        // For note on and off values we simply map the "NOTE_OFF" channel type to the "NODE_ON" with a value of 0.0.
        let (channel, value): (Cow<str>, f64) = if original_channel.starts_with(NOTE_ON) {
            (Cow::Borrowed(original_channel), 1.0)
        } else if original_channel.starts_with(NOTE_OFF) {
            (Cow::Owned(original_channel.replace(NOTE_OFF, NOTE_ON)), 0.0)
        } else {
            (Cow::Borrowed(original_channel), original_value)
        };

        let bound: Vec<(InputType, Id, Action)> =
            midi_bindings_in_context(project, device_binding_id)
                .filter(|(midi, ..)| midi.channel_id == channel)
                .map(|(midi, id, action)| (midi.r#type(), id, action))
                .collect();

        let mut result = ActionResult::default();
        for (input_type, id, action) in bound {
            if let Some(modified) = apply_action(project, input_type, id, action, value, t)? {
                result.modified |= modified;
                result.actions.push(action);
            }
        }
        Ok(result)
    })
}

/// Returns whether the project was modified, or `None` if the input doesn't trigger the action
/// (e.g. a button release).
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn apply_action(
    project: &mut proto::Project,
    input_type: InputType,
    id: Id,
    action: Action,
    value: f64,
    t: u64,
) -> Result<Option<bool>, String> {
    let pressed = value > 0.5;

    match (id, action) {
        (Id::BeatMatchId(_), Action::BeatMatchAction(_)) => {
            Ok((input_type == InputType::Binary && pressed).then_some(false))
        }
        (Id::FirstBeatId(_), Action::FirstBeatAction(_)) => {
            if input_type == InputType::Binary && pressed {
                set_first_beat(project, t)?;
                Ok(Some(true))
            } else {
                Ok(None)
            }
        }
        (Id::SetTempoId(_), Action::SetTempoAction(_)) => {
            // Calculate BPM from fader value (80-207 BPM range)
            set_bpm(project, (value * 127.0 + 80.0).floor() as u16)?;
            Ok(Some(true))
        }
        (Id::TileStrengthId(tile_id), Action::TileStrengthAction(tile_action)) => Ok(Some(
            perform_tile_strength(project, tile_id, tile_action, input_type, value, t),
        )),
        (Id::ColorPaletteId(id), Action::ColorPaletteAction(_)) => {
            // Ignore button releases, which would otherwise select the palette again
            if pressed && let Some(scene) = project.scenes.get_mut(&id.scene_id) {
                Ok(Some(activate_palette(scene, id.palette_id, t)))
            } else {
                Ok(None)
            }
        }
        // The ID and action describe different things, so there's nothing sensible to do.
        _ => Ok(None),
    }
}

/// Performs tile strength action - either sets absolute strength (fader) or toggles (button).
fn perform_tile_strength(
    project: &mut proto::Project,
    id: TileStrengthId,
    action: TileStrengthAction,
    input_type: InputType,
    value: f64,
    t: u64,
) -> bool {
    if let Some(scene) = project.scenes.get_mut(&id.scene_id)
        && let Some(tile_entry) = scene.tile_map.iter_mut().find(|tm| tm.id == id.tile_id)
        && let Some(tile) = tile_entry.tile.as_mut()
    {
        let beat = match &project.live_beat {
            Some(b) => *b,
            None => return false,
        };
        #[allow(clippy::cast_possible_truncation)]
        if input_type == InputType::Continuous {
            // Fader input - set absolute strength
            tile.transition = Some(proto::scene::tile::Transition::AbsoluteStrength(
                if action.invert {
                    1.0 - value as f32
                } else {
                    value as f32
                },
            ));
            true
        } else if action.hold {
            // Binary hold input - enable when note down
            enable_tile(tile, &beat, t, value > 0.5);
            true
        } else if value > 0.5 {
            // Binary input - toggle tile
            toggle_tile(tile, &beat, t);
            true
        } else {
            false
        }
    } else {
        false
    }
}

// TODO: Controls bound only in the previous context keep showing their last value, since they
// simply drop out of this map. They should be reset when the context (e.g. active scene) changes.
pub fn calculate_midi_output(
    controller_name: &str,
    t: u64,
) -> Result<HashMap<String, f64>, String> {
    project::with_project(|project| {
        let mut output = HashMap::new();

        if controller_name.is_empty() {
            return Ok(output);
        }

        let Some((device_binding_id, beat_metadata)) = project
            .controller_bindings
            .as_ref()
            .and_then(|bindings| bindings.device_name_to_binding.get(controller_name))
            .zip(project.live_beat.as_ref())
        else {
            return Ok(output);
        };

        let beat_t = beat_metadata.beat_t(t)?;

        for (midi, id, action) in midi_bindings_in_context(project, *device_binding_id) {
            let value = match (id, action) {
                (Id::BeatMatchId(_), _) => 1.0 - beat_t.rem_euclid(1.0).round(),
                (Id::FirstBeatId(_), _) => 1.0 - (beat_t.rem_euclid(4.0) / 4.0).round(),
                (Id::SetTempoId(_), _) => (60_000.0 / beat_metadata.length_ms - 80.0) / 127.0,
                (Id::TileStrengthId(id), action) => {
                    let strength = calculate_tile_strength(project, id.tile_id, t);
                    match action {
                        Action::TileStrengthAction(action) if action.invert => 1.0 - strength,
                        _ => strength,
                    }
                }
                (Id::ColorPaletteId(_), _) => 1.0,
            };

            // TODO: If several bindings share a channel, the last one wins arbitrarily.
            output.insert(midi.channel_id.clone(), value.clamp(0.0, 1.0));
        }

        Ok(output)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proto::{
        self, BeatMetadata, ControllerBindings, Scene,
        controller_bindings::{
            BeatMatchAction, BeatMatchId, ColorPaletteAction, DeviceBinding, FirstBeatAction,
            FirstBeatId,
        },
    };
    use std::collections::HashMap;

    const DEVICE_NAME: &str = "TestController";
    const DEVICE_BINDING_ID: u64 = 42;
    const TILE_ID: TileStrengthId = TileStrengthId {
        scene_id: 1,
        tile_id: 100,
    };

    fn binding(channel_id: &str, input_type: InputType, id: Id, action: Action) -> InputBinding {
        InputBinding {
            binding: Some(Binding::MidiChannel(MidiChannel {
                channel_id: channel_id.to_string(),
                r#type: input_type.into(),
            })),
            id: Some(id),
            action: Some(action),
        }
    }

    fn device_with(bindings: Vec<InputBinding>) -> Option<ControllerBindings> {
        Some(ControllerBindings {
            device_name_to_binding: HashMap::from([(DEVICE_NAME.to_string(), DEVICE_BINDING_ID)]),
            device_bindings: HashMap::from([(
                DEVICE_BINDING_ID,
                DeviceBinding {
                    input_bindings: (1..).zip(bindings).collect(),
                    ..Default::default()
                },
            )]),
        })
    }

    fn create_test_project_with_tile() -> proto::Project {
        let mut project = proto::Project::default();
        project.active_scene = 1;

        let mut scene = Scene::default();
        scene.name = "Test Scene".to_string();

        // Add a tile
        let mut tile = proto::scene::Tile::default();
        tile.name = "Test Tile".to_string();

        let mut tile_map_entry = proto::scene::TileMap::default();
        tile_map_entry.id = 100;
        tile_map_entry.tile = Some(tile);
        scene.tile_map.push(tile_map_entry);

        project.scenes.insert(1, scene);

        // Add beat metadata for timing
        project.live_beat = Some(BeatMetadata {
            offset_ms: 0,
            length_ms: 500.0, // 120 BPM
        });

        project
    }

    #[test]
    fn test_tile_strength_invert_normal() {
        let mut project = create_test_project_with_tile();

        let tile_action = TileStrengthAction {
            invert: false,
            hold: false,
        };

        // Test with value 0.75 (should stay 0.75 without invert)
        let modified = perform_tile_strength(
            &mut project,
            TILE_ID,
            tile_action,
            InputType::Continuous,
            0.75,
            0,
        );

        assert!(modified, "Action should modify the project");

        let tile = &project.scenes[&1].tile_map[0].tile.as_ref().unwrap();
        if let Some(proto::scene::tile::Transition::AbsoluteStrength(strength)) = &tile.transition {
            assert!(
                (strength - 0.75).abs() < 0.001,
                "Strength should be 0.75 without invert"
            );
        } else {
            panic!("Expected AbsoluteStrength transition");
        }
    }

    #[test]
    fn test_tile_strength_invert_enabled() {
        let mut project = create_test_project_with_tile();

        let tile_action = TileStrengthAction {
            invert: true,
            hold: false,
        };

        // Test with value 0.75 (should become 0.25 with invert)
        let modified = perform_tile_strength(
            &mut project,
            TILE_ID,
            tile_action,
            InputType::Continuous,
            0.75,
            0,
        );

        assert!(modified, "Action should modify the project");

        let tile = &project.scenes[&1].tile_map[0].tile.as_ref().unwrap();
        if let Some(proto::scene::tile::Transition::AbsoluteStrength(strength)) = &tile.transition {
            assert!(
                (strength - 0.25).abs() < 0.001,
                "Strength should be inverted: 1.0 - 0.75 = 0.25"
            );
        } else {
            panic!("Expected AbsoluteStrength transition");
        }
    }

    #[test]
    fn test_tile_strength_hold_enabled_press() {
        let mut project = create_test_project_with_tile();

        // Set up loop timing details for the tile so enable_tile works
        if let Some(scene) = project.scenes.get_mut(&1) {
            if let Some(tile_entry) = scene.tile_map.first_mut() {
                if let Some(tile) = tile_entry.tile.as_mut() {
                    tile.timing_details = Some(proto::scene::tile::TimingDetails::Loop(
                        proto::scene::tile::LoopDetails::default(),
                    ));
                }
            }
        }

        let tile_action = TileStrengthAction {
            invert: false,
            hold: true,
        };

        // Test button press (value = 1.0) with hold enabled - should enable tile
        let modified = perform_tile_strength(
            &mut project,
            TILE_ID,
            tile_action,
            InputType::Binary,
            1.0,
            0,
        );

        assert!(modified, "Action should modify the project");

        let tile = &project.scenes[&1].tile_map[0].tile.as_ref().unwrap();
        // Should enable the tile, which sets a fade-in or fade-out transition
        assert!(
            tile.transition.is_some(),
            "Hold press should set a transition"
        );
    }

    #[test]
    fn test_tile_strength_hold_enabled_release() {
        let mut project = create_test_project_with_tile();

        // Set up loop timing details for the tile so enable_tile works
        if let Some(scene) = project.scenes.get_mut(&1) {
            if let Some(tile_entry) = scene.tile_map.first_mut() {
                if let Some(tile) = tile_entry.tile.as_mut() {
                    tile.timing_details = Some(proto::scene::tile::TimingDetails::Loop(
                        proto::scene::tile::LoopDetails::default(),
                    ));
                    // Set initial state to fading in so release can toggle to fade out
                    tile.transition = Some(proto::scene::tile::Transition::StartFadeInMs(0));
                }
            }
        }

        let tile_action = TileStrengthAction {
            invert: false,
            hold: true,
        };

        // Test button release (value = 0.0) with hold enabled - should disable tile
        let modified = perform_tile_strength(
            &mut project,
            TILE_ID,
            tile_action,
            InputType::Binary,
            0.0,
            0,
        );

        assert!(modified, "Action should modify the project");

        let tile = &project.scenes[&1].tile_map[0].tile.as_ref().unwrap();
        // Should disable the tile, which sets a fade-out transition
        assert!(
            matches!(
                tile.transition,
                Some(proto::scene::tile::Transition::StartFadeOutMs(_))
            ),
            "Hold release should set a fade-out transition"
        );
    }

    #[test]
    fn test_tile_strength_button_toggle_without_hold() {
        let mut project = create_test_project_with_tile();

        // Set up loop timing details for the tile so toggle works
        if let Some(scene) = project.scenes.get_mut(&1) {
            if let Some(tile_entry) = scene.tile_map.first_mut() {
                if let Some(tile) = tile_entry.tile.as_mut() {
                    tile.timing_details = Some(proto::scene::tile::TimingDetails::Loop(
                        proto::scene::tile::LoopDetails::default(),
                    ));
                }
            }
        }

        let tile_action = TileStrengthAction {
            invert: false,
            hold: false,
        };

        // Test button press (value = 1.0) without hold - should toggle
        let modified = perform_tile_strength(
            &mut project,
            TILE_ID,
            tile_action,
            InputType::Binary,
            1.0,
            0,
        );

        assert!(modified, "Action should modify the project");

        let tile = &project.scenes[&1].tile_map[0].tile.as_ref().unwrap();
        // Should toggle, which sets transition based on tile state
        assert!(
            tile.transition.is_some(),
            "Tile should have a transition after toggle"
        );
    }

    #[test]
    fn test_tile_strength_button_release_without_hold() {
        let mut project = create_test_project_with_tile();

        let tile_action = TileStrengthAction {
            invert: false,
            hold: false,
        };

        // Test button release (value = 0.0) without hold - should not modify
        let modified = perform_tile_strength(
            &mut project,
            TILE_ID,
            tile_action,
            InputType::Binary,
            0.0,
            0,
        );

        assert!(!modified, "Release without hold should not modify");
    }

    #[test]
    fn test_midi_output_invert() {
        let mut project = create_test_project_with_tile();
        let tile = &mut project.scenes.get_mut(&1).unwrap().tile_map[0].tile;
        tile.as_mut().unwrap().transition =
            Some(proto::scene::tile::Transition::AbsoluteStrength(0.75));

        project.controller_bindings = device_with(
            [("normal", false), ("inverted", true)]
                .map(|(channel, invert)| {
                    binding(
                        channel,
                        InputType::Continuous,
                        Id::TileStrengthId(TILE_ID),
                        Action::TileStrengthAction(TileStrengthAction {
                            invert,
                            hold: false,
                        }),
                    )
                })
                .to_vec(),
        );

        let _guard = project::lock_test_state();
        project::load(project).unwrap();

        let output = calculate_midi_output(DEVICE_NAME, 0).unwrap();

        assert!((output["normal"] - 0.75).abs() < 0.001);
        assert!((output["inverted"] - 0.25).abs() < 0.001);
    }

    #[test]
    fn test_first_beat_reports_modified() {
        let mut project = create_test_project_with_tile();
        project.prev_live_beat = project.live_beat;
        project.controller_bindings = device_with(vec![binding(
            "144, 1",
            InputType::Binary,
            Id::FirstBeatId(FirstBeatId {}),
            Action::FirstBeatAction(FirstBeatAction {}),
        )]);

        let _guard = project::lock_test_state();
        project::load(project).unwrap();

        let result = perform_action(DEVICE_BINDING_ID, "144, 1", 1.0, 0).unwrap();

        assert!(result.modified);
    }

    #[test]
    fn test_color_palette_fades_on_press_only() {
        let mut project = create_test_project_with_tile();
        let scene = project.scenes.get_mut(&1).unwrap();
        scene.color_palettes = [1, 2]
            .map(|id| proto::ColorPalette {
                id,
                ..Default::default()
            })
            .to_vec();
        scene.active_color_palette = 1;
        project.controller_bindings = device_with(vec![binding(
            "144, 1",
            InputType::Binary,
            Id::ColorPaletteId(ColorPaletteId {
                scene_id: 1,
                palette_id: 2,
            }),
            Action::ColorPaletteAction(ColorPaletteAction {}),
        )]);

        let _guard = project::lock_test_state();
        project::load(project).unwrap();

        let release = perform_action(DEVICE_BINDING_ID, "128, 1", 0.0, 500).unwrap();
        assert!(!release.modified);

        let press = perform_action(DEVICE_BINDING_ID, "144, 1", 1.0, 1_000).unwrap();
        assert!(press.modified);

        project::with_project(|p| {
            let scene = &p.scenes[&1];
            assert!(scene.last_color_palette.is_some());
            assert_eq!(scene.active_color_palette, 2);
            assert_eq!(scene.color_palette_start_transition, 1_000);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn test_midi_output_beat_offset_in_future() {
        let mut project = create_test_project_with_tile();
        project.live_beat = Some(BeatMetadata {
            offset_ms: 1_400,
            length_ms: 500.0,
        });
        project.controller_bindings = device_with(vec![binding(
            "beat",
            InputType::Binary,
            Id::BeatMatchId(BeatMatchId {}),
            Action::BeatMatchAction(BeatMatchAction {}),
        )]);

        let _guard = project::lock_test_state();
        project::load(project).unwrap();

        // 0.2 beats before the offset is 0.8 of the way through a beat.
        let output = calculate_midi_output(DEVICE_NAME, 1_300).unwrap();

        assert_eq!(output.get("beat"), Some(&0.0));
    }

    #[test]
    fn test_bindings_only_apply_while_their_scene_is_active() {
        let mut project = create_test_project_with_tile();
        project.scenes.insert(2, project.scenes[&1].clone());
        project.controller_bindings = device_with(
            [(1, "176, 1"), (2, "176, 2")]
                .map(|(scene_id, channel)| {
                    binding(
                        channel,
                        InputType::Continuous,
                        Id::TileStrengthId(TileStrengthId {
                            scene_id,
                            ..TILE_ID
                        }),
                        Action::TileStrengthAction(TileStrengthAction::default()),
                    )
                })
                .to_vec(),
        );
        project.active_scene = 2;

        let _guard = project::lock_test_state();
        project::load(project).unwrap();

        let inactive = perform_action(DEVICE_BINDING_ID, "176, 1", 1.0, 0).unwrap();
        assert!(!inactive.modified && inactive.actions.is_empty());

        let active = perform_action(DEVICE_BINDING_ID, "176, 2", 1.0, 0).unwrap();
        assert!(active.modified);

        project::with_project(|p| {
            let transition = |scene_id| {
                let tile = &p.scenes[&scene_id].tile_map[0].tile;
                tile.as_ref().unwrap().transition
            };
            assert_eq!(transition(1), None);
            assert_eq!(
                transition(2),
                Some(proto::scene::tile::Transition::AbsoluteStrength(1.0))
            );
            Ok(())
        })
        .unwrap();

        let output = calculate_midi_output(DEVICE_NAME, 0).unwrap();
        assert_eq!(output, HashMap::from([("176, 2".to_string(), 1.0)]));
    }

    #[test]
    fn test_all_actions_on_a_channel_are_applied() {
        let mut project = create_test_project_with_tile();
        project.prev_live_beat = project.live_beat;
        project.controller_bindings = device_with(vec![
            binding(
                "144, 1",
                InputType::Binary,
                Id::FirstBeatId(FirstBeatId {}),
                Action::FirstBeatAction(FirstBeatAction {}),
            ),
            binding(
                "144, 1",
                InputType::Binary,
                Id::BeatMatchId(BeatMatchId {}),
                Action::BeatMatchAction(BeatMatchAction {}),
            ),
        ]);

        let _guard = project::lock_test_state();
        project::load(project).unwrap();

        let result = perform_action(DEVICE_BINDING_ID, "144, 1", 1.0, 0).unwrap();

        assert!(result.modified);
        assert_eq!(result.actions.len(), 2);
    }
}
