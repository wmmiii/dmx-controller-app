import { overflowGlowStyle, parseHexColor } from './colorUtil';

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
