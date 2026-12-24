import { clone } from '@bufbuild/protobuf';
import { ColorPaletteSchema } from '@dmx-controller/proto/color_pb';
import { type ReactElement, act, createElement } from 'react';
import { type Root, createRoot } from 'react-dom/client';

import { DEFAULT_COLOR_PALETTE } from '../util/colorUtil';
import { Button, IconButton } from './Button';
import { PalettePopover } from './PalettePopover';

// The real package pulls in an ESM-only dependency that Jest can't parse.
jest.mock('@uiw/react-color', () => ({
  Wheel: () => null,
  rgbaToHsva: () => ({ h: 0, s: 0 }),
}));
jest.mock('./Button.module.css', () => ({}));
jest.mock('./ColorPicker.module.css', () => ({}));
jest.mock('./Input.module.css', () => ({}));
jest.mock('./PalettePopover.module.css', () => ({}));
jest.mock('./Popover.module.css', () => ({}));
jest.mock('./Slider.module.css', () => ({}));
jest.mock('../contexts/ProjectContext', () => ({
  ProjectContext: jest
    .requireActual<typeof import('react')>('react')
    .createContext({ numberInputMode: 0 }),
}));

describe('PalettePopover', () => {
  let container: HTMLDivElement;
  let root: Root;
  let closed: number;

  async function render(trigger: ReactElement) {
    await act(async () =>
      root.render(
        createElement(PalettePopover, {
          palette: clone(ColorPaletteSchema, DEFAULT_COLOR_PALETTE),
          onUpdate: () => {},
          onClose: () => closed++,
          header: 'Header',
          children: trigger,
        }),
      ),
    );
  }

  const press = (target: Element) =>
    act(async () => {
      for (const event of ['pointerdown', 'mousedown', 'mouseup', 'click']) {
        target.dispatchEvent(
          new MouseEvent(event, { bubbles: true, cancelable: true, detail: 1 }),
        );
      }
    });

  const popup = () => document.querySelector('[role="dialog"]');

  beforeEach(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    closed = 0;
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it.each([
    ['Button', createElement(Button, { children: 'Palette' })],
    [
      'IconButton',
      createElement(IconButton, {
        title: 'Modify palette',
        children: createElement('i'),
      }),
    ],
  ])('opens and closes from a %s', async (_, trigger) => {
    await render(trigger);
    const button = container.querySelector('button')!;
    expect(popup()).toBeNull();

    await press(button);
    expect(popup()?.textContent).toContain('Header');
    expect(closed).toBe(0);

    await press(button);
    expect(popup()).toBeNull();
    expect(closed).toBe(1);
  });
});
