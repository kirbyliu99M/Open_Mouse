import { describe, expect, it } from "vitest";
import {
  handoffFromSearch,
  searchWithoutHandoff,
  withHandoff,
} from "@/client/camera/entryHandoff";

describe("entry handoff", () => {
  it("adds the source to a link and keeps its other parameters", () => {
    expect(withHandoff("https://example.com/scan/easy", "desktop")).toBe(
      "https://example.com/scan/easy?handoff=desktop",
    );
    expect(
      withHandoff("https://example.com/scan/easy?a=1&handoff=x", "in-app"),
    ).toBe("https://example.com/scan/easy?a=1&handoff=in-app");
  });

  it("returns an unparsable link unchanged", () => {
    expect(withHandoff("", "desktop")).toBe("");
    expect(withHandoff("not a url", "in-app")).toBe("not a url");
  });

  it("reads only the known sources", () => {
    expect(handoffFromSearch("?handoff=desktop")).toBe("desktop");
    expect(handoffFromSearch("?x=1&handoff=in-app")).toBe("in-app");
    expect(handoffFromSearch("?handoff=qr")).toBeNull();
    expect(handoffFromSearch("?handoff=")).toBeNull();
    expect(handoffFromSearch("")).toBeNull();
  });

  it("removes only the handoff parameter", () => {
    expect(searchWithoutHandoff("?handoff=desktop")).toBe("");
    expect(searchWithoutHandoff("?a=1&handoff=in-app&b=2")).toBe("?a=1&b=2");
    expect(searchWithoutHandoff("")).toBe("");
  });
});
