import { create, isMessage } from '@bufbuild/protobuf';
import { ColorPalette } from '@dmx-controller/proto/color_pb';
import {
  Effect_PresetEffect,
  Effect_PresetEffectSchema,
  type Effect_RampEffect,
  Effect_RampEffectSchema,
  type Effect_RandomEffect,
  Effect_RandomEffectSchema,
  Effect_SequenceEffect,
  Effect_SequenceEffectSchema,
  type Effect_StaticEffect,
  Effect_StaticEffectSchema,
  type Effect_StrobeEffect,
  Effect_StrobeEffectSchema,
  type FixtureState,
  FixtureStateSchema,
} from '@dmx-controller/proto/effect_pb';
import { Project } from '@dmx-controller/proto/project_pb';
import { complexColorToHex } from './colorUtil';

type EffectType =
  | Effect_StaticEffect
  | Effect_RampEffect
  | Effect_StrobeEffect
  | Effect_RandomEffect
  | Effect_SequenceEffect
  | Effect_PresetEffect
  | undefined;

export function getStates(effect: EffectType) {
  if (!effect) {
    return {
      a: create(FixtureStateSchema, {}),
      b: create(FixtureStateSchema, {}),
    };
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const e: any = effect;
  const a: FixtureState =
    e.state ??
    e.stateStart ??
    e.stateA ??
    getStates(e.effectA?.value)?.a ??
    create(FixtureStateSchema, {});
  const b: FixtureState =
    e.state ??
    e.stateEnd ??
    e.stateB ??
    getStates(e.effectB?.value)?.a ??
    create(FixtureStateSchema, {});
  return {
    a: a,
    b: b,
  };
}

const FIELDS = [
  'dimmer',
  'pan',
  'tilt',
  'width',
  'height',
  'zoom',
  'speed',
  'strobe',
] as const;

type Summary = {
  colors: Set<string>;
  colorTypes: Set<Exclude<FixtureState['lightColor']['case'], undefined>>;
  values: Set<Exclude<keyof FixtureState, 'channels'>>;
  presets: Set<Exclude<Effect_PresetEffect['effect']['case'], undefined>>;
};

export function getEffectsSummary(
  effects: Array<EffectType>,
  project: Project,
  palette: ColorPalette,
): Summary {
  const summary: Summary = {
    colors: new Set(),
    colorTypes: new Set(),
    values: new Set(),
    presets: new Set(),
  };

  collectEffectsSummary(summary, effects, project, palette, new Set());
  return summary;
}

function collectEffectsSummary(
  summary: Summary,
  effects: Array<EffectType>,
  project: Project,
  palette: ColorPalette,
  visitedSequences: Set<bigint>,
): Summary {
  for (const effect of effects) {
    if (isMessage(effect, Effect_StaticEffectSchema)) {
      getStateSummary(effect.state, summary, palette);
    } else if (isMessage(effect, Effect_RampEffectSchema)) {
      getStateSummary(effect.stateStart, summary, palette);
      getStateSummary(effect.stateEnd, summary, palette);
    } else if (isMessage(effect, Effect_StrobeEffectSchema)) {
      getStateSummary(effect.stateA, summary, palette);
      getStateSummary(effect.stateB, summary, palette);
    } else if (isMessage(effect, Effect_RandomEffectSchema)) {
      collectEffectsSummary(
        summary,
        [effect.effectA, effect.effectB]
          .filter((e) => e != null)
          .map((e) => e.effect.value)
          .filter((e) => e != null),
        project,
        palette,
        visitedSequences,
      );
    } else if (isMessage(effect, Effect_SequenceEffectSchema)) {
      const sequence = project.sequences[String(effect.sequenceId)];
      // Nothing prevents a sequence from containing itself.
      if (sequence && !visitedSequences.has(effect.sequenceId)) {
        visitedSequences.add(effect.sequenceId);
        const effects = sequence.layers
          .flatMap((layer) => layer.effects)
          .map((te) => te.effect)
          .filter((e) => e != null)
          .map((e) => e.effect.value)
          .filter((e) => e != null);
        collectEffectsSummary(
          summary,
          effects,
          project,
          palette,
          visitedSequences,
        );
      }
    } else if (isMessage(effect, Effect_PresetEffectSchema)) {
      const presetType = effect.effect.case;
      if (presetType) {
        summary.presets.add(presetType);
      }
    }
  }

  return summary;
}

function getStateSummary(
  state: FixtureState | undefined,
  summary: Summary,
  palette: ColorPalette,
) {
  if (!state) {
    return;
  }

  if (state.lightColor.case) {
    summary.colorTypes.add(state.lightColor.case);
  }

  const color = complexColorToHex(state.lightColor, palette);
  if (color) {
    summary.colors.add(color);
  }

  for (const field of FIELDS) {
    if (state[field] !== undefined) {
      summary.values.add(field);
    }
  }

  if (
    state.wledEffect !== undefined ||
    state.wledPalette !== undefined ||
    state.sendPalette !== undefined
  ) {
    summary.values.add('wledEffect');
  }

  if (state.visualizerIds.length !== 0) {
    summary.values.add('visualizerIds');
  }

  if (state.patternIds.length !== 0) {
    summary.values.add('patternIds');
  }
}
