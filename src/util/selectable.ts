import { KeyboardEvent } from 'react';

export function selectable(onSelect: () => void) {
  return {
    tabIndex: 0,
    onClick: () => onSelect(),
    onKeyDown: (e: KeyboardEvent) => {
      // Ignore Enter from controls nested inside the element.
      if (e.key === 'Enter' && e.target === e.currentTarget) {
        e.preventDefault();
        onSelect();
      }
    },
  };
}
