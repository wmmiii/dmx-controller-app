import { create } from '@bufbuild/protobuf';
import {
  DmxFixtureDefinitionSchema,
  DmxFixtureDefinition_Channel,
  DmxFixtureDefinition_ChannelSchema,
  DmxFixtureDefinition_Channel_AmountMappingSchema,
  DmxFixtureDefinition_Channel_AngleMappingSchema,
  DmxFixtureDefinition_Channel_ColorWheelMapping,
  DmxFixtureDefinition_Channel_ColorWheelMappingSchema,
  DmxFixtureDefinition_Channel_ColorWheelMapping_ColorWheelColorSchema,
  DmxFixtureDefinition_ModeSchema,
} from '@dmx-controller/proto/dmx_pb';
import {
  ArtnetDmxOutput,
  SacnDmxOutput,
  SerialDmxOutput,
} from '@dmx-controller/proto/output_pb';
import clsx from 'clsx';
import { JSX, useContext, useEffect, useMemo, useState } from 'react';
import { BiGridVertical, BiPlus, BiTrash } from 'react-icons/bi';

import { Button, IconButton } from '../../components/Button';
import { ColorPicker } from '../../components/ColorPicker';
import { NumberInput, TextInput } from '../../components/Input';
import { Modal } from '../../components/Modal';
import { Select } from '../../components/Select';
import { VersatileElement } from '../../components/VersatileElement';
import { ProjectContext } from '../../contexts/ProjectContext';
import {
  AMOUNT_CHANNELS,
  ANGLE_CHANNELS,
  COLOR_CHANNELS,
  ChannelTypes,
  isAmountChannel,
  isAngleChannel,
} from '../../engine/channel';
import { useRenderMode } from '../../hooks/renderMode';
import { extractGdtf } from '../../util/gdtf';
import { randomUint64 } from '../../util/numberUtils';
import { getOutput } from '../../util/projectUtils';

import { sortedEntries } from '../../util/sortUtils';
import { DraggableDmxFixture } from './DmxEditor';
import styles from './DmxFixtureList.module.css';

interface DmxFixtureListProps {
  outputId: bigint;
  className: string;
}

export function DmxFixtureList({
  outputId,
  className,
}: DmxFixtureListProps): JSX.Element | null {
  const { project, save } = useContext(ProjectContext);
  const [selectedId, setSelectedId] = useState<{
    definition: bigint;
    mode: string;
  } | null>(null);
  const [highlightDrop, setHighlightDrop] = useState(false);

  // Undo can remove the profile or mode that is open in the dialog.
  const selectedDefinition =
    selectedId &&
    project.fixtureDefinitions?.dmxFixtureDefinitions[
      selectedId.definition.toString()
    ];

  return (
    <div
      className={clsx(className, styles.fixtureDefinitionList, {
        [styles.highlightDrop]: highlightDrop,
      })}
      onDragOver={(e) => {
        if (e.dataTransfer.items.length > 1) {
          setHighlightDrop(true);
        }
        e.preventDefault();
        e.stopPropagation();
      }}
      onDragLeave={(e) => {
        setHighlightDrop(false);
        e.preventDefault();
        e.stopPropagation();
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();

        (async () => {
          if (!project) {
            return;
          }
          for (let i = 0; i < e.dataTransfer.items.length; ++i) {
            const item = e.dataTransfer.items[i];
            if (item.kind === 'file') {
              const file = item.getAsFile() as File;
              const fixtureDefinition = await extractGdtf(file);
              project.fixtureDefinitions!.dmxFixtureDefinitions[
                fixtureDefinition.globalId
              ] = fixtureDefinition;
              save(`Add ${fixtureDefinition.name} fixture profile.`);
            }
          }
        })();

        setHighlightDrop(false);
      }}
    >
      <h2>Fixture Profiles</h2>
      <ul>
        {sortedEntries(project.fixtureDefinitions!.dmxFixtureDefinitions).map(
          ([definitionId, definition]) => (
            <li key={definitionId}>
              {definition.name}
              {Object.entries(definition.modes).map(([modeId, e], i) => {
                const f: DraggableDmxFixture = {
                  id: randomUint64(),
                  definition: BigInt(definitionId),
                  mode: modeId,
                };
                return (
                  <VersatileElement
                    key={i}
                    className={styles.mode}
                    id={f.id}
                    element={f}
                    onClick={() => {
                      setSelectedId({
                        definition: BigInt(definitionId),
                        mode: modeId,
                      });
                    }}
                    onDragComplete={() => {
                      const output = getOutput(project, outputId);
                      if (
                        output.output.case !== 'serialDmxOutput' &&
                        output.output.case !== 'sacnDmxOutput' &&
                        output.output.case !== 'artnetDmxOutput'
                      ) {
                        throw Error('Tried to edit non DMX output!');
                      }
                      if (
                        Object.keys(output.output.value.fixtures).indexOf(
                          String(f.id),
                        ) > -1
                      ) {
                        save(
                          `Add fixture ${definition.name} to output ${output.name}.`,
                        );
                      }
                    }}
                  >
                    <BiGridVertical />
                    {e.name}
                  </VersatileElement>
                );
              })}
            </li>
          ),
        )}
      </ul>
      <Button
        onClick={() => {
          const definitionId = randomUint64();
          const newDefinition = create(DmxFixtureDefinitionSchema, {
            name: 'New Fixture Profile',
          });
          const modeId = randomUint64();
          newDefinition.modes[modeId.toString()] = create(
            DmxFixtureDefinition_ModeSchema,
            {
              name: 'Default',
              numChannels: 1,
            },
          );
          project.fixtureDefinitions!.dmxFixtureDefinitions[
            definitionId.toString()
          ] = newDefinition;
          setSelectedId({
            definition: definitionId,
            mode: modeId.toString(),
          });
          save('Create new fixture profile.');
        }}
      >
        + Add New Fixture Profile
      </Button>
      <p className={styles.hint}>
        <strong>Hint:</strong> You can drag and drop .gdtf fixture profile files
        downloaded from&nbsp;
        <a href="https://gdtf-share.com/share.php" target="_blank">
          GDTF Share
        </a>
        &nbsp;onto this pane to quickly import profiles.
      </p>
      {selectedId && selectedDefinition?.modes[selectedId.mode] && (
        <EditDefinitionDialog
          debugOutputId={outputId}
          id={selectedId}
          setModeId={(id) => {
            setSelectedId({
              definition: selectedId!.definition,
              mode: id,
            });
          }}
          close={() => setSelectedId(null)}
          deleteDefinition={() => {
            const existing = Object.values(project.patches)
              .flatMap((p) => Object.values(p.outputs))
              .filter(
                (o) =>
                  o.output.case === 'sacnDmxOutput' ||
                  o.output.case === 'artnetDmxOutput' ||
                  o.output.case === 'serialDmxOutput',
              )
              .flatMap((o) =>
                Object.values(
                  (
                    o.output.value as
                      | SacnDmxOutput
                      | ArtnetDmxOutput
                      | SerialDmxOutput
                  ).fixtures,
                ),
              )
              .find((f) => f.fixtureDefinitionId === selectedId.definition);
            if (existing) {
              alert(`Fixture profile used by ${existing.name}!`);
              return;
            }

            delete project.fixtureDefinitions?.dmxFixtureDefinitions[
              selectedId.definition.toString()
            ];
            setSelectedId(null);
            save(`Delete fixture profile ${selectedDefinition.name}.`);
          }}
        />
      )}
    </div>
  );
}

interface EditDefinitionDialogProps {
  debugOutputId: bigint;
  id: { definition: bigint; mode: string };
  setModeId: (modeId: string) => void;
  close: () => void;
  deleteDefinition: () => void;
}

function EditDefinitionDialog({
  debugOutputId,
  id,
  setModeId,
  close,
  deleteDefinition,
}: EditDefinitionDialogProps): JSX.Element {
  const { project, save, update } = useContext(ProjectContext);
  const [testIndex, setTestIndex] = useState(0);
  const [testValues, setTestValues] = useState<number[]>([]);
  const [wheelChannel, setWheelChannel] = useState<number | null>(null);

  useEffect(() => {
    setTestValues(
      Array.from(
        { length: mode.numChannels },
        (_, i) => mode.channels[i + 1]?.defaultValue ?? 0,
      ),
    );
  }, [setTestValues]);

  useRenderMode(
    {
      mode: {
        case: 'fixtureDebug',
        value: {
          outputId: debugOutputId,
          channelOffset: testIndex,
          channelValues: testValues,
        },
      },
    },
    [debugOutputId, testIndex, testValues],
  );

  const definition = useMemo(() => {
    return project.fixtureDefinitions!.dmxFixtureDefinitions[
      id.definition.toString()
    ];
  }, [project, id]);

  const mode = definition.modes[id.mode];

  const wheel = wheelChannel
    ? (mode.channels[wheelChannel].mapping
        .value as DmxFixtureDefinition_Channel_ColorWheelMapping)
    : null;

  return (
    <Modal
      title={'Edit ' + definition.name}
      onClose={close}
      className={styles.editorWrapper}
      bodyClass={styles.editor}
      footer={
        <Button onClick={close} variant="primary">
          Done
        </Button>
      }
    >
      <div className={styles.editorMetadata}>
        <label>
          <span>Name</span>
          <TextInput
            value={definition.name}
            onChange={(v) => {
              definition.name = v;
              save(`Change fixture profile name to ${v}.`);
            }}
          />
        </label>
        <label>
          <span>Manufacturer</span>
          <TextInput
            value={definition.manufacturer}
            onChange={(v) => {
              definition.manufacturer = v;
              save(
                `Set manufacturer of fixture profile ${definition.name} to ${v}.`,
              );
            }}
          />
        </label>
        <div className={styles.spacer}></div>
        <IconButton
          variant="warning"
          title="Delete Fixture Profile"
          onClick={deleteDefinition}
        >
          <BiTrash />
        </IconButton>
      </div>
      <hr />
      <div className={styles.editorMetadata}>
        <label>
          <span>Mode</span>
          <Select
            value={id.mode}
            onChange={(value) => {
              if (value === 'new') {
                const modeId = randomUint64();
                definition.modes[modeId.toString()] = create(
                  DmxFixtureDefinition_ModeSchema,
                  {
                    name: 'New Mode',
                    numChannels: 1,
                  },
                );
                save('Add new fixture mode.');
                setModeId(modeId.toString());
              } else {
                setModeId(value);
              }
            }}
            options={[
              ...Object.keys(definition.modes).map((m) => ({
                value: m,
                label: definition.modes[m].name,
              })),
              { value: 'new', label: '+ Create New Mode' },
            ]}
          />
        </label>
        <div className={styles.spacer}></div>
        <IconButton
          variant="warning"
          title="Delete Fixture Mode"
          onClick={() => {
            const existing = Object.values(project.patches)
              .flatMap((p) => Object.values(p.outputs))
              .filter(
                (o) =>
                  o.output.case === 'sacnDmxOutput' ||
                  o.output.case === 'artnetDmxOutput' ||
                  o.output.case === 'serialDmxOutput',
              )
              .flatMap((o) =>
                Object.values(
                  (
                    o.output.value as
                      | SacnDmxOutput
                      | ArtnetDmxOutput
                      | SerialDmxOutput
                  ).fixtures,
                ),
              )
              .find(
                (f) =>
                  f.fixtureDefinitionId === id.definition &&
                  f.fixtureMode === id.mode,
              );
            if (existing) {
              alert(`Fixture mode used by ${existing.name}!`);
              return;
            }
            delete definition.modes[id.mode];
            save(`Delete mode ${mode.name} from ${definition.name}.`);
            setModeId(Object.keys(definition.modes)[0]);
          }}
          disabled={Object.entries(definition.modes).length < 2}
        >
          <BiTrash />
        </IconButton>
      </div>
      <div className={styles.editorMetadata}>
        <label>
          <span>Mode name</span>
          <TextInput
            value={mode.name}
            onChange={(value) => {
              mode.name = value;
              save(`Change mode name to ${value}.`);
            }}
          />
        </label>
        <label>
          <span>Total channels</span>
          <NumberInput
            mode="dmx_channel"
            value={mode.numChannels}
            onChange={(v) => {
              mode.numChannels = v;
              update();
            }}
            onFinalize={(v) =>
              save(`Set number of channels of ${mode.name} to ${v}.`)
            }
          />
        </label>
        <div className={styles.spacer}></div>
        <label>
          <span>Test fixture index</span>
          <NumberInput
            mode="dmx_channel"
            value={testIndex + 1}
            onFinalize={(v) => setTestIndex(v - 1)}
          />
        </label>
      </div>

      <table>
        <thead>
          <tr>
            <th>Channel</th>
            <th>Type</th>
            <th>Default</th>
            <th>Min Deg</th>
            <th>Max Deg</th>
            <th>Min Value</th>
            <th>Max Value</th>
            <th>Test</th>
          </tr>
        </thead>
        <tbody>
          {Array.from(Array(mode.numChannels), (_, i) => {
            const index = i + 1;
            const channel = mode.channels[index];
            return (
              <tr key={index}>
                <td>{index}</td>
                <td>
                  <Select
                    value={channel?.type || 'unset'}
                    onChange={(value) => {
                      if (value === 'unset') {
                        delete mode.channels[index];
                        save(`Delete mapping for channel ${index}.`);
                        return;
                      }

                      const newType = value as ChannelTypes;
                      if (mode.channels[index] == null) {
                        mode.channels[index] = create(
                          DmxFixtureDefinition_ChannelSchema,
                          {
                            type: newType,
                            mapping: {
                              case: undefined,
                              value: undefined,
                            },
                          },
                        );
                      }

                      const channel = mode.channels[index];

                      if (isAngleChannel(newType)) {
                        if (channel.mapping.case !== 'angleMapping') {
                          channel.mapping = {
                            case: 'angleMapping',
                            value: create(
                              DmxFixtureDefinition_Channel_AngleMappingSchema,
                              {
                                minDegrees: 0,
                                maxDegrees: 360,
                              },
                            ),
                          };
                        }
                      } else if (isAmountChannel(newType)) {
                        if (channel.mapping.case !== 'amountMapping') {
                          channel.mapping = {
                            case: 'amountMapping',
                            value: create(
                              DmxFixtureDefinition_Channel_AmountMappingSchema,
                              {
                                minValue: 0,
                                maxValue: 255,
                              },
                            ),
                          };
                        }
                      } else if (newType === 'color_wheel') {
                        if (channel.mapping.case !== 'colorWheelMapping') {
                          channel.mapping = {
                            case: 'colorWheelMapping',
                            value: create(
                              DmxFixtureDefinition_Channel_ColorWheelMappingSchema,
                              {},
                            ),
                          };
                        }
                      } else if (channel.mapping.case != undefined) {
                        channel.mapping = {
                          case: undefined,
                          value: undefined,
                        };
                      }
                      channel.type = newType;
                      save(`Change type of mapping for channel ${index}.`);
                    }}
                    options={[
                      { value: 'unset', label: 'Unset' },
                      { value: 'other', label: 'Other' },
                      ...[
                        ...COLOR_CHANNELS,
                        ...AMOUNT_CHANNELS,
                        ...ANGLE_CHANNELS,
                      ]
                        .flatMap((t) => [t, `${t}-fine`])
                        .map((t) => ({ value: t, label: t })),
                      { value: 'color_wheel', label: 'color wheel' },
                    ]}
                  />
                </td>
                <td>
                  {channel != null && (
                    <NumberInput
                      mode="dmx"
                      value={channel.defaultValue}
                      onChange={(v) => {
                        channel.defaultValue = v;
                        update();
                      }}
                      onFinalize={(v) =>
                        save(
                          `Set default value of channel mapping ${index} to ${v}.`,
                        )
                      }
                    />
                  )}
                </td>
                <ChannelMapping
                  index={index}
                  type={channel?.type}
                  mapping={channel?.mapping}
                  setWheelChannel={setWheelChannel}
                />
                <td>
                  <NumberInput
                    mode="dmx"
                    value={testValues[i] || 0}
                    onFinalize={(v) => {
                      setTestValues((testValues) =>
                        Array.from({ length: mode.numChannels }, (_, j) =>
                          j === i ? v : (testValues[j] ?? 0),
                        ),
                      );
                    }}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {wheel && (
        <ColorWheelEditor wheel={wheel} onClose={() => setWheelChannel(null)} />
      )}
    </Modal>
  );
}

interface ChannelMappingProps {
  index: number;
  type: string | undefined;
  mapping: DmxFixtureDefinition_Channel['mapping'] | undefined;
  setWheelChannel: (wheel: number) => void;
}

function ChannelMapping({
  index,
  type,
  mapping,
  setWheelChannel,
}: ChannelMappingProps) {
  const { save, update } = useContext(ProjectContext);

  if (type == null || mapping == null) {
    return <td colSpan={4}></td>;
  }

  switch (mapping.case) {
    case 'angleMapping':
      return (
        <>
          <td>
            <NumberInput
              mode="degree"
              value={mapping.value.minDegrees}
              onChange={(v) => {
                if (mapping.case === 'angleMapping') {
                  mapping.value.minDegrees = Math.round(v);
                }
                update();
              }}
              onFinalize={(v) =>
                save(`Set channel ${index} min degrees to ${Math.round(v)}.`)
              }
            />
          </td>
          <td>
            <NumberInput
              mode="degree"
              value={mapping.value.maxDegrees}
              onChange={(v) => {
                if (mapping.case === 'angleMapping') {
                  mapping.value.maxDegrees = Math.round(v);
                }
                update();
              }}
              onFinalize={(v) =>
                save(`Set channel ${index} max degrees to ${Math.round(v)}.`)
              }
            />
          </td>
          <td colSpan={2}></td>
        </>
      );
    case 'amountMapping':
      return (
        <>
          <td colSpan={2}></td>
          <td>
            <NumberInput
              mode="dmx"
              title={`Minimum value for ${type} channel.`}
              value={mapping.value.minValue}
              onChange={(value) => {
                if (mapping.case === 'amountMapping') {
                  mapping.value.minValue = value;
                }
                update();
              }}
              onFinalize={(value) => {
                save(`Set channel ${index} min value to ${value}.`);
              }}
            />
          </td>
          <td>
            <NumberInput
              mode="dmx"
              title={`Maximum value for ${type} channel.`}
              value={mapping.value.maxValue}
              onChange={(value) => {
                if (mapping.case === 'amountMapping') {
                  mapping.value.maxValue = value;
                }
                update();
              }}
              onFinalize={(value) =>
                save(`Set channel ${index} max value to ${value}.`)
              }
            />
          </td>
        </>
      );
    case 'colorWheelMapping':
      return (
        <td colSpan={4}>
          <Button onClick={() => setWheelChannel(index)}>
            Edit Color Wheel
          </Button>
        </td>
      );
    default:
      return <td colSpan={4}></td>;
  }
}

interface ColorWheelEditorProps {
  wheel: DmxFixtureDefinition_Channel_ColorWheelMapping;
  onClose: () => void;
}

function ColorWheelEditor({ wheel, onClose }: ColorWheelEditorProps) {
  const { save, update } = useContext(ProjectContext);
  return (
    <Modal
      title="Edit Color Wheel"
      onClose={onClose}
      footer={<Button onClick={onClose}>Done</Button>}
    >
      <table>
        <thead>
          <tr>
            <td>Value</td>
            <td>Color</td>
            <td>Name</td>
            <td></td>
          </tr>
        </thead>
        <tbody>
          {wheel.colors
            .filter((c) => c.color != null)
            .map((c, i) => (
              <tr key={i}>
                <td>
                  <NumberInput
                    mode="dmx"
                    value={c.value}
                    onChange={(value) => {
                      c.value = value;
                      update();
                    }}
                    onFinalize={(value) =>
                      save(`Change color wheel value to ${value}.`)
                    }
                  />
                </td>
                <td>
                  <ColorPicker
                    color={c.color!}
                    hideWhite
                    onChange={(color) => {
                      Object.assign(c.color!, color);
                      update();
                    }}
                    onFinalize={(color) => {
                      Object.assign(c.color!, color);
                      save('Update color wheel color.');
                    }}
                  />
                </td>
                <td>
                  <TextInput
                    value={c.name}
                    onChange={(value) => {
                      c.name = value;
                      save(`Change name of color on wheel to ${value};`);
                    }}
                  />
                </td>
                <td>
                  <IconButton
                    title={`Delete ${c.name}`}
                    onClick={() => {
                      wheel.colors = wheel.colors.filter((color) => color != c);
                      save(`Deleted color ${c.name} from wheel.`);
                    }}
                  >
                    <BiTrash />
                  </IconButton>
                </td>
              </tr>
            ))}
          <tr>
            <td colSpan={4}>
              <Button
                icon={<BiPlus />}
                onClick={() => {
                  wheel.colors.push(
                    create(
                      DmxFixtureDefinition_Channel_ColorWheelMapping_ColorWheelColorSchema,
                      {
                        name: 'New color',
                        value: 255,
                        color: {
                          red: 1,
                          green: 1,
                          blue: 1,
                        },
                      },
                    ),
                  );
                  save('Added color to color wheel.');
                }}
              >
                Add new Color
              </Button>
            </td>
          </tr>
        </tbody>
      </table>
    </Modal>
  );
}
