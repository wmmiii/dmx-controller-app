import { clone, create } from '@bufbuild/protobuf';
import {
  type Color,
  type ColorPalette,
  PaletteColor,
} from '@dmx-controller/proto/color_pb';
import {
  Effect,
  EffectSchema,
  EffectTiming_AbsoluteSchema,
  EffectTiming_BeatSchema,
  EffectTiming_EasingFunction,
  EffectTiming_OneShotSchema,
  EffectTiming_PhaseType,
  Effect_PresetEffect,
  Effect_PresetEffectSchema,
  Effect_PresetEffect_CircleEffect,
  Effect_PresetEffect_CircleEffectSchema,
  Effect_PresetEffect_RainbowEffect,
  Effect_PresetEffect_RainbowEffectSchema,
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
  type FixtureState as FixtureStateProto,
  FixtureStateSchema,
  SequenceSchema,
  TimecodedEffect as TimecodeEffectProto,
  TimecodedEffectSchema,
} from '@dmx-controller/proto/effect_pb';
import { CSSProperties, JSX, useContext, useState } from 'react';
import {
  BiDice6,
  BiLineChart,
  BiMove,
  BiPalette,
  BiPause,
  BiSolidBinoculars,
  BiSolidBolt,
  BiStar,
  BiSun,
} from 'react-icons/bi';
import { LuChartBarStacked } from 'react-icons/lu';
import { MdSpeed } from 'react-icons/md';

import { EffectRenderingContext } from '../contexts/EffectRenderingContext';
import { PaletteContext } from '../contexts/PaletteContext';
import { ProjectContext } from '../contexts/ProjectContext';
import { ChannelTypes } from '../engine/channel';
import IconPanTilt from '../icons/IconPanTilt';
import IconRgb from '../icons/IconRgb';
import { getStates } from '../util/effectUtils';
import { randomUint64 } from '../util/numberUtils';
import {
  DEFAULT_EFFECT_COLOR,
  DEFAULT_EFFECT_COLOR_ALT,
} from '../util/styleUtils';

import clsx from 'clsx';
import { useShortcuts } from '../contexts/ShortcutContext';
import { sortedEntries } from '../util/sortUtils';
import { Button, IconButton } from './Button';
import { ClipboardControls } from './ClipboardControls';
import { EffectState } from './EffectState';
import { NumberInput } from './Input';
import { Modal } from './Modal';
import { Select } from './Select';
import { SequenceEditor } from './SequenceEditor';
import { Spacer } from './Spacer';
import styles from './TimecodeEffect.module.css';
import { Toggle } from './Toggle';

interface TimecodeEffectProps {
  className?: string;
  style: CSSProperties;
  timecodeEffect: TimecodeEffectProto;
  selectedEffect: TimecodeEffectProto | null;
  setSelectedEffect?: () => void;
  copyEffect?: TimecodeEffectProto | null;
  onBodyPointerDown?: (ev: React.PointerEvent<HTMLDivElement>) => void;
  onStartHandlePointerDown?: (ev: React.PointerEvent<HTMLDivElement>) => void;
  onEndHandlePointerDown?: (ev: React.PointerEvent<HTMLDivElement>) => void;
  ghost?: boolean;
  invalid?: boolean;
}

export function TimecodeEffect({
  className,
  style: originalStyle,
  timecodeEffect,
  selectedEffect,
  setSelectedEffect,
  copyEffect,
  onBodyPointerDown,
  onStartHandlePointerDown,
  onEndHandlePointerDown,
  ghost,
  invalid,
}: TimecodeEffectProps): JSX.Element {
  const { palette } = useContext(PaletteContext);
  const { save } = useContext(ProjectContext);
  const { beatWidthPx, msToPx, beatConverters } = useContext(
    EffectRenderingContext,
  );

  useShortcuts(
    copyEffect && timecodeEffect === selectedEffect
      ? [
          {
            shortcut: { key: 'KeyV', modifiers: ['ctrl'] },
            action: () => {
              Object.assign(
                timecodeEffect,
                clone(TimecodedEffectSchema, copyEffect),
                {
                  endMs: timecodeEffect.endMs,
                  startMs: timecodeEffect.startMs,
                },
              );
              save('Paste effect.');
            },
            description: 'Paste effect from clipboard onto selected effect.',
          },
        ]
      : [],
    [copyEffect, timecodeEffect, selectedEffect, save],
  );

  if (!timecodeEffect.effect?.effect) {
    throw new Error('Timecode effect does not have effect!');
  }
  const effect = timecodeEffect.effect.effect;

  // React makes the original style immutable so we clone it to modify it.
  const style = Object.assign({}, originalStyle);
  const icons: Set<(props: React.SVGProps<SVGSVGElement>) => React.ReactNode> =
    new Set();
  switch (effect.case) {
    case 'staticEffect':
      if (effect.value.state) {
        style.background = effectColor(effect.value.state, palette);
        effectIcons(effect.value.state).forEach((i) => icons.add(i));
      }
      break;
    case 'rampEffect':
      const rampEffect = effect.value;
      if (rampEffect.stateStart != null && rampEffect.stateEnd) {
        const start = effectColor(rampEffect.stateStart, palette);
        const end = effectColor(rampEffect.stateEnd, palette, true);
        let width: number | null;
        let offset = 0;
        if (rampEffect.timingMode?.timing.case === 'beat') {
          width =
            beatWidthPx / (rampEffect.timingMode.timing.value.multiplier || 1);
          offset = beatConverters
            ? msToPx(
                timecodeEffect.startMs -
                  beatConverters.beatToMs(
                    Math.floor(beatConverters.msToBeat(timecodeEffect.startMs)),
                  ),
              )
            : 0;
        } else if (rampEffect.timingMode?.timing.case === 'absolute') {
          width = msToPx(rampEffect.timingMode.timing.value.durationMs);
        } else {
          // A one-shot ramp spans the chip exactly, so size it relative to
          // the div; the proto's span goes stale while a resize is previewed.
          width = null;
        }
        if (width == null) {
          if (rampEffect.timingMode?.mirrored) {
            style.background = `linear-gradient(90deg, ${end}, ${start})`;
          } else {
            style.background = `linear-gradient(90deg, ${start}, ${end})`;
          }
        } else if (rampEffect.timingMode?.mirrored) {
          style.background = `repeating-linear-gradient(90deg, ${end} 0, ${start} ${width}px, ${end} ${width * 2}px)`;
          style.backgroundPositionX = `-${offset}px`;
        } else {
          style.background = `repeating-linear-gradient(90deg, ${start} 0, ${end} ${width - 1}px, ${start} ${width}px)`;
          style.backgroundPositionX = `-${offset}px`;
        }

        effectIcons(rampEffect.stateStart).forEach((i) => icons.add(i));
        effectIcons(rampEffect.stateEnd).forEach((i) => icons.add(i));
      }
      break;
    case 'strobeEffect':
      if (effect.value.stateA != null && effect.value.stateB != null) {
        const start = effectColor(effect.value.stateA, palette);
        const end = effectColor(effect.value.stateB, palette, true);
        const aWidth = effect.value.stateAFames * 2;
        const bWidth = effect.value.stateBFames * 2;
        style.background = `repeating-linear-gradient(-45deg, ${start} 0, ${start} ${aWidth}px, ${end} ${aWidth}px, ${end} ${aWidth + bWidth}px)`;

        effectIcons(effect.value.stateA).forEach((i) => icons.add(i));
        effectIcons(effect.value.stateB).forEach((i) => icons.add(i));
        break;
      }
  }

  return (
    <div
      className={clsx(styles.effect, className, {
        [styles.selected]: timecodeEffect === selectedEffect,
        [styles.ghost]: ghost,
        [styles.invalid]: invalid,
      })}
      style={style}
      onPointerDown={(e) => {
        setSelectedEffect?.();
        onBodyPointerDown?.(e);
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <div className={styles.inner}>
        <div
          className={styles.icons}
          style={{ left: Math.max(0, -(style.left || 0)) }}
        >
          {Array.from(icons).map((I, i) => (
            <div key={i} className={styles.icon}>
              <I />
            </div>
          ))}
        </div>
      </div>
      <div
        className={styles.dragStart}
        onPointerDown={(e) => {
          onStartHandlePointerDown?.(e);
          e.preventDefault();
          e.stopPropagation();
        }}
      ></div>
      <div
        className={styles.dragEnd}
        onPointerDown={(e) => {
          onEndHandlePointerDown?.(e);
          e.preventDefault();
          e.stopPropagation();
        }}
      ></div>
    </div>
  );
}

interface EffectDetailsBaseProps<T> {
  className?: string;
  effect: T;
  availableChannels: ChannelTypes[];
  showPhase: boolean;
  isDisplay?: boolean;
}

export function EffectDetails({
  className,
  effect,
  availableChannels,
  showPhase,
  isDisplay,
}: EffectDetailsBaseProps<Effect>): JSX.Element {
  const { save } = useContext(ProjectContext);

  let details: JSX.Element;

  switch (effect.effect.case) {
    case 'staticEffect':
      details = (
        <StaticEffectDetails
          effect={effect.effect.value}
          availableChannels={availableChannels}
          showPhase={false}
          isDisplay={isDisplay}
        />
      );
      break;
    case 'rampEffect':
      details = (
        <RampEffectDetails
          effect={effect.effect.value}
          availableChannels={availableChannels}
          showPhase={showPhase}
          isDisplay={isDisplay}
        />
      );
      break;
    case 'strobeEffect':
      details = (
        <StrobeEffectDetails
          effect={effect.effect.value}
          availableChannels={availableChannels}
          showPhase={false}
          isDisplay={isDisplay}
        />
      );
      break;
    case 'randomEffect':
      details = (
        <RandomEffectDetails
          effect={effect.effect.value}
          availableChannels={availableChannels}
          showPhase={false}
        />
      );
      break;
    case 'sequenceEffect':
      details = (
        <SequenceEffectDetails
          effect={effect.effect.value}
          availableChannels={availableChannels}
          showPhase={showPhase}
        />
      );
      break;
    case 'presetEffect':
      details = (
        <PresetEffectDetails
          effect={effect.effect.value}
          availableChannels={availableChannels}
          showPhase={showPhase}
        />
      );
      break;
    default:
      details = (
        <p>Unrecognized effect type: {JSON.stringify(effect.effect)}</p>
      );
  }

  return (
    <div className={clsx(styles.effectDetails, className)}>
      <div className={styles.effectRow}>
        <ClipboardControls
          typeName="effect"
          schema={EffectSchema}
          value={effect}
          onPaste={(newEffect) => {
            effect.effect = clone(EffectSchema, newEffect).effect;
            save('Paste effect.');
          }}
        />
      </div>
      <div className={styles.effectRow}>
        <span>Effect type</span>
        <Spacer />
        <EffectSelector
          effect={effect.effect}
          setEffect={(e, description) => {
            effect.effect = e;
            save(description);
          }}
          showRandom={true}
        />
      </div>
      <hr />
      {details}
    </div>
  );
}

function effectColor(
  state: FixtureState,
  palette: ColorPalette,
  alt = false,
): string {
  if (state.lightColor.case === 'color') {
    const color = state.lightColor.value;
    const white = Math.floor((color.white || 0) * 255);
    const r = Math.min(Math.floor(color.red * 255) + white, 255);
    const g = Math.min(Math.floor(color.green * 255) + white, 255);
    const b = Math.min(Math.floor(color.blue * 255) + white, 255);
    return `rgb(${r}, ${g}, ${b})`;
  } else if (state.lightColor.case === 'paletteColor') {
    let color: Color;
    switch (state.lightColor.value) {
      case PaletteColor.PALETTE_BLACK:
        return 'rgb(0, 0, 0)';
      case PaletteColor.PALETTE_WHITE:
        return 'rgb(255, 255, 255)';
      case PaletteColor.PALETTE_PRIMARY:
        if (palette.primary == null) {
          throw new Error(
            'Tried to fetch primary color from undefined palette!',
          );
        }
        if (palette.primary.color == null) {
          throw new Error('Primary color does not have a "color" field!');
        }
        color = palette.primary.color;
        break;
      case PaletteColor.PALETTE_SECONDARY:
        if (palette.secondary == null) {
          throw new Error(
            'Tried to fetch secondary color from undefined palette!',
          );
        }
        if (palette.secondary.color == null) {
          throw new Error('Primary color does not have a "color" field!');
        }
        color = palette.secondary.color;
        break;
      case PaletteColor.PALETTE_TERTIARY:
        if (palette.tertiary == null) {
          throw new Error(
            'Tried to fetch tertiary color from undefined palette!',
          );
        }
        if (palette.tertiary.color == null) {
          throw new Error('Primary color does not have a "color" field!');
        }
        color = palette.tertiary.color;
        break;
      default:
        throw new Error(`Unrecognized palette color type! ${state.lightColor}`);
    }
    const white = Math.floor((color.white || 0) * 255);
    const r = Math.min(Math.floor(color.red * 255) + white, 255);
    const g = Math.min(Math.floor(color.green * 255) + white, 255);
    const b = Math.min(Math.floor(color.blue * 255) + white, 255);
    return `rgb(${r}, ${g}, ${b})`;
  } else if (alt) {
    return DEFAULT_EFFECT_COLOR_ALT;
  } else {
    return DEFAULT_EFFECT_COLOR;
  }
}

function effectIcons(
  effect: FixtureStateProto,
): Array<(props: React.SVGProps<SVGSVGElement>) => React.ReactNode> {
  const icons: Array<
    (props: React.SVGProps<SVGSVGElement>) => React.ReactNode
  > = [];
  if (effect.lightColor.case === 'color') {
    icons.push(IconRgb);
  } else if (effect.lightColor.case === 'paletteColor') {
    icons.push(BiPalette);
  }
  if (effect?.dimmer != null) {
    icons.push(BiSun);
  }
  if (effect?.pan != null || effect?.tilt != null) {
    icons.push(IconPanTilt);
  }
  if (effect?.height != null || effect?.width != null) {
    icons.push(BiMove);
  }
  if (effect?.zoom != null) {
    icons.push(BiSolidBinoculars);
  }
  if (effect?.speed != null) {
    icons.push(MdSpeed);
  }
  if (effect?.strobe) {
    icons.push(BiSolidBolt);
  }
  return icons;
}

function StaticEffectDetails({
  effect,
  availableChannels,
  isDisplay,
}: EffectDetailsBaseProps<Effect_StaticEffect>): JSX.Element {
  if (effect.state == null) {
    throw new Error('Static effect does not have a state!');
  }

  return (
    <>
      <EffectState
        states={[
          {
            name: 'Value',
            state: effect.state,
          },
        ]}
        availableChannels={availableChannels}
        isDisplay={isDisplay}
      />
    </>
  );
}

function RampEffectDetails({
  effect,
  availableChannels,
  showPhase,
  isDisplay,
}: EffectDetailsBaseProps<Effect_RampEffect>): JSX.Element {
  if (effect.stateStart == null || effect.stateEnd == null) {
    throw new Error('Ramp effect does not have a state!');
  }

  return (
    <>
      <EffectTimingDetails effect={effect} showPhase={showPhase} />

      <hr />
      <EffectState
        states={[
          {
            name: 'Start',
            state: effect.stateStart,
          },
          { name: 'End', state: effect.stateEnd },
        ]}
        availableChannels={availableChannels}
        isDisplay={isDisplay}
      />
    </>
  );
}

function StrobeEffectDetails({
  effect,
  availableChannels,
  isDisplay,
}: EffectDetailsBaseProps<Effect_StrobeEffect>): JSX.Element {
  const { save, update } = useContext(ProjectContext);

  if (effect.stateA == null || effect.stateB == null) {
    throw new Error('Ramp effect does not have a state!');
  }

  return (
    <>
      <label>
        <span>State A duration (frames)</span>
        <NumberInput
          title="speed"
          mode="counting"
          value={effect.stateAFames}
          onChange={(value) => {
            effect.stateAFames = value;
            update();
          }}
          onFinalize={(value) => {
            effect.stateAFames = value;
            save(`Change strobe effect state A frames to ${value}.`);
          }}
        />
      </label>
      <label>
        <span>State B duration (frames)</span>
        <NumberInput
          title="speed"
          mode="counting"
          value={effect.stateBFames}
          onChange={(value) => {
            effect.stateBFames = value;
            update();
          }}
          onFinalize={(value) => {
            effect.stateBFames = value;
            save(`Change strobe effect state B frames to ${value}.`);
          }}
        />
      </label>
      <hr />
      <EffectState
        states={[
          { name: 'State A', state: effect.stateA },
          { name: 'State B', state: effect.stateB },
        ]}
        availableChannels={availableChannels}
        isDisplay={isDisplay}
      />
    </>
  );
}

function RandomEffectDetails({
  effect,
  availableChannels,
}: EffectDetailsBaseProps<Effect_RandomEffect>): JSX.Element {
  const { save, update } = useContext(ProjectContext);

  return (
    <>
      <label>
        <span>Effect A min (Seconds)</span>
        <NumberInput
          title="speed"
          mode="seconds"
          value={effect.effectAMin / 1000}
          onChange={(value) => {
            const ms = Math.floor(value * 1000);
            effect.effectAMin = ms;
            update();
          }}
          onFinalize={(value) => {
            const ms = Math.floor(value * 1000);
            effect.effectAMin = ms;
            save(`Change random effect A min seconds to ${value}.`);
          }}
        />
      </label>
      <label>
        <span>Effect A max (Seconds)</span>
        <NumberInput
          title="speed"
          mode="seconds"
          value={(effect.effectAMin + effect.effectAVariation) / 1000}
          onChange={(value) => {
            effect.effectAVariation =
              Math.floor(value * 1000) - effect.effectAMin;
            update();
          }}
          onFinalize={(value) => {
            effect.effectAVariation =
              Math.floor(value * 1000) - effect.effectAMin;
            save(`Change random effect A max seconds to ${value}.`);
          }}
        />
      </label>

      <label>
        <span>Effect B min (Seconds)</span>
        <NumberInput
          title="speed"
          mode="seconds"
          value={effect.effectBMin / 1000}
          onChange={(value) => {
            const ms = Math.floor(value * 1000);
            effect.effectBMin = ms;
            update();
          }}
          onFinalize={(value) => {
            const ms = Math.floor(value * 1000);
            effect.effectBMin = ms;
            save(`Change random effect B min seconds to ${value}.`);
          }}
        />
      </label>
      <label>
        <span>Effect B max (Seconds)</span>
        <NumberInput
          title="speed"
          mode="seconds"
          value={(effect.effectBMin + effect.effectBVariation) / 1000}
          onChange={(value) => {
            effect.effectBVariation =
              Math.floor(value * 1000) - effect.effectBMin;
            update();
          }}
          onFinalize={(value) => {
            effect.effectBVariation =
              Math.floor(value * 1000) - effect.effectBMin;
            save(`Change random effect B max seconds to ${value}.`);
          }}
        />
      </label>

      <label>
        <span>Independent Fixtures</span>
        <Toggle
          value={effect.treatFixturesIndividually}
          onChange={(value) => {
            effect.treatFixturesIndividually = value;
            save(
              `Change random effect to ${value ? '' : 'not '}treat fixtures independently.`,
            );
          }}
        />
      </label>

      <label>
        <span>Random Seed</span>
        <NumberInput
          title="speed"
          mode="counting"
          value={effect.seed}
          onChange={(value) => {
            effect.seed = value;
            update();
          }}
          onFinalize={(value) => {
            effect.seed = value;
            save(`Change random effect seed to ${value}.`);
          }}
        />
      </label>

      <hr />
      <h2>Effect A</h2>
      <div className={styles.effectType}>
        <span>Effect type</span>
        <Spacer />
        <EffectSelector
          effect={effect.effectA!.effect}
          setEffect={(e, description) => {
            effect.effectA = create(EffectSchema, { effect: e });
            save(description);
          }}
        />
      </div>
      <RandomEffectSubDetails
        effect={effect.effectA}
        availableChannels={availableChannels}
      />
      <hr />
      <h2>Effect B</h2>
      <div className={styles.effectType}>
        <span>Effect B type</span>
        <Spacer />
        <EffectSelector
          effect={effect.effectB!.effect}
          setEffect={(e, description) => {
            effect.effectB = create(EffectSchema, { effect: e });
            save(description);
          }}
        />
      </div>
      <RandomEffectSubDetails
        effect={effect.effectB}
        availableChannels={availableChannels}
      />
    </>
  );
}

function SequenceEffectDetails({
  effect,
  showPhase,
}: EffectDetailsBaseProps<Effect_SequenceEffect>): JSX.Element {
  const { project, save } = useContext(ProjectContext);
  const [editorOpen, setEditorOpen] = useState(false);

  return (
    <>
      <EffectTimingDetails effect={effect} showPhase={showPhase} />
      <hr />
      <Select
        value={String(effect.sequenceId)}
        onChange={(value) => {
          if (value === 'new') {
            const id = randomUint64();
            project.sequences[String(id)] = create(SequenceSchema, {
              name: 'New sequence',
              nativeBeats: 1,
              layers: [
                {
                  effects: [],
                },
              ],
            });
            effect.sequenceId = id;
            save('Create new sequence.');
            setEditorOpen(true);
            return;
          }
          const sequenceId = BigInt(value);
          effect.sequenceId = sequenceId;
          const sequence = project.sequences[String(sequenceId)];
          save(`Set tile effect sequence to ${sequence.name}.`);
        }}
        options={[
          { value: '0', label: '<unset>' },
          ...sortedEntries(project.sequences).map(([id, { name }]) => ({
            value: id,
            label: name,
          })),
          { value: 'new', label: '+ New sequence' },
        ]}
      />
      <Button
        onClick={() => setEditorOpen(true)}
        disabled={effect.sequenceId === 0n}
      >
        Edit Sequence
      </Button>
      {editorOpen && (
        <Modal
          title={`Edit Sequence '${project.sequences[String(effect.sequenceId)].name}'`}
          onClose={() => setEditorOpen(false)}
          fullScreen={true}
        >
          <SequenceEditor
            className={styles.sequenceEditor}
            sequenceId={effect.sequenceId}
          />
        </Modal>
      )}
    </>
  );
}

function PresetEffectDetails({
  effect: presetEffect,
  showPhase,
}: EffectDetailsBaseProps<Effect_PresetEffect>): JSX.Element {
  const { save, update } = useContext(ProjectContext);

  const effect = presetEffect.effect.value;
  const effectCase = presetEffect.effect.case;

  let body: JSX.Element | null;
  switch (effectCase) {
    case 'rainbowEffect':
      body = null;
      break;
    case 'circleEffect': {
      // Redefine for type.
      const effect = presetEffect.effect.value;
      body = (
        <>
          <hr />
          <label>
            <span>Min Pan</span>
            <NumberInput
              mode="degree"
              value={effect.minPan}
              onChange={(v) => {
                effect.minPan = Math.round(v);
                update();
              }}
              onFinalize={(v) => {
                effect.minPan = Math.round(v);
                save(`Set effect min pan to ${effect.minPan}.`);
              }}
            />
          </label>
          <label>
            <span>Max Pan</span>
            <NumberInput
              mode="degree"
              value={effect.maxPan}
              onChange={(v) => {
                effect.maxPan = Math.round(v);
                update();
              }}
              onFinalize={(v) => {
                effect.maxPan = Math.round(v);
                save(`Set effect max pan to ${effect.maxPan}.`);
              }}
            />
          </label>
          <label>
            <span>Min Tilt</span>
            <NumberInput
              mode="degree"
              value={effect.minTilt}
              onChange={(v) => {
                effect.minTilt = Math.round(v);
                update();
              }}
              onFinalize={(v) => {
                effect.minTilt = Math.round(v);
                save(`Set effect min tilt to ${effect.minTilt}.`);
              }}
            />
          </label>
          <label>
            <span>Max Tilt</span>
            <NumberInput
              mode="degree"
              value={effect.maxTilt}
              onChange={(v) => {
                effect.maxTilt = Math.round(v);
                update();
              }}
              onFinalize={(v) => {
                effect.maxTilt = Math.round(v);
                save(`Set effect max tilt to ${effect.maxTilt}.`);
              }}
            />
          </label>
        </>
      );
      break;
    }
    default:
      body = null;
  }

  return (
    <>
      <Select
        value={effectCase ?? ''}
        onChange={(value) => {
          if (value === effectCase) {
            return;
          }

          switch (value as typeof effectCase) {
            case 'rainbowEffect':
              presetEffect.effect = {
                case: 'rainbowEffect',
                value: create(Effect_PresetEffect_RainbowEffectSchema, {
                  timingMode: {
                    timing: {
                      case: 'beat',
                      value: {
                        multiplier: 4,
                      },
                    },
                  },
                }),
              };
              break;
            case 'circleEffect':
              presetEffect.effect = {
                case: 'circleEffect',
                value: create(Effect_PresetEffect_CircleEffectSchema, {
                  timingMode: {
                    timing: {
                      case: 'absolute',
                      value: {
                        durationMs: 8_000,
                      },
                    },
                  },
                  minPan: -90,
                  maxPan: 90,
                  minTilt: 90,
                  maxTilt: 90,
                }),
              };
              break;
            default:
              throw new Error(`Unrecognized preset effect type: ${value}`);
          }

          save('Change preset effect type.');
        }}
        options={[
          { value: 'circleEffect', label: 'Circle Effect' },
          { value: 'rainbowEffect', label: 'Rainbow Effect' },
        ]}
      />
      <hr />
      {(effectCase === 'circleEffect' || effectCase === 'rainbowEffect') && (
        <EffectTimingDetails effect={effect!} showPhase={showPhase} />
      )}
      {body}
    </>
  );
}

interface EffectSelectorProps {
  effect: Effect['effect'];
  setEffect: (effect: Effect['effect'], description: string) => void;
  showRandom?: boolean;
}

function EffectSelector({
  effect,
  setEffect,
  showRandom,
}: EffectSelectorProps) {
  return (
    <>
      <IconButton
        title="Static Effect"
        variant={effect.case === 'staticEffect' ? 'primary' : 'default'}
        onClick={() => {
          if (effect.case === 'staticEffect') {
            return;
          }

          setEffect(
            {
              case: 'staticEffect',
              value: create(Effect_StaticEffectSchema, {
                state: clone(FixtureStateSchema, getStates(effect.value).a),
              }),
            },
            'Change effect type to static.',
          );
        }}
      >
        <BiPause />
      </IconButton>
      <IconButton
        title="Ramp Effect"
        variant={effect.case === 'rampEffect' ? 'primary' : 'default'}
        onClick={() => {
          if (effect.case === 'rampEffect') {
            return;
          }

          setEffect(
            {
              case: 'rampEffect',
              value: create(Effect_RampEffectSchema, {
                stateStart: clone(
                  FixtureStateSchema,
                  getStates(effect.value).a,
                ),
                stateEnd: clone(FixtureStateSchema, getStates(effect.value).b),
                timingMode: {
                  timing: {
                    case: 'beat',
                    value: {
                      multiplier: 1,
                    },
                  },
                  easing: EffectTiming_EasingFunction.LINEAR,
                  mirrored: false,
                  phase: 0,
                },
              }),
            },
            'Change effect type to ramp.',
          );
        }}
      >
        <BiLineChart />
      </IconButton>
      <IconButton
        title="Strobe Effect"
        variant={effect.case === 'strobeEffect' ? 'primary' : 'default'}
        onClick={() => {
          if (effect.case === 'strobeEffect') {
            return;
          }

          setEffect(
            {
              case: 'strobeEffect',
              value: create(Effect_StrobeEffectSchema, {
                stateA: clone(FixtureStateSchema, getStates(effect.value).a),
                stateB: clone(FixtureStateSchema, getStates(effect.value).b),
                stateAFames: 3,
                stateBFames: 3,
              }),
            },
            'Change effect type to strobe.',
          );
        }}
      >
        <BiSolidBolt />
      </IconButton>
      {showRandom && (
        <IconButton
          title="Random Effect"
          variant={effect.case === 'randomEffect' ? 'primary' : 'default'}
          onClick={() => {
            if (effect.case === 'randomEffect') {
              return;
            }

            setEffect(
              {
                case: 'randomEffect',
                value: create(Effect_RandomEffectSchema, {
                  seed: 0,
                  effectAMin: 0,
                  effectAVariation: 1000,
                  effectBMin: 0,
                  effectBVariation: 1000,

                  effectA: {
                    effect: {
                      case: 'staticEffect',
                      value: create(Effect_StaticEffectSchema, {
                        state: clone(
                          FixtureStateSchema,
                          getStates(effect.value).a,
                        ),
                      }),
                    },
                  },

                  effectB: {
                    effect: {
                      case: 'staticEffect',
                      value: create(Effect_StaticEffectSchema, {
                        state: clone(
                          FixtureStateSchema,
                          getStates(effect.value).a,
                        ),
                      }),
                    },
                  },
                }),
              },
              'Change effect type to random.',
            );
          }}
        >
          <BiDice6 />
        </IconButton>
      )}
      <IconButton
        title="Sequence Effect"
        variant={effect.case === 'sequenceEffect' ? 'primary' : 'default'}
        onClick={() => {
          if (effect.case === 'sequenceEffect') {
            return;
          }

          setEffect(
            {
              case: 'sequenceEffect',
              value: create(Effect_SequenceEffectSchema, {
                sequenceId: 0n,
                timingMode: {
                  timing: {
                    case: 'beat',
                    value: {
                      multiplier: 1,
                    },
                  },
                  easing: EffectTiming_EasingFunction.LINEAR,
                  mirrored: false,
                  phase: 0,
                },
              }),
            },
            'Change effect type to sequence.',
          );
        }}
      >
        <LuChartBarStacked />
      </IconButton>
      <IconButton
        title="Preset Effect"
        variant={effect.case === 'presetEffect' ? 'primary' : 'default'}
        onClick={() => {
          if (effect.case === 'presetEffect') {
            return;
          }

          setEffect(
            {
              case: 'presetEffect',
              value: create(Effect_PresetEffectSchema, {
                effect: {
                  case: 'rainbowEffect',
                  value: {
                    timingMode: {
                      timing: {
                        case: 'absolute',
                        value: {
                          durationMs: 8_000,
                        },
                      },
                    },
                  },
                },
              }),
            },
            'Change effect type to preset.',
          );
        }}
      >
        <BiStar />
      </IconButton>
    </>
  );
}

interface EffectTimingDetailsProps {
  effect:
    | Effect_RampEffect
    | Effect_SequenceEffect
    | Effect_PresetEffect_RainbowEffect
    | Effect_PresetEffect_CircleEffect;
  showPhase: boolean;
}

function EffectTimingDetails({ effect, showPhase }: EffectTimingDetailsProps) {
  const { save, update } = useContext(ProjectContext);

  return (
    <>
      <label>
        <span>Easing</span>
        <Select
          value={
            effect.timingMode?.easing ?? EffectTiming_EasingFunction.LINEAR
          }
          onChange={(value) => {
            effect.timingMode!.easing = value;
            save('Change effect easing type.');
          }}
          options={[
            { value: EffectTiming_EasingFunction.LINEAR, label: 'Linear' },
            { value: EffectTiming_EasingFunction.EASE_IN, label: 'Ease in' },
            { value: EffectTiming_EasingFunction.EASE_OUT, label: 'Ease out' },
            {
              value: EffectTiming_EasingFunction.EASE_IN_OUT,
              label: 'Ease in/out',
            },
            { value: EffectTiming_EasingFunction.SINE, label: 'Sine' },
          ]}
        />
      </label>
      <label>
        <span>Timing mode</span>
        <Select
          value={effect.timingMode?.timing.case ?? 'absolute'}
          onChange={(newTiming) => {
            const currentCase = effect.timingMode?.timing.case;
            if (currentCase === newTiming) {
              return;
            }

            switch (newTiming) {
              case 'absolute':
                effect.timingMode!.timing = {
                  case: 'absolute',
                  value: create(EffectTiming_AbsoluteSchema, {
                    durationMs: 1000,
                  }),
                };
                break;
              case 'beat':
                effect.timingMode!.timing = {
                  case: 'beat',
                  value: create(EffectTiming_BeatSchema, {
                    multiplier: 1,
                  }),
                };
                break;
              case 'oneShot':
                effect.timingMode!.timing = {
                  case: 'oneShot',
                  value: create(EffectTiming_OneShotSchema, {}),
                };
                break;
            }

            save(`Change effect timing to ${newTiming}.`);
          }}
          options={[
            { value: 'absolute', label: 'Absolute' },
            { value: 'beat', label: 'Beat' },
            { value: 'oneShot', label: 'One Shot' },
          ]}
        />
      </label>

      {effect.timingMode?.timing.case === 'absolute' && (
        <label>
          <span>Duration (seconds)</span>
          <NumberInput
            mode="seconds"
            value={effect.timingMode.timing.value.durationMs / 1_000}
            onChange={(v) => {
              if (effect.timingMode?.timing.case !== 'absolute') {
                throw new Error('Expected absolute timing mode!');
              }
              effect.timingMode.timing.value.durationMs = Math.floor(v * 1_000);
              update();
            }}
            onFinalize={(v) => {
              if (effect.timingMode?.timing.case !== 'absolute') {
                throw new Error('Expected absolute timing mode!');
              }
              effect.timingMode.timing.value.durationMs = Math.floor(v * 1_000);
              save(`Change effect duration to ${v} seconds.`);
            }}
          />
        </label>
      )}

      {effect.timingMode?.timing.case === 'beat' && (
        <label>
          <span>Beats</span>
          <NumberInput
            mode="beat"
            value={effect.timingMode.timing.value.multiplier}
            onChange={(v) => {
              if (effect.timingMode?.timing.case !== 'beat') {
                throw new Error('Expected absolute timing mode!');
              }
              effect.timingMode.timing.value.multiplier = v;
              update();
            }}
            onFinalize={(v) => {
              if (effect.timingMode?.timing.case !== 'beat') {
                throw new Error('Expected absolute timing mode!');
              }
              effect.timingMode.timing.value.multiplier = v;
              save(`Change effect duration to ${v} beats.`);
            }}
          />
        </label>
      )}

      <label>
        <span>Mirrored</span>
        <Button
          variant={effect.timingMode?.mirrored ? 'primary' : 'default'}
          onClick={() => {
            effect.timingMode!.mirrored = !effect.timingMode!.mirrored;
            save(
              `Changed effect mirrored status to ${effect.timingMode!.mirrored}.`,
            );
          }}
        >
          Mirrored
        </Button>
      </label>

      {showPhase && (
        <>
          <label>
            <span>Phase</span>
            <NumberInput
              mode="float"
              value={effect.timingMode!.phase || 0}
              onChange={(v) => {
                effect.timingMode!.phase = v;
                update();
              }}
              onFinalize={(v) => {
                effect.timingMode!.phase = v;
                save(`Change effect phase to ${v}.`);
              }}
            />
          </label>
          <label>
            <span>Phase type</span>
            <Select
              value={
                effect.timingMode?.phaseType ??
                EffectTiming_PhaseType.ACROSS_GROUP
              }
              onChange={(value) => {
                effect.timingMode!.phaseType = value;
                save('Change effect phase type.');
              }}
              options={[
                {
                  value: EffectTiming_PhaseType.ACROSS_GROUP,
                  label: 'Across group',
                },
                {
                  value: EffectTiming_PhaseType.BETWEEN_FIXTURES,
                  label: 'Between fixtures',
                },
              ]}
            />
          </label>
        </>
      )}
    </>
  );
}

interface RandomEffectSubDetailsProps {
  effect: Effect_RandomEffect['effectA'] | Effect_RandomEffect['effectB'];
  availableChannels: ChannelTypes[];
}

function RandomEffectSubDetails({
  effect,
  availableChannels,
}: RandomEffectSubDetailsProps) {
  switch (effect?.effect.case) {
    case 'staticEffect':
      return (
        <StaticEffectDetails
          effect={effect.effect.value}
          availableChannels={availableChannels}
          showPhase={false}
        />
      );
    case 'rampEffect':
      return (
        <RampEffectDetails
          effect={effect.effect.value}
          availableChannels={availableChannels}
          showPhase={false}
        />
      );
    case 'strobeEffect':
      return (
        <StrobeEffectDetails
          effect={effect.effect.value}
          availableChannels={availableChannels}
          showPhase={false}
        />
      );
    case 'sequenceEffect':
      return (
        <SequenceEffectDetails
          effect={effect.effect.value}
          availableChannels={availableChannels}
          showPhase={false}
        />
      );
    case 'presetEffect':
      return (
        <PresetEffectDetails
          effect={effect.effect.value}
          availableChannels={availableChannels}
          showPhase={false}
        />
      );
    default:
      return 'Not Set';
  }
}
