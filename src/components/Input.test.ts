import { act, createElement } from 'react';
import { type Root, createRoot } from 'react-dom/client';

import { NumberInput } from './Input';

jest.mock('./Input.module.css', () => ({}));
jest.mock('../contexts/ProjectContext', () => ({
  ProjectContext: jest
    .requireActual<typeof import('react')>('react')
    .createContext({ numberInputMode: 0 }),
}));

const PAST_DEBOUNCE_MS = 1000;

describe('NumberInput', () => {
  let container: HTMLDivElement;
  let root: Root;
  let stored: number;
  let saved: number[];

  // Mirrors callers that apply the value in onChange and only save in onFinalize.
  function render() {
    act(() =>
      root.render(
        createElement(NumberInput, {
          mode: 'dmx',
          value: stored,
          onChange: (v) => (stored = v),
          onFinalize: () => saved.push(stored),
        }),
      ),
    );
  }

  const input = () => container.querySelector('input')!;

  function type(text: string) {
    act(() => {
      input().focus();
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )!.set!.call(input(), text);
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  const press = (code: string) =>
    act(() => {
      input().dispatchEvent(
        new KeyboardEvent('keydown', { code, bubbles: true }),
      );
    });

  const blur = () => act(() => input().blur());
  const waitForPreview = () =>
    act(() => {
      jest.advanceTimersByTime(PAST_DEBOUNCE_MS);
    });

  beforeEach(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    jest.useFakeTimers();
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    stored = 0;
    saved = [];
    render();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    jest.useRealTimers();
  });

  it('saves a value committed before the debounce fires', () => {
    type('85');
    blur();
    expect(saved).toEqual([85]);
  });

  it('keeps typed text when an earlier preview comes back', () => {
    type('8');
    waitForPreview();
    type('85');
    render();
    expect(input().value).toBe('85');
    blur();
    expect(saved).toEqual([85]);
  });

  it.each(['', '999'])('reverts invalid input %p without saving', (invalid) => {
    type('9');
    waitForPreview();
    render();
    type(invalid);
    blur();
    expect(stored).toBe(0);
    expect(input().value).toBe('0');
    expect(saved).toEqual([]);
  });

  it('reverts on Escape', () => {
    type('85');
    press('Escape');
    expect(input().value).toBe('0');
    expect(saved).toEqual([]);
  });

  it('previews arrow steps immediately and saves once on blur', () => {
    press('ArrowUp');
    type('16');
    expect(stored).toBe(16);
    press('ArrowUp');
    type('32');
    expect(stored).toBe(32);
    expect(saved).toEqual([]);
    blur();
    expect(saved).toEqual([32]);
  });

  it('waits for typing to finish after an arrow step', () => {
    press('ArrowUp');
    type('16');
    press('Digit8');
    type('8');
    expect(stored).toBe(16);
    waitForPreview();
    expect(stored).toBe(8);
  });

  it('reverts the preview of an unset value on Escape', () => {
    const previews: number[] = [];
    act(() =>
      root.render(
        createElement(NumberInput, {
          mode: 'dmx',
          value: undefined,
          unsetValue: 5,
          onChange: (v) => previews.push(v),
          onFinalize: (v) => saved.push(v),
        }),
      ),
    );
    press('ArrowUp');
    type('16');
    press('Escape');
    expect(previews).toEqual([16, 5]);
    expect(input().value).toBe('');
    expect(saved).toEqual([]);
  });
});
