import { Effect } from '@dmx-controller/proto/effect_pb';
import { useContext } from 'react';
import {
  BiMove,
  BiPalette,
  BiSolidBinoculars,
  BiSolidBolt,
  BiSun,
} from 'react-icons/bi';
import { MdLocalFlorist, MdSpeed } from 'react-icons/md';

import { PaletteContext } from '../contexts/PaletteContext';
import { ProjectContext } from '../contexts/ProjectContext';
import IconPanTilt from '../icons/IconPanTilt';
import IconWled from '../icons/IconWled';
import { getEffectsSummary } from '../util/effectUtils';

interface EffectIconsProps {
  effects: Array<Effect['effect']['value']>;
  className?: string;
}

export function EffectIcons({ effects, className }: EffectIconsProps) {
  const { project } = useContext(ProjectContext);
  const { palette } = useContext(PaletteContext);

  const summary = getEffectsSummary(effects, project, palette);

  const icons: Set<(props: React.SVGProps<SVGSVGElement>) => React.ReactNode> =
    new Set();

  if (summary.presets.has('circleEffect')) {
    icons.add(IconPanTilt);
  }
  if (summary.presets.has('rainbowEffect') || summary.colorTypes.size > 0) {
    icons.add(BiPalette);
  }

  for (const value of summary.values) {
    switch (value) {
      case 'dimmer':
        icons.add(BiSun);
        break;
      case 'pan':
      case 'tilt':
        icons.add(IconPanTilt);
        break;
      case 'width':
      case 'height':
        icons.add(BiMove);
        break;
      case 'zoom':
        icons.add(BiSolidBinoculars);
        break;
      case 'speed':
        icons.add(MdSpeed);
        break;
      case 'strobe':
        icons.add(BiSolidBolt);
        break;
      case 'wledEffect':
        icons.add(IconWled);
        break;
      case 'patternIds':
        icons.add(MdLocalFlorist);
        break;
    }
  }

  return Array.from(icons).map((Icon, i) => (
    <Icon key={i} className={className} />
  ));
}
