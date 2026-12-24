// What the TV shows next. Pure, so it's tested without a browser.
//
// - A photo the TV hasn't shown yet goes up next, newest first: a patron whose photo was just
//   approved sees it on the TV within one slide.
// - Then the wall cycles through every approved photo in a shuffled order, with each pinned
//   photo coming round `pinnedWeight` times per cycle, spread out evenly.
// - Never the same photo twice in a row while there are others.

export interface RotationPhoto {
  id: string;
  pinned: boolean;
  approvedAt: string;
}

export interface RotationState {
  /** What's left of the current cycle. */
  queue: string[];
  /** Photos this TV has shown at least once. */
  seen: string[];
  /** The photo on screen now. */
  last: string | null;
}

export const initialRotation = (): RotationState => ({ queue: [], seen: [], last: null });

/** One cycle: each photo once, pinned ones `weight` times, copies spread across the cycle. */
export function buildCycle(photos: RotationPhoto[], weight: number, rand: () => number = Math.random): string[] {
  const copies = Math.max(1, Math.round(weight));
  const shuffle = <T>(list: T[]): T[] => {
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const pinned = shuffle(photos.filter((p) => p.pinned));
  const others = shuffle(photos.filter((p) => !p.pinned));
  const length = others.length + pinned.length * copies;
  const cells: (string | null)[] = new Array(length).fill(null);
  // Each pinned photo's copies go length/copies apart (from a random start); a taken cell moves
  // a copy on to the next free one. The other photos fill the gaps in shuffled order.
  const gap = length / copies;
  for (const p of pinned) {
    const start = rand() * gap;
    for (let k = 0; k < copies; k++) {
      let pos = Math.floor(start + k * gap) % length;
      while (cells[pos] !== null) pos = (pos + 1) % length;
      cells[pos] = p.id;
    }
  }
  let next = 0;
  for (let i = 0; i < length; i++) if (cells[i] === null) cells[i] = others[next++].id;
  // Collisions can still put two copies side by side: skip ahead past the photo just placed.
  // Only unavoidable repeats remain (one pinned photo and hardly any others).
  const left = cells as string[];
  const out: string[] = [];
  while (left.length) {
    const k = left.findIndex((id) => id !== out[out.length - 1]);
    out.push(...left.splice(k < 0 ? 0 : k, 1));
  }
  return out;
}

export function nextPhoto(
  state: RotationState,
  photos: RotationPhoto[],
  pinnedWeight: number,
  rand: () => number = Math.random,
): { id: string | null; state: RotationState } {
  if (photos.length === 0) return { id: null, state: { queue: [], seen: [], last: null } };
  const ids = new Set(photos.map((p) => p.id));
  const seen = state.seen.filter((id) => ids.has(id));
  let queue = state.queue.filter((id) => ids.has(id));
  const last = state.last && ids.has(state.last) ? state.last : null;

  const seenSet = new Set(seen);
  const fresh = photos.filter((p) => !seenSet.has(p.id)).sort((a, b) => b.approvedAt.localeCompare(a.approvedAt));
  if (fresh.length > 0) {
    const id = fresh[0].id;
    return { id, state: { queue: queue.filter((q) => q !== id), seen: [...seen, id], last: id } };
  }

  if (photos.length === 1) return { id: photos[0].id, state: { queue: [], seen, last: photos[0].id } };

  if (queue.length === 0) queue = buildCycle(photos, pinnedWeight, rand);
  // Don't repeat what's on screen at the seam between two cycles.
  if (queue[0] === last) {
    const k = queue.findIndex((id) => id !== last);
    if (k > 0) [queue[0], queue[k]] = [queue[k], queue[0]];
  }
  const [id, ...rest] = queue;
  return { id, state: { queue: rest, seen, last: id } };
}

/**
 * The slide order for a TV scene (a Roku draws it; SDK 0.36.0). Unlike nextPhoto it is one
 * fixed list, the same on every fetch while the wall doesn't change (the document's tag):
 * - newest approval first, so a TV that reads only the first 60 slides still gets the newest;
 * - each pinned photo `weight` times, its extra copies spread evenly through the list;
 * - at most `maxSlides`: pinned photos and the newest always, then a slice of the older ones
 *   that moves on with `window` (the caller passes a number that changes every few minutes);
 * - never the same photo twice in a row while there are others.
 * Returns photo ids with a copy number (0 = the photo's own place).
 */
export function sceneOrder(
  photos: RotationPhoto[],
  weight: number,
  opts: { maxSlides: number; window?: number },
): { id: string; copy: number }[] {
  const copies = Math.max(1, Math.round(weight));
  const newest = [...photos].sort((a, b) => b.approvedAt.localeCompare(a.approvedAt) || a.id.localeCompare(b.id));
  // Pinned photos first claim their slides (at most half the list), then the newest others.
  const pinned = newest.filter((p) => p.pinned).slice(0, Math.floor(opts.maxSlides / 2 / copies));
  const others = newest.filter((p) => !pinned.includes(p));
  const room = opts.maxSlides - pinned.length * copies;
  let chosen = others;
  if (others.length > room) {
    const keep = Math.ceil(room / 2);
    const older = others.slice(keep);
    const slice = room - keep;
    const start = ((opts.window ?? 0) * slice) % older.length;
    const rotated = [...older.slice(start), ...older.slice(0, start)].slice(0, slice);
    const pick = new Set([...others.slice(0, keep), ...rotated]);
    chosen = others.filter((p) => pick.has(p));
  }
  const pinSet = new Set(pinned.map((p) => p.id));
  const base = newest.filter((p) => pinSet.has(p.id) || chosen.includes(p)).map((p) => ({ id: p.id, copy: 0 }));
  const out = [...base];
  // Extra copies of each pinned photo, spread evenly through the list.
  const length = base.length + pinned.length * (copies - 1);
  pinned.forEach((p, n) => {
    for (let k = 1; k < copies; k++) {
      const at = Math.min(out.length, Math.round((k * length) / copies + n) % (out.length + 1));
      out.splice(at, 0, { id: p.id, copy: k });
    }
  });
  // Pull apart any neighbours that are the same photo.
  for (let i = 1; i < out.length; i++) {
    if (out[i].id !== out[i - 1].id) continue;
    const j = out.findIndex((s, k) => k > i && s.id !== out[i].id && out[k - 1].id !== out[i].id && out[k + 1]?.id !== out[i].id);
    if (j > 0) out.splice(i, 0, ...out.splice(j, 1));
  }
  return out;
}
