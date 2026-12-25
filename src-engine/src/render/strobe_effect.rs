use crate::{
    proto::{ColorPalette, OutputTarget, Project, effect::StrobeEffect},
    render::{render_target::RenderTarget, util::apply_state},
};

pub fn apply_strobe_effect<T: RenderTarget<T>>(
    project: &Project,
    render_target: &mut T,
    output_target: &OutputTarget,
    frame: u32,
    strobe_effect: &StrobeEffect,
    color_palette: &ColorPalette,
) {
    let cycle_frames = strobe_effect.state_a_fames + strobe_effect.state_b_fames;
    if frame
        .checked_rem(cycle_frames)
        .is_some_and(|cycle_frame| cycle_frame < strobe_effect.state_a_fames)
    {
        apply_state(
            project,
            render_target,
            output_target,
            strobe_effect.state_a.as_ref().unwrap(),
            color_palette,
        );
    } else {
        apply_state(
            project,
            render_target,
            output_target,
            strobe_effect.state_b.as_ref().unwrap(),
            color_palette,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proto::{DisplayRenderTarget, FixtureState};

    #[test]
    fn zero_length_cycle_does_not_panic() {
        let strobe = StrobeEffect {
            state_a: Some(FixtureState::default()),
            state_b: Some(FixtureState::default()),
            state_a_fames: 0,
            state_b_fames: 0,
        };

        apply_strobe_effect(
            &Project::default(),
            &mut DisplayRenderTarget::default(),
            &OutputTarget::default(),
            7,
            &strobe,
            &ColorPalette::default(),
        );
    }
}
