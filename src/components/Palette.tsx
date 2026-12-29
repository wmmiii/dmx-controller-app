import type { ColorPalette } from '@dmx-controller/proto/color_pb';
import { InputBinding } from '@dmx-controller/proto/controller_pb';
import clsx from 'clsx';
import { useContext } from 'react';
import { BiCog, BiTrash } from 'react-icons/bi';

import { ProjectContext } from '../contexts/ProjectContext';
import { colorToHex } from '../util/colorUtil';
import { selectable } from '../util/selectable';

import { BindingContext } from '../external_controller/externalController';
import { Button, IconButton } from './Button';
import { ControllerConnection } from './ControllerConnection';
import { EditableText, TextInput } from './Input';
import styles from './Palette.module.css';
import { PalettePopover } from './PalettePopover';

interface PaletteSwatchProps {
  palette: ColorPalette;
  active: boolean;
  edit: boolean;
  onClick: () => void;
  onDelete: () => void;
  className?: string;
  binding?: {
    action: InputBinding;
    context: BindingContext;
  };
}

export function PaletteSwatch({
  palette,
  active,
  edit,
  onClick,
  onDelete,
  className,
  binding,
}: PaletteSwatchProps) {
  const { save, update } = useContext(ProjectContext);

  if (
    palette.primary?.color == null ||
    palette.secondary?.color == null ||
    palette.tertiary?.color == null
  ) {
    throw new Error('Palette color not set!');
  }

  const background = `linear-gradient(60deg, ${colorToHex(palette.primary!.color)} 20%, ${colorToHex(palette.secondary!.color)}, ${colorToHex(palette.tertiary!.color)} 80%)`;

  return (
    <div
      className={clsx(
        className,
        { [styles.active]: active },
        styles.paletteSwatch,
      )}
      {...selectable(onClick)}
      title={palette.name}
    >
      {edit && (
        <PalettePopover
          palette={palette}
          onUpdate={update}
          onClose={() => save(`Edit color palette ${palette.name}.`)}
          side="left"
          header={
            <>
              <Button icon={<BiTrash />} variant="warning" onClick={onDelete}>
                Delete palette
              </Button>
              <TextInput
                title="Name"
                value={palette.name}
                onChange={(v) => {
                  palette.name = v;
                  update();
                }}
              />
              {binding && (
                <ControllerConnection
                  title="Switch to color palette"
                  context={binding.context}
                  action={binding.action}
                />
              )}
            </>
          }
        >
          <IconButton className={styles.edit} title="Modify palette">
            <BiCog />
          </IconButton>
        </PalettePopover>
      )}
      <div className={styles.details}>
        <EditableText
          value={palette.name}
          onChange={(newName) => {
            palette.name = newName;
            save(`Update palette name to ${newName}.`);
          }}
        />
        <div className={styles.swatchColors} style={{ background }}></div>
      </div>
    </div>
  );
}
