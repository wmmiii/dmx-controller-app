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
    act(() => {
      input().dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }),
      );
    });
    expect(input().value).toBe('0');
    expect(saved).toEqual([]);
  });
});
