import { type Scene_Tile } from '@dmx-controller/proto/scene_pb';
import { useCallback, useContext, useEffect, useRef } from 'react';

import { PaletteContext } from '../contexts/PaletteContext';
import { ProjectContext } from '../contexts/ProjectContext';
import { toggleTile } from '../system_interfaces/project';
import { getEffectsSummary } from '../util/effectUtils';
import { tileActiveAmount } from '../util/tile';
import { listenToTick } from '../util/time';

import { EffectIcons } from './effect';
import styles from './Tile.module.css';
import { VersatileElement } from './VersatileElement';

const RAINBOW_COLORS = ['#f00', '#ff0', '#0f0', '#0ff', '#00f', '#f0f'];

interface TileProps {
  tileId: bigint;
  tile: Scene_Tile;
  onSelect: () => void;
  x: number;
  y: number;
  priority: number;
}

export function Tile({ tileId, tile, onSelect, x, y, priority }: TileProps) {
  const { project, save } = useContext(ProjectContext);
  const { palette } = useContext(PaletteContext);
  const activeRef = useRef<HTMLDivElement>(null);

  const toggle = useCallback(() => {
    toggleTile(project.activeScene, tileId);
  }, [project.activeScene, tileId]);

  useEffect(() => {
    return listenToTick((t) => {
      if (!activeRef.current) {
        return;
      }
      const amount = tileActiveAmount(tile, project.liveBeat, t);
      activeRef.current.style.top = `${(1 - amount) * 100}%`;
    });
  }, [tile, project, activeRef]);

  const effects = tile.targetedEffects.map((t) => t.effect?.effect.value);
  const summary = getEffectsSummary(effects, project, palette);

  const colors = summary.presets.has('rainbowEffect')
    ? RAINBOW_COLORS
    : Array.from(summary.colors);
  const background =
    colors.length === 0
      ? undefined
      : `conic-gradient(from -30deg, ${[...colors, colors[0]].join(', ')})`;

  return (
    <VersatileElement
      className={styles.tile}
      id={tileId}
      style={{
        gridColumnStart: x + 1,
        gridColumnEnd: x + 2,
        gridRowStart: y + 1,
        gridRowEnd: y + 2,
        background,
      }}
      onClick={toggle}
      onPress={onSelect}
      element={tileId}
      onDragComplete={() => save(`Move ${tile.name} tile.`)}
    >
      {!project.settings?.touchInterface && (
        <div
          className={styles.settingsTriangle}
          onClick={(e) => {
            onSelect();
            e.stopPropagation();
          }}
          onPointerDown={(e) => e.stopPropagation()}
        ></div>
      )}
      <div className={styles.title}>{tile.name}</div>
      {priority != 0 && <div className={styles.priority}>{priority}</div>}
      <div className={styles.icons}>
        <EffectIcons effects={effects} className={styles.icon} />
      </div>
      <div className={styles.activeGage}>
        <div ref={activeRef}></div>
      </div>
    </VersatileElement>
  );
}
