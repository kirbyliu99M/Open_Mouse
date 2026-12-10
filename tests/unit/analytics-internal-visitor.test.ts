import { describe, expect, it } from "vitest";
import {
  INTERNAL_STORAGE_KEY,
  internalRequest,
  resolveInternal,
  type InternalStorage,
} from "@/client/analytics/internalVisitor";

function memory(initial: Record<string, string> = {}): InternalStorage & {
  data: Record<string, string>;
} {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => data[k] ?? null,
    setItem: (k, v) => {
      data[k] = v;
    },
    removeItem: (k) => {
      delete data[k];
    },
  };
}

describe("internal visitor", () => {
  it("reads only 1 and 0", () => {
    expect(internalRequest("?internal=1")).toBe("mark");
    expect(internalRequest("?a=b&internal=0")).toBe("clear");
    expect(internalRequest("?internal=yes")).toBeNull();
    expect(internalRequest("")).toBeNull();
  });

  it("marks, keeps, and clears the browser", () => {
    const s = memory();
    expect(resolveInternal("", s)).toBe(false);
    expect(resolveInternal("?internal=1", s)).toBe(true);
    expect(s.data[INTERNAL_STORAGE_KEY]).toBe("1");
    expect(resolveInternal("", s)).toBe(true);
    expect(resolveInternal("?internal=0", s)).toBe(false);
    expect(s.data[INTERNAL_STORAGE_KEY]).toBeUndefined();
  });

  it("without storage, only the query counts", () => {
    expect(resolveInternal("?internal=1", null)).toBe(true);
    expect(resolveInternal("", null)).toBe(false);
  });

  it("a throwing storage counts as not marked", () => {
    const broken: InternalStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(resolveInternal("", broken)).toBe(false);
    expect(resolveInternal("?internal=1", broken)).toBe(true);
  });
});

describe("track in a marked browser", () => {
  it("sends nothing to either destination", async () => {
    const { createTrack } = await import("@/client/analytics/track");
    const sent: string[] = [];
    const mirrored: string[] = [];
    const deps = {
      enabled: () => true,
      send: (n: string) => void sent.push(n),
      mirror: (n: string) => void mirrored.push(n),
    };
    createTrack({ ...deps, internal: () => true })("$pageview", {});
    expect(sent).toEqual([]);
    expect(mirrored).toEqual([]);
    createTrack({ ...deps, internal: () => false })("$pageview", {});
    expect(sent).toEqual(["$pageview"]);
    expect(mirrored).toEqual(["$pageview"]);
  });
});
