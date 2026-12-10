/**
 * The team's own browsers send no product events (2026-12-10, candidate), so
 * the funnel counts visitors only. Opening any page once with `?internal=1`
 * marks this browser (localStorage, this site only); `?internal=0` clears the
 * mark. Nothing is sent about it: a marked browser simply sends nothing, to
 * PostHog or GA4, as the tester page does (track.ts).
 */
export const INTERNAL_STORAGE_KEY = "openmouse.analytics.internal";
export const INTERNAL_PARAM = "internal";

/** What the page's query asks for: mark, clear, or leave the mark as it is. */
export function internalRequest(search: string): "mark" | "clear" | null {
  const value = new URLSearchParams(search).get(INTERNAL_PARAM);
  if (value === "1") return "mark";
  if (value === "0") return "clear";
  return null;
}

export interface InternalStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * Applies the query's request to the storage and returns whether this
 * browser is marked. A storage that throws (private mode, blocked) counts as
 * not marked: the visit is tracked as anyone's.
 */
export function resolveInternal(
  search: string,
  storage: InternalStorage | null,
): boolean {
  const request = internalRequest(search);
  if (!storage) return request === "mark";
  try {
    if (request === "mark") storage.setItem(INTERNAL_STORAGE_KEY, "1");
    if (request === "clear") storage.removeItem(INTERNAL_STORAGE_KEY);
    return storage.getItem(INTERNAL_STORAGE_KEY) === "1";
  } catch {
    return request === "mark";
  }
}

let cached: boolean | null = null;

/** Whether this browser is marked, read once per page load. */
export function internalVisitor(): boolean {
  if (cached !== null) return cached;
  if (typeof window === "undefined") return false;
  let storage: InternalStorage | null = null;
  try {
    storage = window.localStorage;
  } catch {
    storage = null;
  }
  cached = resolveInternal(window.location.search, storage);
  return cached;
}
