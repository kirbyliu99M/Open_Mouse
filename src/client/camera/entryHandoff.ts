/**
 * The `handoff` query parameter (2026-12-10, candidate): the desktop and
 * in-app entry screens add it to the links they give, so the phone's
 * `scan_entry_shown` can say which screen it came from. Pure, so tested.
 * It carries one of two fixed words and nothing about the person or the
 * first device.
 */
import { HANDOFF_SOURCES, type HandoffSource } from "@/lib/contracts/analytics";

export const HANDOFF_PARAM = "handoff";

/** The link with `handoff=<source>` set; an unparsable URL is returned as is. */
export function withHandoff(url: string, source: HandoffSource): string {
  try {
    const u = new URL(url);
    u.searchParams.set(HANDOFF_PARAM, source);
    return u.toString();
  } catch {
    return url;
  }
}

/** The handoff source in a `location.search`, or null when absent or unknown. */
export function handoffFromSearch(search: string): HandoffSource | null {
  const value = new URLSearchParams(search).get(HANDOFF_PARAM);
  return (HANDOFF_SOURCES as readonly string[]).includes(value ?? "")
    ? (value as HandoffSource)
    : null;
}

/**
 * The same `location.search` without the `handoff` parameter (`""` when
 * nothing else is left), so a reload or a shared link does not count the
 * handoff twice.
 */
export function searchWithoutHandoff(search: string): string {
  const params = new URLSearchParams(search);
  params.delete(HANDOFF_PARAM);
  const rest = params.toString();
  return rest ? `?${rest}` : "";
}
