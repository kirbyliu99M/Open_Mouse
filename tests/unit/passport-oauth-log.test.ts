/**
 * Log redaction for the hand-passport OAuth flow (spec 3.10; candidate,
 * 未拍板): the OAuth field names are redacted by name, and a sealed token is
 * redacted wherever it appears in text. A bare `code` field keeps working for
 * Postgres error codes (analysis.cache_failed).
 */
import { describe, expect, it } from "vitest";
import { formatLogLine, scrubString } from "../../src/server/log";

const line = (fields: Record<string, unknown>) =>
  JSON.parse(formatLogLine("info", "test.event", fields)) as Record<
    string,
    unknown
  >;

const SEALED = "pco1.ka.AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIj";

describe("OAuth fields are redacted by name", () => {
  it.each([
    "code_verifier",
    "codeVerifier",
    "verifier",
    "code_challenge",
    "challenge",
    "ticket",
    "state",
    "client_id",
    "clientId",
    "refresh_token",
    "access_token",
    "authorization_code",
    "authCode",
  ])("%s", (key) => {
    // A PKCE verifier can be split by `.` and `~` into pieces shorter than the
    // long-token pattern: the name must catch it.
    const value = "dBjft.JeZ4~CVP-mB92K27";
    const out = line({ [key]: value });
    expect(out[key]).toBe("[redacted]");
    expect(formatLogLine("info", "e", { [key]: value })).not.toContain("JeZ4");
  });

  it("keeps a bare `code` (Postgres error codes) readable", () => {
    expect(line({ code: "23502" }).code).toBe("23502");
  });
});

describe("sealed OAuth tokens are redacted in any text", () => {
  it.each(["pco1", "pat1", "prt1", "pct1", "pcl1"])("%s", (type) => {
    const token = SEALED.replace("pco1", type);
    const out = scrubString(`redeem failed for ${token} at step 3`);
    expect(out).not.toContain(token.split(".")[2]!.slice(0, 12));
    expect(out).toContain("[redacted-token]");
  });

  it("catches a code under a field that is not redacted by name", () => {
    expect(JSON.stringify(line({ code: SEALED }))).not.toContain("AAECAwQF");
  });
});
