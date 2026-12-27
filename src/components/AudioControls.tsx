import { useContext } from 'react';

import { AudioInputContext } from '../contexts/AudioInputContext';
import styles from './AudioControls.module.css';
import { AudioLevels } from './AudioLevels';
import { LiveBeat } from './LiveBeat';
import { Select } from './Select';

export function AudioControls() {
  const { availableDevices, selectedDevice, select, deselect } =
    useContext(AudioInputContext);

  return (
    <>
      <Select
        className={selectedDevice ? styles.levelsButton : undefined}
        value={selectedDevice ?? ''}
        onChange={(value) => {
          if (value === '') {
            deselect();
          } else {
            select(value);
          }
        }}
        options={[
          { value: '', label: 'No Audio Input' },
          ...availableDevices.map((d) => ({ value: d.name, label: d.name })),
        ]}
        title={selectedDevice ?? 'Select Audio Source'}
      >
        {selectedDevice ? (
          <AudioLevels className={styles.audioLevels} />
        ) : (
          'Select Audio Source'
        )}
      </Select>
      <LiveBeat className={styles.beat} />
    </>
  );
}
