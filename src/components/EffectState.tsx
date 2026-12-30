/* eslint-disable @typescript-eslint/no-explicit-any */
// TODO: Enable safe type checking in this file.
import { create } from '@bufbuild/protobuf';
import { ColorSchema, PaletteColor } from '@dmx-controller/proto/color_pb';
import {
  type FixtureState as FixtureStateProto,
  FixtureState_ChannelSchema,
} from '@dmx-controller/proto/effect_pb';
import clsx from 'clsx';
import { Fragment, JSX, useContext } from 'react';
import { BiPlus, BiX } from 'react-icons/bi';

import { PaletteContext } from '../contexts/PaletteContext';
import { ProjectContext } from '../contexts/ProjectContext';
import {
  AMOUNT_CHANNELS,
  ANGLE_CHANNELS,
  COLOR_CHANNELS,
  ChannelTypes,
  WLED_CHANNELS,
} from '../engine/channel';
import { colorToHex } from '../util/colorUtil';

import { Button, IconButton } from './Button';
import { ColorPicker } from './ColorPicker';
import { Combobox } from './Combobox';
import styles from './EffectState.module.css';
import { NumberInput, NumberInputMode } from './Input';
import { Select } from './Select';
import { Toggle } from './Toggle';
import { VisualizerSelect } from './VisualizerSelect';

type ColorSelectorType = 'none' | 'color' | PaletteColor;

interface EffectStateProps {
  states: Array<{
    name: string;
    state: FixtureStateProto;
  }>;
  availableChannels: ChannelTypes[];
  availablePatterns: { [patternId: string]: string };
  isDisplay?: boolean;
}

export function EffectState({
  states,
  availableChannels,
  availablePatterns,
  isDisplay,
}: EffectStateProps): JSX.Element {
  const { save, update } = useContext(ProjectContext);

  return (
    <div
      className={clsx(styles.effectState, {
        [styles.twoStates]: states.length === 2,
      })}
    >
      <div className={styles.columnHeader}>Property</div>
      {states.map((s, i) => (
        <div className={styles.columnHeader} key={i}>
          {s.name}
        </div>
      ))}
      {availableChannels.findIndex(
        (channel) =>
          COLOR_CHANNELS.indexOf(channel) > -1 || channel === 'color_wheel',
      ) > -1 && <ColorChannel values={states.map((s) => s.state)} />}
      {availableChannels
        .filter((channel) => ANGLE_CHANNELS.indexOf(channel as any) > -1)
        .map((channel) => (
          <Channel
            key={channel}
            mode="degree"
            name={channel}
            values={states.map((s) => ({
              value: (s.state as any)[channel],
              onChange: (value) => {
                (s.state as any)[channel] = value;
                update();
              },
              onFinalize: (value) => {
                (s.state as any)[channel] = value;
                if (value === undefined) {
                  save(`Removed ${channel} on ${s.name}.`);
                } else {
                  save(`Set ${channel} on ${s.name}.`);
                }
              },
            }))}
          />
        ))}
      {(
        availableChannels.filter(
          (channel) => AMOUNT_CHANNELS.indexOf(channel as any) > -1,
        ) as Array<keyof FixtureStateProto>
      ).map((channel) => (
        <Channel
          key={channel}
          name={channel}
          values={states.map((s) => ({
            value: (s.state as any)[channel],
            onChange: (value) => {
              (s.state as any)[channel] = value;
            },
            onFinalize: (value) => {
              (s.state as any)[channel] = value;
              if (value === undefined) {
                save(`Removed ${channel} on ${s.name}.`);
              } else {
                save(`Set ${channel} on ${s.name}.`);
              }
            },
          }))}
        />
      ))}
      {(
        availableChannels.filter(
          (channel) => WLED_CHANNELS.indexOf(channel as any) > -1,
        ) as Array<keyof FixtureStateProto>
      ).map((channel) =>
        channel === 'sendPalette' ? (
          <BooleanChannel
            key={channel}
            name="Send palette"
            title="Send all three palette colors to the WLED fixture."
            values={states.map((s) => ({
              value: s.state.sendPalette,
              onChange: (value) => {
                s.state.sendPalette = value;
                save(
                  value === undefined
                    ? `Removed send palette on ${s.name}.`
                    : `Set send palette on ${s.name}.`,
                );
              },
            }))}
          />
        ) : (
          <Channel
            key={channel}
            name={channel}
            mode="counting"
            values={states.map((s) => ({
              value: (s.state as any)[channel],
              onChange: (value) => {
                (s.state as any)[channel] = value;
              },
              onFinalize: (value) => {
                if (value === undefined) {
                  save(`Removed ${channel} on ${s.name}.`);
                } else {
                  save(`Set ${channel} on ${s.name}.`);
                }
              },
            }))}
          />
        ),
      )}
      {availableChannels.length > 0 && (
        <>
          <span>Gobos/Patterns</span>
          {states.map((s, i) => (
            <PatternSelect
              key={i}
              state={s.state}
              availablePatterns={availablePatterns}
            />
          ))}
        </>
      )}
      {isDisplay && (
        <>
          <span>Visualizers</span>
          {states.map((s, i) => (
            <div key={i}>
              <VisualizerSelect state={s.state} />
            </div>
          ))}
        </>
      )}
      {/* TODO: Remove this when the output does not contain a DMX fixture. */}
      <CustomChannels states={states.map((s) => s.state)} />
    </div>
  );
}

interface ChannelProps {
  name: string;
  values: Array<{
    value: number | undefined;
    onChange: (value: number | undefined) => void;
    onFinalize: (value: number | undefined) => void;
  }>;
  mode?: NumberInputMode;
}

function Channel({ name, values, mode }: ChannelProps) {
  const displayName = name.charAt(0).toUpperCase() + name.slice(1);
  return (
    <>
      <span>{displayName}</span>
      {values.map((v, i) => (
        <ChannelValue
          key={i}
          name={name}
          mode={mode}
          value={v.value}
          onChange={v.onChange}
          onFinalize={v.onFinalize}
        />
      ))}
    </>
  );
}

interface BooleanChannelProps {
  name: string;
  title?: string;
  values: Array<{
    value: boolean | undefined;
    onChange: (value: boolean | undefined) => void;
  }>;
}

function BooleanChannel({ name, title, values }: BooleanChannelProps) {
  return (
    <>
      <span>{name}</span>
      {values.map((v, i) => (
        <div key={i} className={styles.channelValue}>
          {v.value !== undefined ? (
            <div className={styles.value}>
              <Toggle title={title} value={v.value} onChange={v.onChange} />
              <IconButton
                title={`Remove ${name}`}
                onClick={() => v.onChange(undefined)}
              >
                <BiX />
              </IconButton>
            </div>
          ) : (
            <IconButton
              className={styles.addButton}
              title={`Add ${name}`}
              onClick={() => v.onChange(true)}
            >
              <BiPlus />
            </IconButton>
          )}
        </div>
      ))}
    </>
  );
}

interface ColorChannelProps {
  values: Array<FixtureStateProto>;
}

function ColorChannel({ values }: ColorChannelProps) {
  const { save, update } = useContext(ProjectContext);
  const { palette } = useContext(PaletteContext);

  const colorType = (
    state: FixtureStateProto['lightColor'],
  ): ColorSelectorType => {
    if (state.case === undefined) {
      return 'none';
    } else if (state.case === 'color') {
      return 'color';
    } else if (state.case === 'paletteColor') {
      return state.value;
    } else {
      throw new Error(
        `Unrecognized light color type! ${(state as unknown as any).lightColor}`,
      );
    }
  };

  return (
    <>
      <span className={styles.colorLabel}>Color</span>
      {values.map((s, i) => {
        const customColor =
          s.lightColor.case === 'color' ? s.lightColor.value : null;
        return (
          <div key={i} className={styles.colorCell}>
            <Select
              value={String(colorType(s.lightColor))}
              onChange={(value) => {
                if (value === 'none') {
                  s.lightColor = { case: undefined, value: undefined };
                } else if (value === 'color') {
                  s.lightColor = {
                    case: 'color',
                    value: create(ColorSchema, {
                      red: 1,
                      green: 0,
                      blue: 0,
                    }),
                  };
                } else {
                  s.lightColor = {
                    case: 'paletteColor',
                    value: Number(value) as unknown as PaletteColor,
                  };
                }
                save(`Set color of effect.`);
              }}
              options={[
                {
                  value: 'none',
                  label: (
                    <span className={styles.colorOption}>
                      <span className={styles.placeholderCircle} />
                      None
                    </span>
                  ),
                },
                {
                  value: 'color',
                  label: (
                    <span className={styles.colorOption}>
                      <span className={styles.placeholderCircle} />
                      Custom Color
                    </span>
                  ),
                },
                {
                  value: String(PaletteColor.PALETTE_PRIMARY),
                  label: (
                    <span className={styles.colorOption}>
                      <span
                        className={styles.colorCircle}
                        style={{
                          backgroundColor: colorToHex(palette.primary!.color!),
                        }}
                      />
                      Primary
                    </span>
                  ),
                },
                {
                  value: String(PaletteColor.PALETTE_SECONDARY),
                  label: (
                    <span className={styles.colorOption}>
                      <span
                        className={styles.colorCircle}
                        style={{
                          backgroundColor: colorToHex(
                            palette.secondary!.color!,
                          ),
                        }}
                      />
                      Secondary
                    </span>
                  ),
                },
                {
                  value: String(PaletteColor.PALETTE_TERTIARY),
                  label: (
                    <span className={styles.colorOption}>
                      <span
                        className={styles.colorCircle}
                        style={{
                          backgroundColor: colorToHex(palette.tertiary!.color!),
                        }}
                      />
                      Tertiary
                    </span>
                  ),
                },
                {
                  value: String(PaletteColor.PALETTE_WHITE),
                  label: (
                    <span className={styles.colorOption}>
                      <span
                        className={styles.colorCircle}
                        style={{ backgroundColor: '#ffffff' }}
                      />
                      White
                    </span>
                  ),
                },
                {
                  value: String(PaletteColor.PALETTE_BLACK),
                  label: (
                    <span className={styles.colorOption}>
                      <span
                        className={styles.colorCircle}
                        style={{ backgroundColor: '#000000' }}
                      />
                      Black
                    </span>
                  ),
                },
              ]}
            />
            {customColor && (
              <ColorPicker
                className={styles.colorPicker}
                color={customColor}
                onChange={(color) => {
                  Object.assign(customColor, color);
                  update();
                }}
                onFinalize={(color) => {
                  Object.assign(customColor, color);
                  save('Update custom color.');
                }}
              />
            )}
          </div>
        );
      })}
    </>
  );
}

interface ChannelValueProps {
  name: string;
  mode?: NumberInputMode;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  onFinalize: (value: number | undefined) => void;
}

function ChannelValue({
  name,
  mode,
  value,
  onChange,
  onFinalize,
}: ChannelValueProps) {
  return (
    <div className={styles.channelValue}>
      {value !== undefined ? (
        <div className={styles.value}>
          <NumberInput
            mode={mode}
            value={value}
            onChange={onChange}
            onFinalize={onFinalize}
          />
          <IconButton
            title={`Remove ${name}`}
            onClick={() => {
              onChange(undefined);
              onFinalize(undefined);
            }}
          >
            <BiX />
          </IconButton>
        </div>
      ) : (
        <IconButton
          className={styles.addButton}
          title={`Add ${name}`}
          onClick={() => {
            onChange(0);
            onFinalize(0);
          }}
        >
          <BiPlus />
        </IconButton>
      )}
    </div>
  );
}

interface CustomChannelsProps {
  states: Array<FixtureStateProto>;
}

function CustomChannels({ states }: CustomChannelsProps) {
  const { save } = useContext(ProjectContext);

  const setChannels = new Set(
    states
      .flatMap((s) => s.channels)
      .map((c) => c.index)
      .sort((a, b) => a - b),
  );

  return (
    <>
      <div className={styles.customChannelsTitle}>Custom DMX Channels</div>
      {[...setChannels].map((index) => {
        return (
          <Fragment key={index}>
            <label>
              Index
              <NumberInput
                mode="dmx_channel"
                value={index}
                onFinalize={(newIndex) => {
                  for (const state of states) {
                    const channel = state.channels.find(
                      (c) => c.index === index,
                    );
                    state.channels = state.channels.filter(
                      (c) => c.index !== newIndex,
                    );
                    if (channel) {
                      channel.index = newIndex;
                    }
                  }
                  save(`Move channel ${index} to ${newIndex}.`);
                }}
              />
            </label>
            {states.map((s, i) => {
              const channel = s.channels.find((c) => c.index === index);
              return (
                <ChannelValue
                  key={i}
                  name={`Channel ${index}`}
                  mode="dmx"
                  value={channel?.value}
                  onChange={(value) => {
                    if (value !== undefined) {
                      if (channel) {
                        channel.value = value;
                      } else {
                        s.channels.push(
                          create(FixtureState_ChannelSchema, {
                            index: index,
                            value: value,
                          }),
                        );
                      }
                    } else {
                      s.channels = s.channels.filter((c) => c.index !== index);
                    }
                  }}
                  onFinalize={(value) => {
                    if (value !== undefined) {
                      save(`Set custom channel.`);
                    } else {
                      save(`Remove custom channel.`);
                    }
                  }}
                />
              );
            })}
          </Fragment>
        );
      })}
      <div className={styles.fullRow}>
        <Button
          className={styles.addButton}
          icon={<BiPlus />}
          onClick={() => {
            const newIndex = Math.max(...setChannels, 0) + 1;
            states[0].channels.push(
              create(FixtureState_ChannelSchema, {
                index: newIndex,
                value: 0,
              }),
            );
            save(`Add custom channel.`);
          }}
        >
          Add custom DMX channel
        </Button>
      </div>
    </>
  );
}

interface PatternSelectProps {
  state: FixtureStateProto;
  availablePatterns: { [patternId: string]: string };
}

function PatternSelect({ state, availablePatterns }: PatternSelectProps) {
  const { save } = useContext(ProjectContext);

  const getName = (id: bigint) => availablePatterns[id.toString()] ?? `#${id}`;

  return (
    <div className={styles.patternSelect}>
      {[...state.patternIds, undefined].map((selected, index) => {
        const options = Object.entries(availablePatterns)
          .map(([id, name]) => ({ value: BigInt(id), label: name }))
          .filter(
            ({ value }) =>
              value === selected || !state.patternIds.includes(value),
          )
          .sort((a, b) => a.label.localeCompare(b.label));

        // Add pattern even if it is no longer available.
        if (
          selected !== undefined &&
          !(selected.toString() in availablePatterns)
        ) {
          options.unshift({ value: selected, label: getName(selected) });
        }

        return (
          <Combobox
            // Remounts on change so typed text never carries over to another pattern.
            key={selected?.toString() ?? `unset-${index}`}
            placeholder="<Unset>"
            value={selected}
            onChange={(value) => {
              if (value !== undefined) {
                state.patternIds[index] = value;
                save(`Set pattern ${getName(value)} on effect.`);
              } else if (selected !== undefined) {
                state.patternIds = state.patternIds.filter(
                  (id) => id !== selected,
                );
                save(`Remove pattern ${getName(selected)} from effect.`);
              }
            }}
            options={options}
            equals={(a, b) => a === b}
          />
        );
      })}
    </div>
  );
}
