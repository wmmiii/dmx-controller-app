import { create } from '@bufbuild/protobuf';
import { ColorSchema } from '@dmx-controller/proto/color_pb';
import {
  DmxFixtureDefinition_Channel_ColorWheelMapping,
  DmxFixtureDefinition_Mode,
} from '@dmx-controller/proto/dmx_pb';
import {
  ArtnetDmxOutput,
  SacnDmxOutput,
  SerialDmxOutput,
} from '@dmx-controller/proto/output_pb';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { BiError } from 'react-icons/bi';

import { ProjectContext } from '../contexts/ProjectContext';
import { ChannelTypes } from '../engine/channel';
import {
  RenderError,
  subscribeToDmxRender,
  subscribeToRenderErrors,
} from '../engine/renderRouter';
import { overflowGlowStyle } from '../util/colorUtil';
import { getOutput } from '../util/projectUtils';

import styles from './Visualizer.module.css';

interface FixtureDetails {
  id: number;
  name: string;
  offset: number;
  rIndex: number | undefined;
  gIndex: number | undefined;
  bIndex: number | undefined;
  wIndex: number | undefined;
  wheelIndex: number | undefined;
  dimmerIndex: number | undefined;
  mode: DmxFixtureDefinition_Mode;
}

interface DmxUniverseVisualizerProps {
  dmxOutputId: bigint;
}

export function DmxUniverseVisualizer({
  dmxOutputId,
}: DmxUniverseVisualizerProps) {
  const { project } = useContext(ProjectContext);
  const fpsRef = useRef<HTMLLIElement>(null);
  const [error, setError] = useState<RenderError | null>(null);

  const dmxOutput = getOutput(project, dmxOutputId).output.value as
    SerialDmxOutput | SacnDmxOutput | ArtnetDmxOutput;

  const fixtureMapping: (FixtureDetails | undefined)[] = useMemo(() => {
    if (dmxOutput.fixtures == null) {
      return [];
    }

    return Object.values(dmxOutput.fixtures)
      .sort((a, b) => a.channelOffset - b.channelOffset)
      .map((f, i) => {
        if (f.channelOffset === -1) {
          return undefined;
        }

        const definition =
          project.fixtureDefinitions?.dmxFixtureDefinitions[
            f.fixtureDefinitionId.toString()
          ];
        // Can happen if the definition is unset.
        if (definition == null) {
          return undefined;
        }

        const mode = definition.modes[f.fixtureMode];
        if (mode == null) {
          return undefined;
        }

        const getChannel = (type: ChannelTypes): number | undefined => {
          try {
            const entry = Object.entries(mode.channels).find(
              ([_, e]) => e.type === type,
            );
            if (entry == null) {
              return undefined;
            }
            return parseInt(entry[0]) + f.channelOffset - 1;
          } catch {
            return undefined;
          }
        };

        const colorWheelIndex = Object.entries(mode.channels).find(
          ([_, c]) => c.type === 'color_wheel',
        );

        return {
          id: i,
          name: f.name,
          offset: f.channelOffset,
          rIndex: getChannel('red'),
          gIndex: getChannel('green'),
          bIndex: getChannel('blue'),
          wIndex: getChannel('white'),
          wheelIndex: colorWheelIndex
            ? parseInt(colorWheelIndex[0]) + f.channelOffset - 1
            : undefined,
          dimmerIndex: getChannel('dimmer'),
          mode: mode,
        };
      });
  }, [project]);

  useEffect(() => {
    return subscribeToDmxRender(dmxOutputId, (_, fps) => {
      if (fpsRef.current) {
        fpsRef.current.innerText = String(fps);
      }
      setError(null);
    });
  }, [dmxOutputId, fpsRef]);

  useEffect(() => {
    return subscribeToRenderErrors(dmxOutputId, (err) => {
      setError(err);
    });
  }, [dmxOutputId]);

  return (
    <div className={styles.wrapper}>
      <ol className={styles.visualizer}>
        {fixtureMapping.map((f, i) => (
          <FixtureDot key={i} dmxOutputId={dmxOutputId} f={f} />
        ))}
        <li
          className={styles.warning}
          style={{ display: error ? undefined : 'none' }}
          title={error?.message}
        >
          <BiError />
        </li>
        <li
          ref={fpsRef}
          className={styles.fps}
          style={{ display: error ? 'none' : undefined }}
          title="frames per second"
        ></li>
      </ol>
    </div>
  );
}

interface FixtureDotProps {
  dmxOutputId: bigint;
  f: FixtureDetails | undefined;
}

function FixtureDot({ dmxOutputId, f }: FixtureDotProps) {
  const fixtureRef = useRef<HTMLLIElement>(null);

  useEffect(() => {
    return subscribeToDmxRender(dmxOutputId, (universe, _) => {
      if (!f || !fixtureRef.current) {
        return;
      }

      const getValue = (index: number | undefined) => {
        if (index === undefined || index === -1) {
          return 0;
        } else {
          return universe[index];
        }
      };

      // Undoes the channel's min/max mapping to get its intensity from 0 to 1.
      const getAmount = (index: number | undefined) => {
        if (index === undefined) {
          return 0;
        }
        const mapping = f.mode.channels[index - f.offset + 1]?.mapping;
        const { minValue, maxValue } =
          mapping?.case === 'amountMapping'
            ? mapping.value
            : { minValue: 0, maxValue: 255 };
        return minValue === maxValue
          ? 0
          : (getValue(index) - minValue) / (maxValue - minValue);
      };

      let red = 0;
      let green = 0;
      let blue = 0;
      if (f.rIndex != null) {
        const white = getAmount(f.wIndex);
        red = (getAmount(f.rIndex) + white) * 255;
        green = (getAmount(f.gIndex) + white) * 255;
        blue = (getAmount(f.bIndex) + white) * 255;
      } else if (f.wheelIndex != null) {
        const wheelSlot = getValue(f.wheelIndex);
        const mapping = f.mode.channels[f.wheelIndex - f.offset + 1].mapping
          .value as DmxFixtureDefinition_Channel_ColorWheelMapping;
        const color =
          mapping.colors.find((c) => c.value === wheelSlot)?.color ||
          create(ColorSchema, {});
        red = color.red * 255;
        green = color.green * 255;
        blue = color.blue * 255;
      }

      if (f.dimmerIndex != null) {
        const dimmer = getAmount(f.dimmerIndex);
        red *= dimmer;
        green *= dimmer;
        blue *= dimmer;
      }

      Object.assign(
        fixtureRef.current.style,
        overflowGlowStyle(red, green, blue),
      );
    });
  }, [f, fixtureRef]);

  // Can happen if fixture definition is unset.
  if (f == null) {
    return (
      <li
        className={styles.visualizerDot}
        title={'Unknown'}
        style={{
          backgroundColor: '#000',
          boxShadow: '0 0 8px #000',
        }}
      ></li>
    );
  }

  return (
    <li
      ref={fixtureRef}
      className={styles.visualizerDot}
      title={f.name}
      style={{
        backgroundColor: '#000',
        boxShadow: '0 0 8px #000',
      }}
    ></li>
  );
}
