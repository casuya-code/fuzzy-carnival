/** Generic list-reordering helpers shared by drag-and-drop lists. */

/** Move one item to a new position without mutating the input. */
export function moveItem<T>(items: T[], from: number, to: number): T[] {
  if (
    from === to ||
    from < 0 ||
    to < 0 ||
    from >= items.length ||
    to >= items.length
  ) {
    return items;
  }
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/** Reorder by explicit indexes. Invalid permutations leave the list unchanged. */
export function reorderItems<T>(items: T[], order: number[]): T[] {
  const valid =
    order.length === items.length &&
    new Set(order).size === items.length &&
    order.every((i) => Number.isInteger(i) && i >= 0 && i < items.length);
  return valid ? order.map((i) => items[i]) : items;
}
