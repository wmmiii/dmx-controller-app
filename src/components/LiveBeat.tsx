import { JSX, useContext, useEffect, useRef } from 'react';
import { BiPulse } from 'react-icons/bi';

import { BeatContext } from '../contexts/BeatContext';
import { ProjectContext } from '../contexts/ProjectContext';
import { listenToTick } from '../util/time';
import { getBeatTSync } from '../wasm/engine';

import clsx from 'clsx';
import { useShortcuts } from '../contexts/ShortcutContext';
import { NumberInput } from './Input';
import styles from './LiveBeat.module.css';

interface LiveBeatProps {
  className?: string;
}

export function LiveBeat({ className }: LiveBeatProps): JSX.Element {
  const { project } = useContext(ProjectContext);
  const { setBpm, addBeatSample, sampling } = useContext(BeatContext);
  const indicatorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return listenToTick(() => {
      const beatT = getBeatTSync(project);
      if (!indicatorRef.current || beatT === null) {
        return;
      }
      indicatorRef.current.style.opacity = String(1 - (beatT % 1));
    });
  }, [indicatorRef, project]);

  useShortcuts(
    [
      {
        shortcut: {
          key: 'Space',
        },
        action: () => addBeatSample(),
        description: 'Sample beat.',
      },
    ],
    [addBeatSample],
  );

  return (
    <div className={clsx(styles.liveBeat, className)}>
      <div
        ref={indicatorRef}
        className={clsx(styles.beatIndicator, { [styles.sampling]: sampling })}
      >
        <BiPulse size={24} />
      </div>

      <NumberInput
        mode="bpm"
        value={60_000 / (project.liveBeat!.lengthMs || NaN)}
        onFinalize={setBpm}
      />
    </div>
  );
}
