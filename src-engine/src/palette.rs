use std::sync::LazyLock;

use crate::proto::{Color, ColorPalette, Scene, color_palette::ColorDescription};

/// Default color palette used as a fallback when a palette cannot be found.
pub static DEFAULT_COLOR_PALETTE: LazyLock<ColorPalette> = LazyLock::new(|| ColorPalette {
    id: 0,
    name: "Default".to_string(),
    primary: Some(ColorDescription {
        color: Some(Color {
            red: 1.0,
            green: 0.0,
            blue: 1.0,
            white: None,
        }),
    }),
    secondary: Some(ColorDescription {
        color: Some(Color {
            red: 0.0,
            green: 1.0,
            blue: 1.0,
            white: None,
        }),
    }),
    tertiary: Some(ColorDescription {
        color: Some(Color {
            red: 1.0,
            green: 1.0,
            blue: 0.0,
            white: None,
        }),
    }),
});

/// Interpolate between two color palettes.
#[must_use]
pub fn interpolate_palettes(a: &ColorPalette, b: &ColorPalette, t: f64) -> ColorPalette {
    let interpolate_desc = |a: Option<&ColorDescription>,
                            b: Option<&ColorDescription>,
                            t: f64|
     -> Option<ColorDescription> {
        match (a, b) {
            (Some(a_desc), Some(b_desc)) => match (&a_desc.color, &b_desc.color) {
                (Some(a_color), Some(b_color)) => Some(ColorDescription {
                    color: Some(a_color.lerp(b_color, t)),
                }),
                _ => None,
            },
            (Some(a_desc), None) => Some(*a_desc),
            (None, Some(b_desc)) => Some(*b_desc),
            (None, None) => None,
        }
    };

    ColorPalette {
        id: u64::MAX,
        name: b.name.clone(),
        primary: interpolate_desc(a.primary.as_ref(), b.primary.as_ref(), t),
        secondary: interpolate_desc(a.secondary.as_ref(), b.secondary.as_ref(), t),
        tertiary: interpolate_desc(a.tertiary.as_ref(), b.tertiary.as_ref(), t),
    }
}

/// Starts fading the scene from its active palette to `palette_id`.
pub fn activate_palette(scene: &mut Scene, palette_id: u64, t: u64) -> bool {
    if scene.active_color_palette == palette_id
        || !scene.color_palettes.iter().any(|p| p.id == palette_id)
    {
        return false;
    }

    scene.last_color_palette = Some(interpolated_scene_palette(scene, t));
    scene.active_color_palette = palette_id;
    scene.color_palette_start_transition = t;
    true
}

/// Calculate the color palette a scene shows at `system_t`, handling any
/// transition to the active palette.
#[allow(clippy::cast_precision_loss)]
#[must_use]
pub fn interpolated_scene_palette(scene: &Scene, system_t: u64) -> ColorPalette {
    let active_palette = scene
        .color_palettes
        .iter()
        .find(|p| p.id == scene.active_color_palette)
        .unwrap_or(&DEFAULT_COLOR_PALETTE);

    let Some(last_palette) = &scene.last_color_palette else {
        return active_palette.clone();
    };

    let progress = if scene.color_palette_transition_duration_ms == 0 {
        1.0
    } else {
        let since = system_t.saturating_sub(scene.color_palette_start_transition);
        (since as f64 / f64::from(scene.color_palette_transition_duration_ms)).min(1.0)
    };

    interpolate_palettes(last_palette, active_palette, progress)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scene_with_palettes() -> Scene {
        let palette = |id, red, green, blue| ColorPalette {
            id,
            primary: Some(ColorDescription {
                color: Some(Color {
                    red,
                    green,
                    blue,
                    white: None,
                }),
            }),
            ..Default::default()
        };

        Scene {
            color_palettes: vec![
                palette(1, 1.0, 0.0, 0.0),
                palette(2, 0.0, 1.0, 0.0),
                palette(3, 0.0, 0.0, 1.0),
            ],
            active_color_palette: 1,
            color_palette_transition_duration_ms: 1_000,
            ..Default::default()
        }
    }

    fn primary_at(scene: &Scene, t: u64) -> [f64; 3] {
        let color = interpolated_scene_palette(scene, t)
            .primary
            .and_then(|p| p.color)
            .unwrap();
        [color.red, color.green, color.blue]
    }

    #[test]
    fn scene_without_a_fade_shows_the_active_palette() {
        assert_eq!(primary_at(&scene_with_palettes(), 0), [1.0, 0.0, 0.0]);
    }

    #[test]
    fn activate_palette_fades_from_the_previous_palette() {
        let mut scene = scene_with_palettes();

        assert!(activate_palette(&mut scene, 2, 1_000));

        assert_eq!(primary_at(&scene, 1_000), [1.0, 0.0, 0.0]);
        assert_eq!(primary_at(&scene, 1_500), [0.5, 0.5, 0.0]);
        assert_eq!(primary_at(&scene, 2_000), [0.0, 1.0, 0.0]);
    }

    #[test]
    fn interrupting_fades_never_jumps() {
        let mut scene = scene_with_palettes();
        activate_palette(&mut scene, 2, 1_000);

        for (palette_id, t) in [(3, 1_500), (1, 2_000), (2, 2_250)] {
            let before = primary_at(&scene, t);
            assert!(activate_palette(&mut scene, palette_id, t));
            assert_eq!(primary_at(&scene, t), before);
        }

        assert_eq!(primary_at(&scene, 3_250), [0.0, 1.0, 0.0]);
    }

    #[test]
    fn reactivating_the_active_palette_does_not_interrupt_its_fade() {
        let mut scene = scene_with_palettes();
        activate_palette(&mut scene, 2, 1_000);
        let mid_fade = scene.clone();

        assert!(!activate_palette(&mut scene, 2, 1_500));

        assert_eq!(scene, mid_fade);
    }

    #[test]
    fn activating_an_unknown_palette_changes_nothing() {
        let mut scene = scene_with_palettes();

        assert!(!activate_palette(&mut scene, 4, 1_000));

        assert_eq!(scene, scene_with_palettes());
    }
}
