use std::fmt;
use std::sync::{LazyLock, Mutex, PoisonError};

use crate::audio::AudioAnalysis;
use crate::beat::effective_beat_metadata;
use crate::palette::{DEFAULT_COLOR_PALETTE, interpolated_scene_palette};
use crate::proto::QualifiedFixtureId;
use crate::proto::render_mode::{Autopilot, FixtureHighlight, TimecodedShow};
use crate::render::autopilot::render_playlist;
use crate::render::timecoded_show::render_timecoded_show;
use crate::visualizer::uniforms::ShaderUniforms;
use crate::{
    project,
    proto::{
        Color, ColorPalette, DisplayRenderTarget, FixtureState, OutputTarget, Project, RenderMode,
        WledRenderTarget,
        color_palette::ColorDescription,
        fixture_state::LightColor,
        output::Output,
        output_target,
        render_mode::{GroupDebug, Mode, Scene},
        wled_render_target::Segment,
    },
    render::{
        dmx_render_target::DmxRenderTarget, render_target::RenderTarget, scene::render_scene,
        util::get_fixtures,
    },
};

/// Errors that can occur during rendering.
#[derive(Debug, Clone)]
pub enum RenderError {
    /// The specified output was not found in the current patch.
    /// This can happen when an output is deleted but the render loop hasn't stopped yet.
    OutputNotFound { output_id: u64, patch_id: u64 },
    /// The output exists but is not the expected type (e.g., expected DMX but got WLED).
    WrongOutputType,
    /// Fixture definitions are not available.
    MissingFixtureDefinitions,
    /// Failed to acquire a lock on shared state.
    LockError(String),
    /// Scene rendering error.
    SceneError(String),
    /// Autopilot playlist rendering error.
    PlaylistError(String),
    /// Timecoded show rendering error.
    TimecodedShowError(String),
}

impl fmt::Display for RenderError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::OutputNotFound {
                output_id,
                patch_id,
            } => {
                write!(f, "Could not find output {output_id} for patch {patch_id}")
            }
            Self::WrongOutputType => write!(f, "Output is not the expected type"),
            Self::MissingFixtureDefinitions => write!(f, "Fixture definitions not defined"),
            Self::LockError(msg) => write!(f, "Failed to lock: {msg}"),
            Self::SceneError(msg) => write!(f, "Scene error: {msg}"),
            Self::PlaylistError(msg) => write!(f, "Playlist error: {msg}"),
            Self::TimecodedShowError(msg) => write!(f, "Timecoded show error: {msg}"),
        }
    }
}

impl std::error::Error for RenderError {}

impl From<String> for RenderError {
    fn from(s: String) -> Self {
        Self::LockError(s)
    }
}

/// Global static render mode instance
/// Can be accessed from both WASM and Tauri contexts
pub static RENDER_MODE_REF: LazyLock<Mutex<RenderMode>> =
    LazyLock::new(|| Mutex::new(RenderMode::default()));

pub fn render_dmx(output_id: u64, system_t: u64, frame: u32) -> Result<[u8; 512], RenderError> {
    let audio_analysis = crate::audio::get_audio_analysis();

    // Use nested Result to carry RenderError through the String-based with_project
    let nested_result: Result<Result<[u8; 512], RenderError>, String> =
        project::with_project(|project| {
            let fixtures = match project
                .patches
                .get(&project.active_patch)
                .and_then(|p| p.outputs.get(&output_id))
                .and_then(|o| o.output.as_ref())
            {
                Some(Output::SerialDmxOutput(serial)) => &serial.fixtures,
                Some(Output::SacnDmxOutput(sacn)) => &sacn.fixtures,
                Some(Output::ArtnetDmxOutput(artnet)) => &artnet.fixtures,
                Some(_) => return Ok(Err(RenderError::WrongOutputType)),
                None => {
                    return Ok(Err(RenderError::OutputNotFound {
                        output_id,
                        patch_id: project.active_patch,
                    }));
                }
            };

            let Some(fixture_definitions) = project
                .fixture_definitions
                .as_ref()
                .map(|d| &d.dmx_fixture_definitions)
            else {
                return Ok(Err(RenderError::MissingFixtureDefinitions));
            };

            let mut render_target = DmxRenderTarget::new(fixtures, fixture_definitions);

            Ok(render(
                output_id,
                &mut render_target,
                system_t,
                frame,
                project,
                &audio_analysis,
            )
            .map(|()| render_target.get_universe()))
        });

    // Flatten: String error -> RenderError::LockError, then unwrap inner Result
    nested_result.map_err(RenderError::LockError)?
}

pub fn render_wled(
    output_id: u64,
    system_t: u64,
    frame: u32,
) -> Result<WledRenderTarget, RenderError> {
    let audio_analysis = crate::audio::get_audio_analysis();

    // Use nested Result to carry RenderError through the String-based with_project
    let nested_result: Result<Result<WledRenderTarget, RenderError>, String> =
        project::with_project(|project| {
            let wled_output = match project
                .patches
                .get(&project.active_patch)
                .and_then(|p| p.outputs.get(&output_id))
                .and_then(|o| o.output.as_ref())
            {
                Some(Output::WledOutput(output)) => output,
                Some(_) => return Ok(Err(RenderError::WrongOutputType)),
                None => {
                    return Ok(Err(RenderError::OutputNotFound {
                        output_id,
                        patch_id: project.active_patch,
                    }));
                }
            };

            let mut render_target = WledRenderTarget {
                id: output_id,
                color_palette: None,
                // Segments are addressed by ID, and IDs can have gaps.
                segments: (0..wled_output.segments.keys().max().map_or(0, |id| id + 1))
                    .map(|_| Segment {
                        effect: 0,
                        palette: 0,
                        primary_color: Some(crate::proto::wled_render_target::Color {
                            red: 0.0,
                            green: 0.0,
                            blue: 0.0,
                        }),
                        speed: 1.0,
                        brightness: 1.0,
                        send_palette: false,
                    })
                    .collect(),
            };

            Ok(render(
                output_id,
                &mut render_target,
                system_t,
                frame,
                project,
                &audio_analysis,
            )
            .map(|()| render_target))
        });

    // Flatten: String error -> RenderError::LockError, then unwrap inner Result
    nested_result.map_err(RenderError::LockError)?
}

/// Data extracted from the project needed for display rendering.
/// Kept minimal to reduce time spent holding the project lock. The expensive
/// pixel work (GPU shader render or CPU fallback) happens after this is built,
/// outside the lock.
pub struct DisplayRenderData {
    pub width: u32,
    pub height: u32,
    /// Effect-system state (color, dimmer, visualizer tree) for this display.
    pub uniforms: DisplayRenderTarget,
    /// Flattened uniforms shared by every node of the visualizer tree.
    pub shader_uniforms: ShaderUniforms,
}

/// Extract everything needed to render a display, briefly holding the project
/// lock. Callers then render pixels (GPU or CPU) without the lock held.
pub fn render_display_target(
    display_id: u64,
    system_t: u64,
    frame: u32,
) -> Result<DisplayRenderData, RenderError> {
    let audio_analysis = crate::audio::get_audio_analysis();

    let nested_result: Result<Result<DisplayRenderData, RenderError>, String> =
        project::with_project(|project| {
            let Some(display) = project.displays.get(&display_id) else {
                return Ok(Err(RenderError::OutputNotFound {
                    output_id: display_id,
                    patch_id: project.active_patch,
                }));
            };

            let width = display.width;
            let height = display.height;

            // Collect uniforms from the effect system.
            let mut uniforms = DisplayRenderTarget {
                id: display_id,
                color: None,
                dimmer: 1.0,
                visualizer_tree: None,
            };

            let render_result = render(
                display_id,
                &mut uniforms,
                system_t,
                frame,
                project,
                &audio_analysis,
            );

            if let Err(e) = render_result {
                return Ok(Err(e));
            }

            let shader_uniforms =
                build_shader_uniforms(project, &uniforms, &audio_analysis, width, height, system_t);

            Ok(Ok(DisplayRenderData {
                width,
                height,
                uniforms,
                shader_uniforms,
            }))
        });

    nested_result.map_err(RenderError::LockError)?
}

/// First `system_t` (Unix ms) observed while building shader uniforms. Used to
/// make `u_time_ms` session-relative so it stays within float32 precision.
static TIME_ANCHOR_MS: std::sync::OnceLock<u64> = std::sync::OnceLock::new();

/// Build the flattened shader uniforms from the final interpolated display
/// state. Computed once per display and shared by every shader in the tree.
#[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)]
fn build_shader_uniforms(
    project: &Project,
    target: &DisplayRenderTarget,
    audio: &AudioAnalysis,
    width: u32,
    height: u32,
    system_t: u64,
) -> ShaderUniforms {
    // Compute beat position.
    let beat_raw = effective_beat_metadata(project, system_t)
        .and_then(|bm| bm.beat_t(system_t).ok())
        .unwrap_or(0.0);
    let beat_fract = beat_raw.fract() as f32; // 0.0-1.0 position within beat
    #[allow(clippy::cast_sign_loss)]
    let beat_count = beat_raw.trunc() as u32; // Integer beat number

    let palette = project.scenes.get(&project.active_scene).map_or_else(
        || DEFAULT_COLOR_PALETTE.clone(),
        |scene| interpolated_scene_palette(scene, system_t),
    );

    let mut uniforms = ShaderUniforms::default();
    uniforms.color = color_to_rgb(target.color.as_ref());
    uniforms.set_resolution(width as f32, height as f32);
    // Anchor time to the first frame rather than the Unix epoch.
    // A session-relative value stays small enough to keep sub-ms precision.
    uniforms.time_ms = system_t.saturating_sub(*TIME_ANCHOR_MS.get_or_init(|| system_t)) as u32;
    uniforms.beat_t = beat_fract;
    uniforms.beat_count = beat_count;
    uniforms.palette_primary = palette_rgb(palette.primary.as_ref());
    uniforms.palette_secondary = palette_rgb(palette.secondary.as_ref());
    uniforms.palette_tertiary = palette_rgb(palette.tertiary.as_ref());
    uniforms.set_audio_bands(audio.bands);
    uniforms
}

/// Convert a Color to an RGB array, spreading the white channel across RGB.
#[allow(clippy::cast_possible_truncation)]
fn color_to_rgb(color: Option<&Color>) -> [f32; 3] {
    color.map_or([0.0, 0.0, 0.0], |c| {
        let w = c.white.unwrap_or(0.0) as f32;
        [c.red as f32 + w, c.green as f32 + w, c.blue as f32 + w]
    })
}

#[allow(clippy::cast_possible_truncation)]
fn palette_rgb(desc: Option<&ColorDescription>) -> [f32; 3] {
    color_to_rgb(desc.and_then(|d| d.color.as_ref()))
}

fn render<T: RenderTarget<T>>(
    output_id: u64,
    render_target: &mut T,
    system_t: u64,
    frame: u32,
    project: &Project,
    audio_analysis: &AudioAnalysis,
) -> Result<(), RenderError> {
    let render_mode = RENDER_MODE_REF
        .lock()
        .unwrap_or_else(PoisonError::into_inner);

    match &render_mode.mode {
        None
        | Some(
            Mode::Blackout(_)
            | Mode::FixtureHighlight(FixtureHighlight { fixture_id: None })
            | Mode::TimecodedShow(TimecodedShow {
                show_id: _,
                state: None,
            }),
        ) => Ok(()),
        Some(Mode::FixtureDebug(fixture_debug)) => {
            if output_id == fixture_debug.output_id {
                render_target.apply_fixture_debug(fixture_debug);
            }
            Ok(())
        }
        Some(Mode::FixtureHighlight(FixtureHighlight {
            fixture_id: Some(fixture_id),
        })) => {
            render_fixture_highlight(render_target, fixture_id);
            Ok(())
        }
        Some(Mode::GroupDebug(GroupDebug { group_id })) => {
            render_group_debug(render_target, project, *group_id);
            Ok(())
        }
        Some(Mode::Scene(Scene { scene_id })) => render_scene(
            *scene_id,
            render_target,
            system_t,
            frame,
            project,
            audio_analysis,
        )
        .map_err(RenderError::SceneError),
        Some(Mode::Autopilot(Autopilot { playlist_id })) => {
            render_playlist(*playlist_id, render_target, system_t, frame, project)
                .map_err(RenderError::PlaylistError)
        }
        Some(Mode::TimecodedShow(TimecodedShow {
            show_id,
            state: Some(s),
        })) => render_timecoded_show(*show_id, render_target, s, system_t, frame, project)
            .map_err(RenderError::TimecodedShowError),
    }
}

fn render_group_debug<T: RenderTarget<T>>(render_target: &mut T, project: &Project, group_id: u64) {
    let group_target = OutputTarget {
        output: Some(output_target::Output::Group(group_id)),
    };
    let fixtures = get_fixtures(project, &group_target);
    for (fixture_id, info) in &fixtures {
        // Use phase for hue (already normalized to [0, 1) range)
        let h = info.phase;

        // Scale to [0, 6) to represent the 6 segments of the color wheel
        let h_scaled = h * 6.0;
        #[allow(clippy::cast_possible_truncation)]
        let segment = h_scaled.floor() as i32;
        let f = h_scaled - f64::from(segment);

        let color = match segment {
            0 => (1.0, f, 0.0),       // Red to Yellow
            1 => (1.0 - f, 1.0, 0.0), // Yellow to Green
            2 => (0.0, 1.0, f),       // Green to Cyan
            3 => (0.0, 1.0 - f, 1.0), // Cyan to Blue
            4 => (f, 0.0, 1.0),       // Blue to Magenta
            _ => (1.0, 0.0, 1.0 - f), // Magenta to Red (segment 5 or wraparound)
        };

        let state = FixtureState {
            light_color: Some(LightColor::Color(Color {
                red: color.0,
                green: color.1,
                blue: color.2,
                white: None,
            })),
            ..Default::default()
        };

        render_target.apply_state(fixture_id, &state, &ColorPalette::default());
    }
}

fn render_fixture_highlight<T: RenderTarget<T>>(
    render_target: &mut T,
    fixture_id: &QualifiedFixtureId,
) {
    let state = FixtureState {
        light_color: Some(LightColor::Color(Color {
            red: 0.0,
            green: 0.0,
            blue: 0.0,
            white: Some(1.0),
        })),
        ..Default::default()
    };

    render_target.apply_state(fixture_id, &state, &ColorPalette::default());
}
