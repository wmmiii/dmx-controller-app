use std::collections::HashMap;
use std::sync::OnceLock;
use std::vec;

use crate::proto::dmx_fixture_definition::Mode;
use crate::proto::dmx_fixture_definition::channel::Mapping;
use crate::proto::dmx_fixture_definition::pattern;
use crate::proto::{Color, ColorPalette, DmxFixtureDefinition, PhysicalDmxFixture};
use crate::render::render_target::RenderTarget;

macro_rules! apply_channel_updates {
    ($updates:expr, $fixture_offset:expr, $mode:expr, $state:expr, [
        $(($field:ident, $channel_type:expr, $update_fn:ident)),* $(,)?
    ]) => {
        $(
            if let Some(value) = $state.$field {
                $updates.extend(DmxRenderTarget::$update_fn(
                    $fixture_offset,
                    $mode,
                    $channel_type,
                    value,
                ));
            }
        )*
    };
}

/// Converts a fixture's 1-based channel to an index or None if it is out-of-bounds.
fn universe_index(channel: u32, fixture_offset: u32) -> Option<usize> {
    let index = channel.checked_add(fixture_offset)?.checked_sub(1)? as usize;
    (index < 512).then_some(index)
}

#[derive(Clone, Debug)]
pub struct DmxRenderTarget<'a> {
    universe: [f64; 512],
    fixtures: &'a HashMap<u64, PhysicalDmxFixture>,
    fixture_definitions: &'a HashMap<u64, DmxFixtureDefinition>,
    non_interpolated_indices: OnceLock<Vec<u16>>,
}

impl<'a> DmxRenderTarget<'a> {
    #[must_use]
    pub fn new(
        fixtures: &'a HashMap<u64, PhysicalDmxFixture>,
        fixture_definitions: &'a HashMap<u64, DmxFixtureDefinition>,
    ) -> Self {
        let mut universe = [0.0; 512];

        for fixture in fixtures.values() {
            let Some(mode) = fixture_definitions
                .get(&fixture.fixture_definition_id)
                .and_then(|d| d.modes.get(&fixture.fixture_mode))
            else {
                continue;
            };

            for (channel_index, channel) in &mode.channels {
                if let Some(index) = universe_index(*channel_index, fixture.channel_offset) {
                    universe[index] = f64::from(channel.default_value) / 255.0;
                }
            }
        }

        DmxRenderTarget {
            universe,
            fixtures,
            fixture_definitions,
            non_interpolated_indices: OnceLock::new(),
        }
    }

    pub fn get_universe(&self) -> [u8; 512] {
        let mut universe = self.universe;
        for (fixture_id, fixture) in self.fixtures {
            let Some(mode) = self.get_fixture_mode(*fixture_id) else {
                continue;
            };

            for (index, channel) in &mode.channels {
                let t = &channel.r#type;
                if let Some(coarse_type) = t.strip_suffix("-fine") {
                    let Some(fine_index) = universe_index(*index, fixture.channel_offset) else {
                        continue;
                    };
                    let Some(coarse_index) = mode
                        .channels
                        .iter()
                        .find(|(_, c)| c.r#type == coarse_type)
                        .and_then(|(i, _)| universe_index(*i, fixture.channel_offset))
                    else {
                        continue;
                    };
                    let coarse_value = universe[coarse_index];
                    let fine_value = (coarse_value * 255.0).fract();
                    universe[fine_index] = fine_value;
                }
            }
        }

        #[allow(clippy::cast_possible_truncation)]
        #[allow(clippy::cast_sign_loss)]
        universe.map(|v| (v * 255.0).clamp(0.0, 255.0) as u8)
    }

    fn get_fixture_mode(&self, fixture_id: u64) -> Option<&Mode> {
        self.fixtures.get(&fixture_id).and_then(|f| {
            self.fixture_definitions
                .get(&f.fixture_definition_id)
                .and_then(|d| d.modes.get(&f.fixture_mode))
        })
    }

    fn get_non_interpolated_indices(&self) -> Vec<u16> {
        self.non_interpolated_indices
            .get_or_init(|| {
                let mut indices: Vec<u16> = Vec::new();
                for (fixture_id, fixture) in self.fixtures {
                    let Some(mode) = self.get_fixture_mode(*fixture_id) else {
                        continue;
                    };

                    for (index, channel) in &mode.channels {
                        if matches!(
                            channel.mapping,
                            Some(Mapping::ColorWheelMapping(_) | Mapping::PatternMapping(_))
                        ) {
                            indices.extend(
                                universe_index(*index, fixture.channel_offset)
                                    .and_then(|i| u16::try_from(i).ok()),
                            );
                        }
                    }
                }
                indices
            })
            .clone()
    }

    fn compute_color_channel_updates(
        fixture_offset: u32,
        mode: &Mode,
        color: Color,
    ) -> Vec<(usize, f64)> {
        let red: f64;
        let green: f64;
        let blue: f64;
        let white: f64;

        let w_value = color.white.unwrap_or(0.0);
        if mode.channels.iter().any(|(_, c)| c.r#type == "white") {
            red = color.red;
            green = color.green;
            blue = color.blue;
            white = w_value;
        } else {
            red = color.red + w_value;
            green = color.green + w_value;
            blue = color.blue + w_value;
            white = 0.0;
        }

        mode.channels
            .iter()
            .filter_map(|(index, channel)| {
                let channel_index = (index + fixture_offset) as usize;

                let value = match channel.r#type.as_str() {
                    "red" => red,
                    "green" => green,
                    "blue" => blue,
                    "white" => white,
                    "color_wheel" => {
                        let Some(Mapping::ColorWheelMapping(color_wheel_mapping)) =
                            &channel.mapping
                        else {
                            return None;
                        };
                        let mut min_dist = f64::MAX;
                        let mut update = None;
                        for c in &color_wheel_mapping.colors {
                            let color = c.color?;
                            let dist = (color.red - red).powf(2.0)
                                + (color.green - green).powf(2.0)
                                + (color.blue - blue).powf(2.0);
                            if dist < min_dist {
                                min_dist = dist;
                                update = Some((channel_index, f64::from(c.value) / 255.0));
                            }
                        }
                        return update;
                    }
                    _ => return None,
                };

                let value = value.clamp(0.0, 1.0);

                let mapped_value = match &channel.mapping {
                    Some(Mapping::AmountMapping(mapping)) => {
                        let min = f64::from(mapping.min_value) / 255.0;
                        let max = f64::from(mapping.max_value) / 255.0;
                        min + value * (max - min)
                    }
                    _ => value,
                };

                Some((channel_index, mapped_value))
            })
            .collect()
    }

    fn compute_amount_channel_updates(
        fixture_offset: u32,
        mode: &Mode,
        channel_type: &str,
        value: f64,
    ) -> Vec<(usize, f64)> {
        mode.channels
            .iter()
            .filter(|(_, channel)| channel.r#type == channel_type)
            .filter_map(|(index, channel)| {
                let Some(crate::proto::dmx_fixture_definition::channel::Mapping::AmountMapping(
                    mapping,
                )) = &channel.mapping
                else {
                    return None;
                };

                let channel_index = (index + fixture_offset) as usize;

                let min = f64::from(mapping.min_value) / 255.0;
                let max = f64::from(mapping.max_value) / 255.0;
                let mapped_value: f64 = min + value * (max - min);

                Some((channel_index, mapped_value))
            })
            .collect()
    }

    fn compute_angle_channel_updates(
        fixture_offset: u32,
        mode: &Mode,
        channel_type: &str,
        degrees: f64,
    ) -> Vec<(usize, f64)> {
        mode.channels
            .iter()
            .filter(|(_, channel)| channel.r#type == channel_type)
            .filter_map(|(index, channel)| {
                let Some(crate::proto::dmx_fixture_definition::channel::Mapping::AngleMapping(
                    mapping,
                )) = &channel.mapping
                else {
                    return None;
                };

                let channel_index = (index + fixture_offset) as usize;

                let min = f64::from(mapping.min_degrees);
                let max = f64::from(mapping.max_degrees);

                let mapped_value: f64 = (degrees - min) / (max - min);

                Some((channel_index, mapped_value))
            })
            .collect()
    }

    fn compute_pattern_channel_updates(
        fixture_offset: u32,
        mode: &Mode,
        pattern_channels: &pattern::Channels,
    ) -> Vec<(usize, f64)> {
        mode.channels
            .iter()
            .filter(|(_, channel)| matches!(channel.mapping, Some(Mapping::PatternMapping(_))))
            .filter_map(|(index, _)| {
                let value = pattern_channels.channel_values.get(index)?;
                Some(((index + fixture_offset) as usize, f64::from(*value) / 255.0))
            })
            .collect()
    }

    fn apply_updates(&mut self, updates: Vec<(usize, f64)>) {
        for (channel_index, val) in updates {
            if let Some(channel) = channel_index
                .checked_sub(1)
                .and_then(|i| self.universe.get_mut(i))
            {
                *channel = val;
            }
        }
    }
}

impl<'a> RenderTarget<DmxRenderTarget<'a>> for DmxRenderTarget<'a> {
    fn apply_state(
        &mut self,
        qualified_fixture_id: &crate::proto::QualifiedFixtureId,
        state: &crate::proto::FixtureState,
        color_palette: &ColorPalette,
    ) {
        let Some(fixture) = self.fixtures.get(&qualified_fixture_id.fixture) else {
            return;
        };

        let Some(definition) = self.fixture_definitions.get(&fixture.fixture_definition_id) else {
            return;
        };

        let Some(mode) = definition.modes.get(&fixture.fixture_mode) else {
            return;
        };

        let mut all_updates = Vec::new();

        if let Some(color) = state.get_color(color_palette) {
            all_updates.extend(Self::compute_color_channel_updates(
                fixture.channel_offset,
                mode,
                color,
            ));
        }

        for pattern_id in &state.pattern_ids {
            if let Some(pattern_channels) = definition
                .patterns
                .get(pattern_id)
                .and_then(|pattern| pattern.mode_channels.get(&fixture.fixture_mode))
            {
                all_updates.extend(Self::compute_pattern_channel_updates(
                    fixture.channel_offset,
                    mode,
                    pattern_channels,
                ));
            }
        }

        apply_channel_updates!(
            all_updates,
            fixture.channel_offset,
            mode,
            state,
            [
                (pan, "pan", compute_angle_channel_updates),
                (tilt, "tilt", compute_angle_channel_updates),
                (dimmer, "dimmer", compute_amount_channel_updates),
                (strobe, "strobe", compute_amount_channel_updates),
                (width, "width", compute_amount_channel_updates),
                (height, "height", compute_amount_channel_updates),
                (zoom, "zoom", compute_amount_channel_updates),
                (speed, "speed", compute_amount_channel_updates),
            ]
        );

        let channels: Vec<(usize, f64)> = state
            .channels
            .iter()
            .map(|c| {
                (
                    (c.index + fixture.channel_offset) as usize,
                    f64::from(c.value) / 255.0,
                )
            })
            .collect();
        all_updates.extend(channels);

        // Calculate color channels while holding immutable borrow.
        let color_channels_for_dimmer: Vec<(usize, f64)> = {
            let has_dimmer = mode.channels.iter().any(|(_, c)| c.r#type == "dimmer");
            if has_dimmer {
                vec![]
            } else {
                mode.channels
                    .iter()
                    .filter(|(_, c)| {
                        matches!(c.r#type.as_str(), "red" | "green" | "blue" | "white")
                    })
                    .filter_map(|(idx, channel)| {
                        let index = universe_index(*idx, fixture.channel_offset)?;
                        let off_value = match &channel.mapping {
                            Some(Mapping::AmountMapping(mapping)) => {
                                f64::from(mapping.min_value) / 255.0
                            }
                            _ => 0.0,
                        };
                        Some((index, off_value))
                    })
                    .collect()
            }
        };

        self.apply_updates(all_updates);

        // Apply virtual dimmer,
        if let Some(dimmer) = state.dimmer {
            for (channel_index, off_value) in color_channels_for_dimmer {
                let value = &mut self.universe[channel_index];
                *value = off_value + (*value - off_value) * dimmer;
            }
        }
    }

    fn interpolate(&mut self, a: &DmxRenderTarget<'a>, b: &DmxRenderTarget<'a>, t: f64) {
        let non_interpolated_indices = self.get_non_interpolated_indices();

        for i in 0..512 {
            if non_interpolated_indices.contains(&i) {
                if t < 0.5 {
                    self.universe[i as usize] = a.universe[i as usize];
                } else {
                    self.universe[i as usize] = b.universe[i as usize];
                }
            } else {
                let a_val = a.universe[i as usize];
                let b_val = b.universe[i as usize];
                let diff = b_val - a_val;

                self.universe[i as usize] = a_val + t * diff;
            }
        }
    }

    fn apply_fixture_debug(&mut self, fixture_debug: &crate::proto::render_mode::FixtureDebug) {
        for (channel, &value) in self
            .universe
            .iter_mut()
            .skip(fixture_debug.channel_offset as usize)
            .zip(&fixture_debug.channel_values)
        {
            *channel = f64::from(value) / 255.0;
        }
    }
}

#[cfg(test)]
#[allow(clippy::field_reassign_with_default, clippy::needless_range_loop)]
mod tests {
    use super::*;
    use crate::proto::dmx_fixture_definition::Channel;
    use crate::proto::{FixtureState, PhysicalDmxFixture, QualifiedFixtureId, SerialDmxOutput};
    use std::collections::HashMap;

    #[test]
    fn channels_past_the_end_of_the_universe_are_ignored() {
        let channel = |r#type: &str, default_value| Channel {
            r#type: r#type.to_string(),
            default_value,
            ..Default::default()
        };
        let mode = Mode {
            channels: HashMap::from([
                (1, channel("red", 10)),
                (2, channel("green", 20)),
                (3, channel("green-fine", 30)),
            ]),
            ..Default::default()
        };
        let definitions = HashMap::from([(
            1,
            DmxFixtureDefinition {
                modes: HashMap::from([("mode".to_string(), mode)]),
                ..Default::default()
            },
        )]);
        let fixtures = HashMap::from([(
            100,
            PhysicalDmxFixture {
                fixture_definition_id: 1,
                fixture_mode: "mode".to_string(),
                channel_offset: 511,
                ..Default::default()
            },
        )]);

        let mut target = DmxRenderTarget::new(&fixtures, &definitions);
        assert_eq!(target.get_universe()[511], 10);

        target.apply_state(
            &QualifiedFixtureId {
                patch: 0,
                output: 0,
                fixture: 100,
            },
            &FixtureState {
                dimmer: Some(0.5),
                ..Default::default()
            },
            &ColorPalette::default(),
        );
        assert_eq!(target.get_universe()[511], 5);

        target.apply_fixture_debug(&crate::proto::render_mode::FixtureDebug {
            output_id: 0,
            channel_offset: 511,
            channel_values: vec![40, 50, 60],
        });
        assert_eq!(target.get_universe()[511], 40);
    }

    #[test]
    fn color_channels_respect_inverted_amount_mapping() {
        let channel = |r#type: &str| Channel {
            r#type: r#type.to_string(),
            default_value: 255,
            mapping: Some(Mapping::AmountMapping(
                crate::proto::dmx_fixture_definition::channel::AmountMapping {
                    min_value: 255,
                    max_value: 0,
                },
            )),
            ..Default::default()
        };
        let mode = Mode {
            channels: HashMap::from([
                (1, channel("red")),
                (2, channel("green")),
                (3, channel("blue")),
            ]),
            ..Default::default()
        };
        let definitions = HashMap::from([(
            1,
            DmxFixtureDefinition {
                modes: HashMap::from([("mode".to_string(), mode)]),
                ..Default::default()
            },
        )]);
        let fixtures = HashMap::from([(
            100,
            PhysicalDmxFixture {
                fixture_definition_id: 1,
                fixture_mode: "mode".to_string(),
                ..Default::default()
            },
        )]);
        let render = |dimmer| {
            let mut target = DmxRenderTarget::new(&fixtures, &definitions);
            target.apply_state(
                &QualifiedFixtureId {
                    patch: 0,
                    output: 0,
                    fixture: 100,
                },
                &FixtureState {
                    light_color: Some(crate::proto::fixture_state::LightColor::Color(Color {
                        red: 1.0,
                        green: 0.0,
                        blue: 0.5,
                        white: None,
                    })),
                    dimmer,
                    ..Default::default()
                },
                &ColorPalette::default(),
            );
            target.get_universe()[..3].to_vec()
        };

        assert_eq!(render(None), [0, 255, 127]);
        assert_eq!(render(Some(0.5)), [127, 255, 191]);
        assert_eq!(render(Some(0.0)), [255, 255, 255]);
    }

    #[test]
    fn colors_past_full_are_clamped_before_the_virtual_dimmer() {
        let render = |mapping: Option<Mapping>| {
            let mode = Mode {
                channels: HashMap::from([(
                    1,
                    Channel {
                        r#type: "red".to_string(),
                        mapping,
                        ..Default::default()
                    },
                )]),
                ..Default::default()
            };
            let definitions = HashMap::from([(
                1,
                DmxFixtureDefinition {
                    modes: HashMap::from([("mode".to_string(), mode)]),
                    ..Default::default()
                },
            )]);
            let fixtures = HashMap::from([(
                100,
                PhysicalDmxFixture {
                    fixture_definition_id: 1,
                    fixture_mode: "mode".to_string(),
                    ..Default::default()
                },
            )]);
            let mut target = DmxRenderTarget::new(&fixtures, &definitions);
            target.apply_state(
                &QualifiedFixtureId {
                    patch: 0,
                    output: 0,
                    fixture: 100,
                },
                &FixtureState {
                    light_color: Some(crate::proto::fixture_state::LightColor::Color(Color {
                        red: 1.0,
                        green: 0.0,
                        blue: 0.0,
                        white: Some(1.0),
                    })),
                    dimmer: Some(0.5),
                    ..Default::default()
                },
                &ColorPalette::default(),
            );
            target.get_universe()[0]
        };
        let full_range = Mapping::AmountMapping(
            crate::proto::dmx_fixture_definition::channel::AmountMapping {
                min_value: 0,
                max_value: 255,
            },
        );

        assert_eq!(render(None), 127);
        assert_eq!(render(Some(full_range)), 127);
    }

    #[test]
    fn patterns_only_write_to_pattern_channels() {
        use crate::proto::dmx_fixture_definition::Pattern;
        use crate::proto::dmx_fixture_definition::channel::{AmountMapping, PatternMapping};

        const PATTERN_ID: u64 = 7;
        const OTHER_MODE_PATTERN_ID: u64 = 8;
        const UNKNOWN_PATTERN_ID: u64 = 9;

        let channel = |r#type: &str, mapping| Channel {
            r#type: r#type.to_string(),
            default_value: 10,
            mapping: Some(mapping),
        };
        let mode = Mode {
            channels: HashMap::from([
                (
                    1,
                    channel("pattern", Mapping::PatternMapping(PatternMapping {})),
                ),
                (
                    2,
                    channel(
                        "dimmer",
                        Mapping::AmountMapping(AmountMapping {
                            min_value: 0,
                            max_value: 255,
                        }),
                    ),
                ),
            ]),
            ..Default::default()
        };
        let pattern = |mode_id: &str| Pattern {
            mode_channels: HashMap::from([(
                mode_id.to_string(),
                pattern::Channels {
                    channel_values: HashMap::from([(1, 100), (2, 200)]),
                },
            )]),
            ..Default::default()
        };
        let definitions = HashMap::from([(
            1,
            DmxFixtureDefinition {
                modes: HashMap::from([("mode".to_string(), mode)]),
                patterns: HashMap::from([
                    (PATTERN_ID, pattern("mode")),
                    (OTHER_MODE_PATTERN_ID, pattern("other-mode")),
                ]),
                ..Default::default()
            },
        )]);
        let fixtures = HashMap::from([(
            100,
            PhysicalDmxFixture {
                fixture_definition_id: 1,
                fixture_mode: "mode".to_string(),
                channel_offset: 5,
                ..Default::default()
            },
        )]);
        let render = |pattern_ids| {
            let mut target = DmxRenderTarget::new(&fixtures, &definitions);
            target.apply_state(
                &QualifiedFixtureId {
                    patch: 0,
                    output: 0,
                    fixture: 100,
                },
                &FixtureState {
                    pattern_ids,
                    ..Default::default()
                },
                &ColorPalette::default(),
            );
            target.get_universe()[5..7].to_vec()
        };

        assert_eq!(render(vec![PATTERN_ID]), [100, 10]);
        assert_eq!(render(vec![OTHER_MODE_PATTERN_ID]), [10, 10]);
        assert_eq!(render(vec![UNKNOWN_PATTERN_ID]), [10, 10]);
    }

    #[test]
    fn test_dimmer_channel_updates() {
        // Create a simple fixture definition with a dimmer channel
        let mut fixture_def = DmxFixtureDefinition::default();
        fixture_def.global_id = "test-fixture".to_string();
        fixture_def.name = "Test Fixture".to_string();

        let mut mode = Mode::default();
        mode.name = "test-mode".to_string();
        mode.num_channels = 1;

        // Add a dimmer channel at index 0
        let mut dimmer_channel = Channel::default();
        dimmer_channel.r#type = "dimmer".to_string();
        dimmer_channel.mapping = Some(Mapping::AmountMapping(
            crate::proto::dmx_fixture_definition::channel::AmountMapping {
                min_value: 0,
                max_value: 255,
            },
        ));
        mode.channels.insert(1, dimmer_channel);

        fixture_def.modes.insert("test-mode".to_string(), mode);

        // Create fixture definitions map
        let mut fixture_definitions = HashMap::new();
        fixture_definitions.insert(1u64, fixture_def);

        // Create a physical fixture at channel 0
        let mut physical_fixture = PhysicalDmxFixture::default();
        physical_fixture.name = "Test Fixture 1".to_string();
        physical_fixture.fixture_definition_id = 1;
        physical_fixture.fixture_mode = "test-mode".to_string();
        physical_fixture.channel_offset = 0;

        // Create output with the fixture
        let mut output = SerialDmxOutput::default();
        output.fixtures.insert(100u64, physical_fixture);

        // Create render target
        let mut render_target = DmxRenderTarget::new(&output.fixtures, &fixture_definitions);

        // Create a fixture state with dimmer at 50%
        let mut state = FixtureState::default();
        state.dimmer = Some(0.5);

        let qualified_id = QualifiedFixtureId {
            patch: 0,
            output: 123,
            fixture: 100,
        };

        // Create a color palette
        let color_palette = ColorPalette::default();

        // Apply the state
        render_target.apply_state(&qualified_id, &state, &color_palette);

        // Get the universe
        let universe = render_target.get_universe();

        // Channel 0 should be at 50% (127/128)
        assert!(
            universe[0] >= 127 && universe[0] <= 128,
            "Expected dimmer at ~127-128, got {}",
            universe[0]
        );

        // All other channels should be 0
        for i in 1..512 {
            assert_eq!(universe[i], 0, "Channel {i} should be 0");
        }
    }

    #[test]
    fn test_pan_tilt_channel_updates() {
        // Create a fixture definition with pan and tilt channels
        let mut fixture_def = DmxFixtureDefinition::default();
        fixture_def.global_id = "test-moving-head".to_string();
        fixture_def.name = "Test Moving Head".to_string();

        let mut mode = Mode::default();
        mode.name = "test-mode".to_string();
        mode.num_channels = 2;

        // Add pan channel at index 0 (0-540 degrees)
        let mut pan_channel = Channel::default();
        pan_channel.r#type = "pan".to_string();
        pan_channel.mapping = Some(Mapping::AngleMapping(
            crate::proto::dmx_fixture_definition::channel::AngleMapping {
                min_degrees: 0,
                max_degrees: 540,
            },
        ));
        mode.channels.insert(1, pan_channel);

        // Add tilt channel at index 1 (0-270 degrees)
        let mut tilt_channel = Channel::default();
        tilt_channel.r#type = "tilt".to_string();
        tilt_channel.mapping = Some(Mapping::AngleMapping(
            crate::proto::dmx_fixture_definition::channel::AngleMapping {
                min_degrees: 0,
                max_degrees: 270,
            },
        ));
        mode.channels.insert(2, tilt_channel);

        fixture_def.modes.insert("test-mode".to_string(), mode);

        // Create fixture definitions map
        let mut fixture_definitions = HashMap::new();
        fixture_definitions.insert(1u64, fixture_def);

        // Create a physical fixture at channel 10
        let mut physical_fixture = PhysicalDmxFixture::default();
        physical_fixture.name = "Test Moving Head 1".to_string();
        physical_fixture.fixture_definition_id = 1;
        physical_fixture.fixture_mode = "test-mode".to_string();
        physical_fixture.channel_offset = 10;

        // Create output with the fixture
        let mut output = SerialDmxOutput::default();
        output.fixtures.insert(100u64, physical_fixture);

        // Create render target
        let mut render_target = DmxRenderTarget::new(&output.fixtures, &fixture_definitions);

        // Create a fixture state with pan at 270 degrees and tilt at 135 degrees
        let mut state = FixtureState::default();
        state.pan = Some(270.0); // Half of 540 = 50%
        state.tilt = Some(135.0); // Half of 270 = 50%

        let qualified_id = QualifiedFixtureId {
            patch: 0,
            output: 123,
            fixture: 100,
        };

        // Create a color palette
        let color_palette = ColorPalette::default();

        // Apply the state
        render_target.apply_state(&qualified_id, &state, &color_palette);

        // Get the universe
        let universe = render_target.get_universe();

        // Pan channel (10) should be at 50% (127/128)
        assert!(
            universe[10] >= 127 && universe[10] <= 128,
            "Expected pan at ~127-128, got {}",
            universe[10]
        );

        // Tilt channel (11) should be at 50% (127/128)
        assert!(
            universe[11] >= 127 && universe[11] <= 128,
            "Expected tilt at ~127-128, got {}",
            universe[11]
        );

        // All other channels should be 0
        for i in 0..10 {
            assert_eq!(universe[i], 0, "Channel {i} should be 0");
        }
        for i in 12..512 {
            assert_eq!(universe[i], 0, "Channel {i} should be 0");
        }
    }
}
