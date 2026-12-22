/** Resolves on the next macrotask, after React had the chance to draw. */
export function nextFrame(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
