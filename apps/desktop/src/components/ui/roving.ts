import type { KeyboardEvent } from 'react';

/**
 * Arrow-key movement for a row of options with a single tab stop. Left and
 * right follow the writing direction; Home and End jump to the ends.
 */
export function moveWithArrows<T extends string>(
  event: KeyboardEvent<HTMLElement>,
  options: readonly T[],
  current: T,
  onSelect: (option: T) => void,
): void {
  const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
  const index = options.indexOf(current);
  let next: number;

  switch (event.key) {
    case 'ArrowRight':
      next = index + (rtl ? -1 : 1);
      break;
    case 'ArrowLeft':
      next = index + (rtl ? 1 : -1);
      break;
    case 'Home':
      next = 0;
      break;
    case 'End':
      next = options.length - 1;
      break;
    default:
      return;
  }

  event.preventDefault();
  const target = (next + options.length) % options.length;
  onSelect(options[target]);
  event.currentTarget.querySelectorAll<HTMLElement>('[data-roving]')[target]?.focus();
}
