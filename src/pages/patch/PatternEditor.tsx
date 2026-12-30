import { clone, create } from '@bufbuild/protobuf';
import {
  DmxFixtureDefinition,
  DmxFixtureDefinition_Mode,
  DmxFixtureDefinition_Pattern,
  DmxFixtureDefinition_PatternSchema,
  DmxFixtureDefinition_Pattern_ChannelsSchema,
} from '@dmx-controller/proto/dmx_pb';
import clsx from 'clsx';
import { Dispatch, SetStateAction, useContext, useState } from 'react';
import { BiPlus, BiTrash } from 'react-icons/bi';

import { Button, IconButton } from '../../components/Button';
import { NumberInput, TextInput } from '../../components/Input';
import { Modal } from '../../components/Modal';
import { Select } from '../../components/Select';
import { ProjectContext } from '../../contexts/ProjectContext';
import { randomUint64 } from '../../util/numberUtils';
import { sortedEntries } from '../../util/sortUtils';

import styles from './PatternEditor.module.css';

interface PatternEditorProps {
  definition: DmxFixtureDefinition;
  modeId: string;
  setModeId: (modeId: string) => void;
  testIndex: number;
  setTestIndex: (index: number) => void;
  setTestValues: Dispatch<SetStateAction<number[]>>;
  onClose: () => void;
}

export function PatternEditor({
  definition,
  modeId: testModeId,
  setModeId,
  testIndex,
  setTestIndex,
  setTestValues,
  onClose,
}: PatternEditorProps) {
  const { save } = useContext(ProjectContext);
  const [addedPatternId, setAddedPatternId] = useState<string | null>(null);
  // New patterns are copied from the selected one.
  const [selectedPatternId, setSelectedPatternId] = useState<string | null>(
    null,
  );

  const selectPattern = (patternId: string) => {
    setSelectedPatternId(patternId);

    const mode = definition.modes[testModeId];
    const patternValues =
      definition.patterns[patternId].modeChannels[testModeId]?.channelValues;
    setTestValues((testValues) =>
      Array.from({ length: mode.numChannels }, (_, i) => {
        const channel = mode.channels[i + 1];
        return channel?.mapping.case === 'patternMapping'
          ? (patternValues?.[i + 1] ?? channel.defaultValue)
          : (testValues[i] ?? 0);
      }),
    );
  };

  return (
    <Modal
      title={`Edit Gobos/Patterns for ${definition.name}`}
      onClose={onClose}
      className={styles.patternEditorWrapper}
      bodyClass={styles.patternEditor}
      footer={
        <Button onClick={onClose} variant="primary">
          Done
        </Button>
      }
    >
      <div className={styles.patternToolbar}>
        <label>
          Test fixture index
          <NumberInput
            mode="dmx_channel"
            value={testIndex + 1}
            onFinalize={(v) => setTestIndex(v - 1)}
          />
        </label>
        <label>
          Test fixture mode
          <Select
            value={testModeId}
            onChange={setModeId}
            options={sortedEntries(definition.modes).map(([value, mode]) => ({
              value,
              label: mode.name,
            }))}
          />
        </label>
      </div>
      <div className={styles.patterns}>
        <div className={styles.patternHeader}>
          <span>Name</span>
          <span>Fixture Mode</span>
          <span>Channels</span>
        </div>
        {sortedEntries(definition.patterns).map(([patternId, pattern]) => (
          <div
            key={patternId}
            className={clsx(styles.pattern, {
              [styles.selected]: patternId === selectedPatternId,
            })}
            onFocus={(e) => {
              if (e.target instanceof HTMLInputElement) {
                selectPattern(patternId);
              }
            }}
          >
            <div className={styles.patternName}>
              <TextInput
                title="Pattern name"
                autoFocus={patternId === addedPatternId}
                value={pattern.name}
                onChange={(name) => {
                  pattern.name = name;
                  save(`Change pattern name to ${name}.`);
                }}
              />
              <IconButton
                title={`Delete ${pattern.name}`}
                variant="warning"
                onClick={() => {
                  delete definition.patterns[patternId];
                  save(`Delete pattern ${pattern.name}.`);
                }}
              >
                <BiTrash />
              </IconButton>
            </div>
            {sortedEntries(definition.modes).map(([modeId, mode]) => (
              <PatternModeCells
                key={modeId}
                pattern={pattern}
                modeId={modeId}
                mode={mode}
                setTestValues={
                  modeId === testModeId ? setTestValues : undefined
                }
                onReset={() => selectPattern(patternId)}
              />
            ))}
          </div>
        ))}
        <Button
          className={styles.addPattern}
          icon={<BiPlus />}
          onClick={() => {
            const selectedPattern =
              selectedPatternId && definition.patterns[selectedPatternId];
            const pattern = selectedPattern
              ? clone(DmxFixtureDefinition_PatternSchema, selectedPattern)
              : create(DmxFixtureDefinition_PatternSchema);
            pattern.name = 'New Pattern';
            const patternId = randomUint64().toString();
            definition.patterns[patternId] = pattern;
            setAddedPatternId(patternId);
            save(`Add pattern to ${definition.name}.`);
          }}
        >
          Add pattern
        </Button>
      </div>
    </Modal>
  );
}

interface PatternModeCellsProps {
  pattern: DmxFixtureDefinition_Pattern;
  modeId: string;
  mode: DmxFixtureDefinition_Mode;
  setTestValues?: Dispatch<SetStateAction<number[]>>;
  onReset: () => void;
}

function PatternModeCells({
  pattern,
  modeId,
  mode,
  setTestValues,
  onReset,
}: PatternModeCellsProps) {
  const { save } = useContext(ProjectContext);

  const values = pattern.modeChannels[modeId]?.channelValues;
  const patternChannels = Object.entries(mode.channels)
    .map(([index, channel]) => ({ index: Number(index), channel }))
    .filter(
      ({ index, channel }) =>
        channel.mapping.case === 'patternMapping' && index <= mode.numChannels,
    );

  return (
    <>
      <span
        className={clsx(styles.patternModeName, {
          [styles.noPatternChannels]: patternChannels.length === 0,
        })}
      >
        {mode.name}
      </span>
      <div className={styles.patternChannels}>
        {patternChannels.length === 0 && (
          <span className={styles.noPatternChannels}>No pattern channels</span>
        )}
        {patternChannels.map(({ index, channel }) => (
          <label key={index}>
            {index}
            <NumberInput
              mode="fine_dmx"
              title={`${pattern.name} value for channel ${index} of ${mode.name}.`}
              value={values?.[index]}
              unsetValue={channel.defaultValue}
              onChange={
                setTestValues &&
                ((v) =>
                  setTestValues((testValues) =>
                    testValues.map((value, i) => (i === index - 1 ? v : value)),
                  ))
              }
              onFinalize={(v) => {
                // Setting one channel sets them all, so none are left unset.
                const channelValues = {
                  ...Object.fromEntries(
                    patternChannels.map(({ index, channel }) => [
                      index,
                      channel.defaultValue,
                    ]),
                  ),
                  ...pattern.modeChannels[modeId]?.channelValues,
                  [index]: v,
                };
                pattern.modeChannels[modeId] = create(
                  DmxFixtureDefinition_Pattern_ChannelsSchema,
                  { channelValues },
                );
                save(
                  `Set channel ${index} of pattern ${pattern.name} to ${v} for ${mode.name}.`,
                );
              }}
            />
          </label>
        ))}
      </div>
      {values && (
        <IconButton
          title={`Reset ${pattern.name} for ${mode.name}`}
          variant="warning"
          onClick={() => {
            delete pattern.modeChannels[modeId];
            onReset();
            save(`Reset pattern ${pattern.name} for ${mode.name}.`);
          }}
        >
          <BiTrash />
        </IconButton>
      )}
    </>
  );
}
