/** Settles when `signal` settles or after `capMs`, whichever comes first. */
export function settledWithin(signal: Promise<void>, capMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, capMs);
  });
  return Promise.race([signal, timeout]).finally(() => clearTimeout(timer));
}
