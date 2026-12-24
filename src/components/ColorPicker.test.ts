import { create } from '@bufbuild/protobuf';
import { type Color, ColorSchema } from '@dmx-controller/proto/color_pb';
import { act, createElement, useState } from 'react';
import { type Root, createRoot } from 'react-dom/client';

import { ColorPicker } from './ColorPicker';
import { Popover } from './Popover';

// The real package pulls in an ESM-only dependency that Jest can't parse.
jest.mock('@uiw/react-color', () => ({
  Wheel: () => null,
  rgbaToHsva: () => ({ h: 0, s: 0 }),
}));
jest.mock('./ColorPicker.module.css', () => ({}));
jest.mock('./Input.module.css', () => ({}));
jest.mock('./Popover.module.css', () => ({}));
jest.mock('./Slider.module.css', () => ({}));
jest.mock('../contexts/ProjectContext', () => ({
  ProjectContext: jest
    .requireActual<typeof import('react')>('react')
    .createContext({ numberInputMode: 0 }),
}));

describe('ColorPicker in a popover', () => {
  let container: HTMLDivElement;
  let root: Root;
  let color: Color;
  let finalized: Color[];
  let savedOnClose: Array<[number, number, number, number | undefined]>;

  function Harness() {
    const [open, setOpen] = useState(true);
    const [, rerender] = useState(0);
    const apply = (newColor: Color) => {
      Object.assign(color, newColor);
      rerender((n) => n + 1);
    };
    return createElement(Popover, {
      open,
      onOpenChange: (open) => {
        if (!open) {
          savedOnClose.push([color.red, color.green, color.blue, color.white]);
        }
        setOpen(open);
      },
      popover: createElement(ColorPicker, {
        color,
        onChange: apply,
        onFinalize: (newColor) => {
          finalized.push(newColor);
          apply(newColor);
        },
      }),
      children: createElement('button'),
    });
  }

  const field = (title: string) =>
    document.querySelector<HTMLInputElement>(`input[title="${title}"]`)!;

  function type(input: HTMLInputElement, text: string) {
    act(() => {
      input.focus();
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )!.set!.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  const press = (target: Element, key: string) =>
    act(() => {
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key, code: key, bubbles: true }),
      );
    });

  beforeEach(async () => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    color = create(ColorSchema, { red: 1, green: 0, blue: 0, white: 0.5 });
    savedOnClose = [];
    finalized = [];
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    await act(async () => root.render(createElement(Harness)));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('shows RGB without folding in white', () => {
    expect(field('Hex').value).toBe('#ff0000');
    expect(
      ['Red', 'Green', 'Blue', 'White'].map((t) => field(t).value),
    ).toEqual(['255', '0', '0', '128']);
  });

  it('rounds hex the same way as the channel inputs', async () => {
    color.green = 0.5;
    await act(async () => root.render(createElement(Harness)));
    expect(field('Green').value).toBe('128');
    expect(field('Hex').value).toBe('#ff8000');
  });

  it('resets white when a hex value is committed', () => {
    type(field('Hex'), '#00ff0080');
    press(field('Hex'), 'Enter');
    expect(color).toMatchObject({ red: 0, green: 1, blue: 0, white: 0 });
    act(() => field('Hex').blur());
    expect(finalized).toMatchObject([{ red: 0, green: 1, blue: 0, white: 0 }]);
  });

  it('leaves white alone when editing RGB', () => {
    type(field('Green'), '255');
    act(() => field('Green').blur());
    expect(color).toMatchObject({ red: 1, green: 1, blue: 0, white: 0.5 });
    expect(finalized).toMatchObject([
      { red: 1, green: 1, blue: 0, white: 0.5 },
    ]);
  });

  it.each(['Hex', 'Green'])('reverts %s on Escape without closing', (label) => {
    const original = field(label).value;
    type(field(label), '12');
    press(field(label), 'Escape');
    expect(field(label).value).toBe(original);
    expect(savedOnClose).toEqual([]);
  });

  it('ignores invalid hex', () => {
    type(field('Hex'), 'nope');
    act(() => field('Hex').blur());
    expect(field('Hex').value).toBe('#ff0000');
    expect(finalized).toEqual([]);
  });

  it('commits a pending edit before the popover saves on close', () => {
    type(field('Hex'), '0000ff');
    act(() => {
      for (const event of ['pointerdown', 'mousedown', 'mouseup', 'click']) {
        document.body.dispatchEvent(new MouseEvent(event, { bubbles: true }));
      }
    });
    expect(savedOnClose).toEqual([[0, 0, 1, 0]]);
  });
});
