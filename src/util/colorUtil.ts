import { create } from '@bufbuild/protobuf';
import {
  type Color,
  type ColorPalette,
  ColorPaletteSchema,
  ColorSchema,
  PaletteColor,
} from '@dmx-controller/proto/color_pb';
import { FixtureState } from '@dmx-controller/proto/effect_pb';
import { rgbaToHsva } from '@uiw/react-color';
import ColorConverter from 'cie-rgb-color-converter';

export const DEFAULT_COLOR_PALETTE = create(ColorPaletteSchema, {
  name: 'Unset palette',
  primary: {
    color: {
      red: 1,
      green: 0,
      blue: 1,
    },
  },
  secondary: {
    color: {
      red: 0,
      green: 1,
      blue: 1,
    },
  },
  tertiary: {
    color: {
      red: 1,
      green: 1,
      blue: 0,
    },
  },
}) as ColorPalette;

export function colorToHex(color: Color) {
  return rgbwToHex(color.red, color.green, color.blue, color.white ?? 0);
}

export function rgbwToHex(r: number, g: number, b: number, w: number) {
  r = Math.floor(Math.min((r + w) * 255, 255));
  g = Math.floor(Math.min((g + w) * 255, 255));
  b = Math.floor(Math.min((b + w) * 255, 255));
  return '#' + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
}

/** Styles for an element with rgb channels values that may overflow. */
export function overflowGlowStyle(red: number, green: number, blue: number) {
  const channels = [red, green, blue];
  const base = channels.map((c) => Math.min(c, 255));
  const overflow = channels.map((c) => Math.max(c - 255, 0));
  return {
    background: `rgb(${base.join(', ')})`,
    boxShadow: `0 0 8px rgb(${overflow.join(', ')})`,
  };
}

/** Parses RGB hex in short or long form, discarding any alpha digits. */
export function parseHexColor(text: string) {
  const digits = /^\s*#?([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})\s*$/i.exec(
    text,
  )?.[1];
  if (digits == null) {
    return null;
  }
  // Support #FFF as well as #FFFFFF formats
  const width = digits.length <= 4 ? 1 : 2;
  const [red, green, blue] = [0, 1, 2].map((i) => {
    const channel = digits.slice(i * width, (i + 1) * width);
    return parseInt(width === 1 ? channel + channel : channel, 16) / 255;
  });
  return { red, green, blue };
}

export function comparePalettes(a: ColorPalette, b: ColorPalette): number {
  for (const key of ['primary', 'secondary', 'tertiary'] as const) {
    const [aHue, bHue] = [a, b].map((palette) => {
      const color = palette[key]?.color;
      if (!color) {
        return 360;
      }
      const { red: r, green: g, blue: b } = color;
      const { h, s } = rgbaToHsva({ r, g, b, a: 1 });

      return s === 0 ? 360 : Math.round(h) % 360;
    });
    if (aHue !== bHue) {
      return aHue - bHue;
    }
  }
  return 0;
}

export function cieToColor(x: number, y: number, bri: number) {
  const color = ColorConverter.xyBriToRgb(x, y, bri);
  return create(ColorSchema, {
    red: color.r / 255,
    green: color.g / 255,
    blue: color.b / 255,
  }) as Color;
}

export function complexColorToHex(
  complexColor: FixtureState['lightColor'],
  palette: ColorPalette,
) {
  let color: Color | null = null;

  if (complexColor.case === 'color') {
    color = complexColor.value;
  } else if (complexColor.case === 'paletteColor') {
    if (complexColor.value === PaletteColor.PALETTE_PRIMARY) {
      color = palette.primary?.color || null;
    } else if (complexColor.value === PaletteColor.PALETTE_SECONDARY) {
      color = palette.secondary?.color || null;
    } else if (complexColor.value === PaletteColor.PALETTE_TERTIARY) {
      color = palette.tertiary?.color || null;
    } else if (complexColor.value === PaletteColor.PALETTE_WHITE) {
      color = create(ColorSchema, { red: 0, green: 0, blue: 0, white: 1 });
    } else if (complexColor.value === PaletteColor.PALETTE_BLACK) {
      color = create(ColorSchema, { red: 0, green: 0, blue: 0, white: 0 });
    }
  }

  if (color == null) {
    return null;
  }

  return rgbwToHex(color.red, color.green, color.blue, color.white || 0);
}
