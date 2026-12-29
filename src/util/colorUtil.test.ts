import { create } from '@bufbuild/protobuf';
import { ColorPaletteSchema } from '@dmx-controller/proto/color_pb';

import { comparePalettes, overflowGlowStyle, parseHexColor } from './colorUtil';

describe('parseHexColor', () => {
  it.each(['#FF8000', 'ff8000', ' #ff8000 ', '#ff800040'])(
    'parses %p, ignoring alpha',
    (text) => {
      expect(parseHexColor(text)).toEqual({
        red: 1,
        green: 128 / 255,
        blue: 0,
      });
    },
  );

  it.each(['#f80', 'f804'])('expands short form %p', (text) => {
    expect(parseHexColor(text)).toEqual({ red: 1, green: 136 / 255, blue: 0 });
  });

  it.each(['', '#', 'ff', 'ff800', 'ff80000', 'gg8000'])(
    'rejects %p',
    (text) => {
      expect(parseHexColor(text)).toBeNull();
    },
  );
});

describe('overflowGlowStyle', () => {
  it('moves anything over 255 into the glow', () => {
    expect(overflowGlowStyle(319, 192, 64)).toEqual({
      background: 'rgb(255, 192, 64)',
      boxShadow: '0 0 8px rgb(64, 0, 0)',
    });
  });
});

describe('comparePalettes', () => {
  const palette = (primary: string, secondary = '#f00', tertiary = '#f00') =>
    create(ColorPaletteSchema, {
      primary: { color: parseHexColor(primary)! },
      secondary: { color: parseHexColor(secondary)! },
      tertiary: { color: parseHexColor(tertiary)! },
    });

  it('orders by primary hue, with colorless primaries last', () => {
    const sorted = ['#f00', '#ff0', '#0f0', '#0ff', '#00f', '#f0f', '#fff'].map(
      (hex) => palette(hex),
    );
    expect([...sorted].reverse().sort(comparePalettes)).toEqual(sorted);
  });

  it('falls through to the next color only when hues match', () => {
    expect(
      comparePalettes(palette('#f00', '#00f'), palette('#800', '#0f0')),
    ).toBeGreaterThan(0);
    expect(
      comparePalettes(
        palette('#f00', '#0f0', '#0f0'),
        palette('#f00', '#0f0', '#00f'),
      ),
    ).toBeLessThan(0);
    expect(
      comparePalettes(palette('#f00', '#00f'), palette('#0f0', '#f00')),
    ).toBeLessThan(0);
  });

  it('treats palettes with the same hues as equal', () => {
    expect(comparePalettes(palette('#f00'), palette('#800'))).toBe(0);
  });
});
