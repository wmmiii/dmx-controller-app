import { create } from '@bufbuild/protobuf';
import {
  DmxFixtureDefinition,
  PhysicalDmxFixture,
  PhysicalDmxFixtureSchema,
} from '@dmx-controller/proto/dmx_pb';
import {
  ArtnetDmxOutput,
  QualifiedFixtureId,
  QualifiedFixtureIdSchema,
  SacnDmxOutput,
  SerialDmxOutput,
} from '@dmx-controller/proto/output_pb';
import clsx from 'clsx';
import { JSX, useContext, useMemo, useState } from 'react';
import { BiTrash } from 'react-icons/bi';

import { Button } from '../../components/Button';
import { NumberInput, TextInput } from '../../components/Input';
import { Modal } from '../../components/Modal';
import { Select } from '../../components/Select';
import { VersatileElement } from '../../components/VersatileElement';
import { Warning } from '../../components/Warning';
import { ProjectContext } from '../../contexts/ProjectContext';
import { ANGLE_CHANNELS } from '../../engine/channel';
import { deleteFixture } from '../../engine/fixtures/fixture';
import { getOutput } from '../../util/projectUtils';

import { RenderModeSchema } from '@dmx-controller/proto/render_pb';
import { useRenderMode } from '../../hooks/renderMode';
import { sortedEntries } from '../../util/sortUtils';
import { DraggableDmxFixture } from './DmxEditor';
import styles from './DmxUniverse.module.css';

type DmxOutput = SacnDmxOutput | ArtnetDmxOutput | SerialDmxOutput;

interface DmxUniverse {
  outputId: bigint;
  className: string;
}

export function DmxUniverse({
  outputId,
  className,
}: DmxUniverse): JSX.Element | null {
  const { project, save, update } = useContext(ProjectContext);
  const [selectedFixtureId, setSelectedFixtureId] = useState<bigint | null>(
    null,
  );

  const output = useMemo(
    () => getOutput(project, outputId).output.value as DmxOutput,
    [project, outputId],
  );

  const selectedFixture = useMemo(() => {
    if (!selectedFixtureId) {
      return undefined;
    }
    return output.fixtures[selectedFixtureId?.toString()];
  }, [output, selectedFixtureId]);

  interface ChannelInfo {
    fixtureName: string;
    type: string;
    overflows: boolean;
    startChannel: DraggableDmxFixture | undefined;
  }

  const channels = useMemo(() => {
    const channels: Array<Array<ChannelInfo>> = [];
    for (let i = 0; i < 512; ++i) {
      channels[i] = [];
    }

    // Map all fixtures to their channels.
    const output = getOutput(project, outputId).output.value as DmxOutput;
    for (const [id, fixture] of Object.entries(output.fixtures)) {
      if (fixture.channelOffset === -1) {
        continue;
      }

      const definition =
        project.fixtureDefinitions!.dmxFixtureDefinitions[
          fixture.fixtureDefinitionId.toString()
        ];

      const mode = definition?.modes[fixture.fixtureMode];
      if (!mode) {
        continue;
      }

      const overflows =
        fixture.channelOffset + mode.numChannels > channels.length;

      for (let c = 0; c < mode.numChannels; ++c) {
        const channel = mode.channels[c + 1];

        channels[c + fixture.channelOffset]?.push({
          fixtureName: fixture.name,
          type: channel?.type,
          overflows,
          startChannel:
            c === 0
              ? {
                  id: BigInt(id),
                  definition: fixture.fixtureDefinitionId,
                  mode: fixture.fixtureMode,
                }
              : undefined,
        });
      }
    }

    return channels;
  }, [project]);

  return (
    <>
      <div className={clsx(styles.dmxUniverse, className)}>
        {channels.map((ciArray, i) => {
          let channelDescriptions: JSX.Element;

          if (ciArray.length > 1) {
            channelDescriptions = (
              <div className={styles.collisionWarning}>
                Collision:
                {ciArray.map((ci, i) => (
                  <div key={i}>{ci.fixtureName}</div>
                ))}
              </div>
            );
          } else {
            channelDescriptions = (
              <>
                {ciArray.map((ci, i) => (
                  <div
                    key={i}
                    className={styles.channelDescription}
                    title={`${ci.fixtureName}: ${ci.type || 'unset'}${ci.overflows ? ' (fixture extends past the last channel)' : ''}`}
                  >
                    <div className={styles.fixtureName}>{ci.fixtureName}:</div>
                    <div className={styles.channelType}>
                      {ci.type || 'unset'}
                    </div>
                  </div>
                ))}
              </>
            );
          }

          const fixtureStartCi = ciArray.find((ci) => ci.startChannel);
          return (
            <VersatileElement
              key={i}
              className={clsx(styles.channel, {
                [styles.startChannel]: fixtureStartCi,
                [styles.warning]:
                  ciArray.length > 1 || ciArray.some((ci) => ci.overflows),
              })}
              id={fixtureStartCi?.startChannel?.id}
              element={fixtureStartCi?.startChannel}
              onClick={
                fixtureStartCi?.startChannel
                  ? () => {
                      setSelectedFixtureId(fixtureStartCi.startChannel!.id);
                    }
                  : undefined
              }
              onDragOver={
                fixtureStartCi == null
                  ? (f: DraggableDmxFixture) => {
                      const existingFixture = output.fixtures[String(f.id)];
                      if (existingFixture) {
                        existingFixture.channelOffset = i;
                      } else {
                        output.fixtures[String(f.id)] = create(
                          PhysicalDmxFixtureSchema,
                          {
                            name: 'New Fixture',
                            channelOffset: i,
                            fixtureDefinitionId: f.definition,
                            fixtureMode: f.mode,
                          },
                        );
                      }
                      update();
                    }
                  : undefined
              }
              onDragComplete={
                fixtureStartCi?.startChannel
                  ? () => {
                      const output = getOutput(project, outputId);
                      if (
                        output.output.case !== 'serialDmxOutput' &&
                        output.output.case !== 'sacnDmxOutput' &&
                        output.output.case !== 'artnetDmxOutput'
                      ) {
                        throw Error('Tried to edit non DMX output!');
                      }
                      const fixture =
                        output.output.value.fixtures[
                          String(fixtureStartCi.startChannel!.id)
                        ];
                      save(
                        `Move fixture ${fixture.name} to offset ${fixture.channelOffset + 1}.`,
                      );
                    }
                  : undefined
              }
            >
              <div className={styles.channelNumber}>{i + 1}</div>
              {channelDescriptions}
            </VersatileElement>
          );
        })}
      </div>
      {selectedFixture && selectedFixtureId && (
        <EditFixtureDialog
          fixture={selectedFixture}
          fixtureId={create(QualifiedFixtureIdSchema, {
            patch: project.activePatch,
            output: outputId,
            fixture: selectedFixtureId,
          })}
          close={() => setSelectedFixtureId(null)}
          onDelete={() => {
            if (selectedFixtureId == null) {
              throw new Error('SelectedFixture ID was not set!');
            }
            const output = getOutput(project, outputId).output
              .value as DmxOutput;
            const name = output.fixtures[selectedFixtureId.toString()].name;
            deleteFixture(
              project,
              create(QualifiedFixtureIdSchema, {
                patch: project.activePatch,
                output: outputId,
                fixture: selectedFixtureId,
              }),
            );
            save(`Delete fixture ${name}.`);
          }}
        />
      )}
    </>
  );
}

interface EditFixtureDialogProps {
  fixture: PhysicalDmxFixture;
  fixtureId: QualifiedFixtureId;
  close: () => void;
  onDelete: () => void;
}

function EditFixtureDialog({
  fixture,
  fixtureId,
  close,
  onDelete,
}: EditFixtureDialogProps): JSX.Element {
  const { project, save, update } = useContext(ProjectContext);

  useRenderMode(
    create(RenderModeSchema, {
      mode: {
        case: 'fixtureHighlight',
        value: {
          fixtureId: fixtureId,
        },
      },
    }),
    [fixtureId],
  );

  const definition: DmxFixtureDefinition | undefined = useMemo(
    () =>
      project.fixtureDefinitions!.dmxFixtureDefinitions[
        fixture.fixtureDefinitionId.toString()
      ],
    [project, fixture],
  );
  const mode = definition?.modes[fixture.fixtureMode];

  return (
    <Modal
      title={'Edit ' + fixture.name}
      onClose={close}
      bodyClass={styles.editor}
      footer={
        <>
          <Button icon={<BiTrash />} variant="warning" onClick={onDelete}>
            Delete fixture
          </Button>
          <Button onClick={close} variant="primary">
            Done
          </Button>
        </>
      }
    >
      <label>
        <span>Name</span>
        <TextInput
          value={fixture.name}
          onChange={(v) => {
            fixture.name = v;
            save(`Change fixture name to ${v}.`);
          }}
        />
      </label>
      <label>
        <span>
          Profile{' '}
          {!definition && (
            <Warning title="Fixture does not have profile set!" />
          )}
        </span>
        <Select
          value={definition ? fixture.fixtureDefinitionId.toString() : ''}
          onChange={(value) => {
            fixture.fixtureDefinitionId = BigInt(value);
            fixture.fixtureMode =
              Object.keys(
                project.fixtureDefinitions!.dmxFixtureDefinitions[
                  fixture.fixtureDefinitionId.toString()
                ]?.modes || {},
              )[0] ?? '';
            const definitionName =
              project.fixtureDefinitions!.dmxFixtureDefinitions[
                fixture.fixtureDefinitionId.toString()
              ].name;
            save(
              `Change fixture profile for ${fixture.name} to ${definitionName}`,
            );
          }}
          options={[
            { value: '', label: '<unset>', disabled: true },
            ...sortedEntries(
              project.fixtureDefinitions!.dmxFixtureDefinitions,
            ).map(([id, definition]) => ({
              value: id,
              label: definition.name,
            })),
          ]}
        />
      </label>
      <label>
        <span>
          Mode{' '}
          {definition && !mode && (
            <Warning title="Fixture does not have mode set!" />
          )}
        </span>
        <Select
          value={mode ? fixture.fixtureMode : ''}
          disabled={!definition}
          onChange={(value) => {
            fixture.fixtureMode = value;
            let modeName = '<unset>';
            if (fixture.fixtureMode !== '') {
              modeName =
                project.fixtureDefinitions!.dmxFixtureDefinitions[
                  fixture.fixtureDefinitionId.toString()
                ].modes[fixture.fixtureMode].name;
            }
            save(`Change fixture mode for ${fixture.name} to ${modeName}`);
          }}
          options={[
            { value: '', label: '<unset>', disabled: true },
            ...sortedEntries(definition?.modes ?? {}).map(([id, mode]) => ({
              value: id,
              label: mode.name,
            })),
          ]}
        />
      </label>
      <label>
        <span>Channel</span>
        <NumberInput
          mode="dmx_channel"
          value={fixture.channelOffset + 1}
          onChange={(v) => {
            fixture.channelOffset = v - 1;
            update();
          }}
          onFinalize={(v) => {
            fixture.channelOffset = v - 1;
            save(`Change channel offset of ${fixture.name} to ${v}.`);
          }}
        />
      </label>
      {ANGLE_CHANNELS.filter((t) =>
        Object.values(mode?.channels ?? {}).some((c) => c.type === t),
      ).map((t) => (
        <label key={t}>
          <span>{t.charAt(0).toUpperCase() + t.slice(1)} offset</span>
          <NumberInput
            mode="degree"
            value={fixture.channelOffsets[t] || 0}
            onChange={(v) => {
              fixture.channelOffsets[t] = v;
              update();
            }}
            onFinalize={(v) => {
              fixture.channelOffsets[t] = v;
              save(`Change ${t} offset of ${fixture.name} to ${v}.`);
            }}
          />
        </label>
      ))}
    </Modal>
  );
}
