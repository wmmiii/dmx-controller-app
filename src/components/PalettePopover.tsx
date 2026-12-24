import type { Color, ColorPalette } from '@dmx-controller/proto/color_pb';
import { ReactElement, ReactNode, useState } from 'react';

import { colorToHex } from '../util/colorUtil';

import { ColorPicker } from './ColorPicker';
import styles from './PalettePopover.module.css';
import { Popover } from './Popover';

interface PalettePopoverProps {
  palette: ColorPalette;
  onUpdate: () => void;
  onClose?: () => void;
  header?: ReactNode;
  side?: Parameters<typeof Popover>[0]['side'];
  /** The trigger that opens the popover. */
  children: ReactElement;
}

export function PalettePopover({
  palette,
  onUpdate,
  onClose,
  header,
  side,
  children,
}: PalettePopoverProps) {
  const [open, setOpen] = useState(false);

  const primary = palette.primary?.color;
  const secondary = palette.secondary?.color;
  const tertiary = palette.tertiary?.color;
  if (primary == null || secondary == null || tertiary == null) {
    throw new Error('Palette color not set!');
  }

  return (
    <Popover
      open={open}
      onOpenChange={(open) => {
        if (!open) {
          onClose?.();
        }
        setOpen(open);
      }}
      side={side}
      popover={
        <div className={styles.content}>
          {header && <div className={styles.header}>{header}</div>}
          <div className={styles.colors}>
            <PaletteColorPicker
              title="Primary"
              color={primary}
              onUpdate={onUpdate}
            />
            <PaletteColorPicker
              title="Secondary"
              color={secondary}
              onUpdate={onUpdate}
            />
            <PaletteColorPicker
              title="Tertiary"
              color={tertiary}
              onUpdate={onUpdate}
            />
            <div className={styles.blend}>
              <BlendGradient className={styles.primary} color={primary} />
              <BlendGradient className={styles.secondary} color={secondary} />
              <BlendGradient className={styles.tertiary} color={tertiary} />
            </div>
          </div>
        </div>
      }
    >
      {children}
    </Popover>
  );
}

interface PaletteColorPickerProps {
  title: string;
  color: Color;
  onUpdate: () => void;
}

function PaletteColorPicker({
  title,
  color,
  onUpdate,
}: PaletteColorPickerProps) {
  const applyColor = (newColor: Color) => {
    Object.assign(color, newColor);
    onUpdate();
  };

  return (
    <div>
      <h3>{title}</h3>
      <ColorPicker
        color={color}
        onChange={applyColor}
        onFinalize={applyColor}
      />
    </div>
  );
}

interface BlendGradientProps {
  className: string;
  color: Color;
}

function BlendGradient({ className, color }: BlendGradientProps) {
  return (
    <div
      className={className}
      style={{
        background: `radial-gradient(circle closest-side, ${colorToHex(color)} 10%, transparent 100%)`,
      }}
    ></div>
  );
}
