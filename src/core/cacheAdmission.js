// Shared scheduling primitives. A paid slot must fit even on a cold cache.
export const ramp = (previous, limit = 4) => (previous ? Math.min(limit, previous * 2) : 1);
export const widthFor = (limit, workers, remaining, available, reserve) =>
  Math.min(limit, workers, remaining, Math.floor(available / reserve));
export const proves = (read, required) => Number.isSafeInteger(read) && read >= Math.max(1, required);
