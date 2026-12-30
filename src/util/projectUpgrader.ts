/* eslint-disable @typescript-eslint/no-deprecated */
import { clone, create } from '@bufbuild/protobuf';
import { ColorPaletteSchema } from '@dmx-controller/proto/color_pb';
import { DmxFixtureDefinition_Channel_AmountMappingSchema } from '@dmx-controller/proto/dmx_pb';
import { type Project } from '@dmx-controller/proto/project_pb';
import { Scene_Tile_LoopDetailsSchema } from '@dmx-controller/proto/scene_pb';
import { SettingsSchema } from '@dmx-controller/proto/settings_pb';
import { TimecodedShow_PaletteKeyframeSchema } from '@dmx-controller/proto/timecoded_pb';
import { isColorChannel } from '../engine/channel';
import { DEFAULT_COLOR_PALETTE } from './colorUtil';

export default function upgradeProject(p: Project): void {
  // Migrate color palettes from deprecated map (field 7) to new array (field 2)
  for (const scene of Object.values(p.scenes)) {
    if (
      scene.colorPalettes.length === 0 &&
      Object.keys(scene.deprecatedColorPalettes).length > 0
    ) {
      for (const [idStr, palette] of Object.entries(
        scene.deprecatedColorPalettes,
      )) {
        const migratedPalette = clone(ColorPaletteSchema, palette);
        migratedPalette.id = BigInt(idStr);
        scene.colorPalettes.push(migratedPalette);
      }
      // Clear deprecated field after migration
      scene.deprecatedColorPalettes = {};
    }
  }

  Object.values(p.patches)
    .flatMap((p) => Object.values(p.outputs))
    .forEach((o) => {
      // Unset in older projects. Universe 0 is invalid for sACN but not Art-Net.
      if (o.output.case === 'sacnDmxOutput' && o.output.value.universe === 0) {
        o.output.value.universe = 1;
      }
    });

  // Color channels used to have no mapping and always used the full range.
  Object.values(p.fixtureDefinitions?.dmxFixtureDefinitions ?? {})
    .flatMap((d) => Object.values(d.modes))
    .flatMap((m) => Object.values(m.channels))
    .filter((c) => isColorChannel(c.type) && c.mapping.case === undefined)
    .forEach((c) => {
      c.mapping = {
        case: 'amountMapping',
        value: create(DmxFixtureDefinition_Channel_AmountMappingSchema, {
          minValue: 0,
          maxValue: 255,
        }),
      };
    });

  Object.values(p.scenes)
    .flatMap((s) => s.tileMap)
    .map((t) => t.tile)
    .forEach((t) => {
      if (t && t.timingDetails.case == undefined) {
        t.timingDetails = {
          case: 'loop',
          value: create(Scene_Tile_LoopDetailsSchema, {
            fadeIn: {
              amount: {
                case: 'beat',
                value: 0,
              },
            },
            fadeOut: {
              amount: {
                case: 'beat',
                value: 0,
              },
            },
          }),
        };
      }
    });

  if (p.settings == null) {
    p.settings = create(SettingsSchema, {});
  }
  if (p.settings.touchInterface == null) {
    p.settings.touchInterface = Boolean(window.ontouchstart);
  }
  if (p.settings.dismissedDialogs == null) {
    p.settings.dismissedDialogs = [];
  }

  for (const show of Object.values(p.shows)) {
    if (show.palettes.length === 0) {
      const palette = show.colorPalette ?? DEFAULT_COLOR_PALETTE;
      show.palettes = [
        create(TimecodedShow_PaletteKeyframeSchema, {
          t: 0n,
          colorPalette: palette,
        }),
      ];
    }
  }
}
