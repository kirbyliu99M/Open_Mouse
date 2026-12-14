/**
 * `/oauth/authorize` (spec 3.3, decisions 2026-12-13, red-team 1, 6, 7;
 * candidate, 未拍板): the pure page model and the rendered views.
 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  AUTHORIZE_PAGE_PATH,
  buildAuthorizePageModel,
  consentFields,
  safeAuthorizeReturnPath,
  type AuthorizePageInput,
} from "../../src/server/passport-mcp/oauth/authorize-page";
import { parseAuthorizeRequest } from "../../src/server/passport-mcp/oauth/authorize-params";
import {
  verifyTicket,
  requestHash,
} from "../../src/server/passport-mcp/oauth/ticket";
import {
  CONSENT_FORM_ACTION,
  ConsentView,
  MessageView,
  PRIVACY_HREF,
  SignInView,
} from "../../src/app/oauth/authorize/ConsentView";
import { en, zhTW } from "../../src/lib/copy/oauth";
import {
  CLAUDE_CLIENT,
  CLAUDE_REDIRECT,
  ISSUER,
  USER,
  authorizeQuery,
  makeConfig,
  makeRuntime,
} from "./fixtures/passport-oauth";

function input(
  overrides: Partial<AuthorizePageInput> = {},
): AuthorizePageInput {
  return {
    query: authorizeQuery(),
    config: makeConfig(),
    authConfigured: true,
    getUserId: async () => USER,
    runtime: makeRuntime(),
    ...overrides,
  };
}

describe("buildAuthorizePageModel", () => {
  it("is not-found while OAuth is off, without reading the session", async () => {
    const getUserId = vi.fn(async () => USER);
    expect(
      await buildAuthorizePageModel(input({ config: null, getUserId })),
    ).toEqual({ kind: "not-found" });
    expect(getUserId).not.toHaveBeenCalled();
  });

  it("an unknown client or a wrong redirect URI is an error view, never a redirect, and reads no session", async () => {
    const getUserId = vi.fn(async () => USER);
    const overrides: Record<string, string | null>[] = [
      { client_id: "https://evil.example/meta" },
      { redirect_uri: `${CLAUDE_REDIRECT}/` },
      { redirect_uri: "https://evil.example/cb" },
      { client_id: null },
    ];
    for (const override of overrides) {
      const model = await buildAuthorizePageModel(
        input({ query: authorizeQuery(override), getUserId }),
      );
      expect(model, JSON.stringify(override)).toEqual({ kind: "invalid-link" });
    }
    expect(getUserId).not.toHaveBeenCalled();
  });

  it("other parameter errors go back to the client with error, state and iss", async () => {
    const model = await buildAuthorizePageModel(
      input({ query: authorizeQuery({ scope: "admin" }) }),
    );
    expect(model.kind).toBe("redirect");
    const url = new URL((model as { url: string }).url);
    expect(url.origin + url.pathname).toBe(CLAUDE_REDIRECT);
    expect(url.searchParams.get("error")).toBe("invalid_scope");
    expect(url.searchParams.get("state")).toBe("st-123");
    expect(url.searchParams.get("iss")).toBe(ISSUER);
  });

  it("is unavailable when Google sign-in is not configured", async () => {
    expect(
      await buildAuthorizePageModel(input({ authConfigured: false })),
    ).toEqual({ kind: "unavailable" });
  });

  it("signed out: the sign-in view, with a return path rebuilt from validated fields only", async () => {
    const query = authorizeQuery();
    query.set("extra", "x".repeat(500));
    const model = await buildAuthorizePageModel(
      input({ query, getUserId: async () => null }),
    );
    expect(model.kind).toBe("sign-in");
    const m = model as { returnPath: string; label: string; host: string };
    expect(m.label).toBe("Claude");
    expect(m.host).toBe("claude.ai");
    expect(m.returnPath.startsWith(`${AUTHORIZE_PAGE_PATH}?`)).toBe(true);
    expect(m.returnPath).not.toContain("extra");
    const back = new URLSearchParams(m.returnPath.split("?")[1]);
    expect(back.get("state")).toBe("st-123");
    expect(back.get("client_id")).toBe(CLAUDE_CLIENT);
  });

  it("「‹ 返回 Claude」 answers the validated callback with access_denied, as 「不允許」 does", async () => {
    for (const getUserId of [async () => null, async () => USER]) {
      const model = await buildAuthorizePageModel(input({ getUserId }));
      const url = new URL((model as { backUrl: string }).backUrl);
      expect(`${url.origin}${url.pathname}`).toBe(CLAUDE_REDIRECT);
      expect(url.searchParams.get("error")).toBe("access_denied");
      expect(url.searchParams.get("state")).toBe("st-123");
      expect(url.searchParams.get("iss")).toBe(ISSUER);
      expect(url.searchParams.has("code")).toBe(false);
    }
  });

  it("a user outside the emergency allow list goes back with access_denied", async () => {
    const model = await buildAuthorizePageModel(
      input({ config: makeConfig({ PASSPORT_OAUTH_USERS: "someone-else" }) }),
    );
    expect(model.kind).toBe("redirect");
    expect(
      new URL((model as { url: string }).url).searchParams.get("error"),
    ).toBe("access_denied");
  });

  it("signed in: the consent view, with a ticket bound to this user and these exact parameters", async () => {
    const runtime = makeRuntime();
    const config = makeConfig();
    const model = await buildAuthorizePageModel(input({ runtime, config }));
    expect(model.kind).toBe("consent");
    const m = model as {
      userId: string;
      fields: readonly (readonly [string, string])[];
    };
    expect(m.userId).toBe(USER);
    const form = new URLSearchParams(m.fields.map(([k, v]) => [k, v]));
    expect([...form.keys()]).toEqual([
      "client_id",
      "redirect_uri",
      "state",
      "code_challenge",
      "code_challenge_method",
      "resource",
      "scope",
      "ticket",
    ]);
    // What the consent POST will re-parse is exactly what the ticket covers.
    form.set("response_type", "code");
    const parsed = parseAuthorizeRequest(form, config);
    expect(parsed.kind).toBe("ok");
    const req = (parsed as Extract<typeof parsed, { kind: "ok" }>).req;
    expect(
      verifyTicket(
        form.get("ticket"),
        { uid: USER, rq: requestHash(req) },
        config,
        runtime,
      ),
    ).toBe(true);
    expect(
      verifyTicket(
        form.get("ticket"),
        { uid: "other", rq: requestHash(req) },
        config,
        runtime,
      ),
    ).toBe(false);
  });

  it("canSave follows the granted scope: claude.ai's request or no scope → true, read only → false", async () => {
    const cases: [string | null, boolean][] = [
      ["passport:read passport:report offline_access", true],
      [null, true],
      ["offline_access", true],
      ["passport:read offline_access", false],
      ["passport:read", false],
    ];
    for (const [scope, canSave] of cases) {
      const model = await buildAuthorizePageModel(
        input({ query: authorizeQuery({ scope }) }),
      );
      expect(model.kind).toBe("consent");
      expect((model as { canSave: boolean }).canSave, String(scope)).toBe(
        canSave,
      );
    }
  });

  it("omits the state field when the client sent none", async () => {
    const model = await buildAuthorizePageModel(
      input({ query: authorizeQuery({ state: null }) }),
    );
    const names = (
      model as { fields: readonly (readonly [string, string])[] }
    ).fields.map(([k]) => k);
    expect(names).not.toContain("state");
  });
});

describe("safeAuthorizeReturnPath (the server actions' target)", () => {
  const config = makeConfig();
  const good = `${AUTHORIZE_PAGE_PATH}?${authorizeQuery()}`;

  it("accepts a well-formed authorize path and rebuilds it", () => {
    const out = safeAuthorizeReturnPath(`${good}&extra=1`, config);
    expect(out?.startsWith(`${AUTHORIZE_PAGE_PATH}?`)).toBe(true);
    expect(out).not.toContain("extra");
  });

  it.each([
    ["an absolute URL", `https://evil.example${good}`],
    ["a protocol-relative URL", `//evil.example${good}`],
    ["another path", `/account?${authorizeQuery()}`],
    [
      "a bad client",
      `${AUTHORIZE_PAGE_PATH}?${authorizeQuery({ client_id: "x" })}`,
    ],
    [
      "a parameter error",
      `${AUTHORIZE_PAGE_PATH}?${authorizeQuery({ scope: "admin" })}`,
    ],
    ["not a string", 42],
  ])("refuses %s", (_name, value) => {
    expect(safeAuthorizeReturnPath(value, config)).toBeNull();
  });

  it("refuses everything while OAuth is off", () => {
    expect(safeAuthorizeReturnPath(good, null)).toBeNull();
  });
});

describe("consentFields", () => {
  it("puts the ticket last and never repeats response_type", () => {
    const parsed = parseAuthorizeRequest(authorizeQuery(), makeConfig());
    const req = (parsed as Extract<typeof parsed, { kind: "ok" }>).req;
    const fields = consentFields(req, "T");
    expect(fields.at(-1)).toEqual(["ticket", "T"]);
    expect(fields.map(([k]) => k)).not.toContain("response_type");
  });
});

describe("the views", () => {
  const noop = async () => {};
  const fields = [
    ["client_id", CLAUDE_CLIENT],
    ["state", 'a"b<c>&d'],
    ["ticket", "pct1.ka.xyz"],
  ] as const;
  const backUrl = `${CLAUDE_REDIRECT}?error=access_denied&state=a%22b`;

  function consentHtml(
    copy = zhTW,
    email: string | null = "kirby.liu@example.org",
    canSave = true,
  ) {
    return renderToStaticMarkup(
      createElement(ConsentView, {
        copy,
        label: "Claude",
        host: "claude.ai",
        backUrl,
        account: { email, name: "Kirby", image: null },
        fields,
        canSave,
        switchAccountAction: noop,
      }),
    );
  }

  it("the consent form is a native POST to the same-origin decision route, with the hidden fields escaped", () => {
    const html = consentHtml();
    expect(html).toContain(`method="post"`);
    expect(html).toContain(`action="${CONSENT_FORM_ACTION}"`);
    expect(html).toContain('name="state" value="a&quot;b&lt;c&gt;&amp;d"');
    expect(html).toContain('name="ticket" value="pct1.ka.xyz"');
    expect(html).toMatch(/<button[^>]*value="allow"[^>]*name="decision"/);
    expect(html).toMatch(/<button[^>]*value="deny"[^>]*name="decision"/);
    // Both decision buttons sit inside the native form, not a server action.
    const form = html.slice(html.indexOf(`action="${CONSENT_FORM_ACTION}"`));
    expect(form.slice(0, form.indexOf("</form>"))).toContain('value="deny"');
  });

  it("shows the full e-mail, not a masked one (red-team 7)", () => {
    const html = consentHtml();
    expect(html).toContain("kirby.liu@example.org");
    expect(html).not.toContain("***");
  });

  it("falls back to the name when there is no e-mail", () => {
    expect(consentHtml(zhTW, null)).toContain("Kirby");
  });

  it("puts the anti-phishing line above 「允許」, and 「允許」 before 「不允許」 (red-team 6)", () => {
    const html = consentHtml();
    const warning = html.indexOf(zhTW.phishingWarning("Claude"));
    const allow = html.indexOf('value="allow"');
    const deny = html.indexOf('value="deny"');
    expect(warning).toBeGreaterThan(-1);
    expect(warning).toBeLessThan(allow);
    expect(allow).toBeLessThan(deny);
  });

  it("names the client from our own table with its host, and says what it cannot get", () => {
    const html = consentHtml();
    expect(html).toContain(zhTW.requester("Claude", "claude.ai"));
    for (const item of zhTW.cannotRead) expect(html).toContain(item);
    expect(html).toContain(zhTW.switchAccount);
  });

  it("follows Pencil AU-3: what Claude reads, the store promise, 「不允許」 and the policy link", () => {
    const html = consentHtml();
    expect(html).toContain("讓 Claude 讀取你的手型？");
    for (const item of zhTW.canRead) expect(html).toContain(item);
    expect(html).toContain("Palmate 不會把你的手型交給商店。");
    expect(html).toMatch(/<button[^>]*value="deny"[^>]*>不允許<\/button>/);
    expect(html).toContain(`href="${PRIVACY_HREF}"`);
    expect(html).toContain(zhTW.legalLink);
    // The back link goes to the escaped callback URL.
    expect(html).toContain(`href="${backUrl.replace(/&/g, "&amp;")}"`);
    expect(html).toContain(zhTW.backToClient("Claude"));
    expect(html).toContain(zhTW.headerLabel);
  });

  it("the consent list is not narrower than the policy: every fact the tools send is named", () => {
    const list = zhTW.canRead.join("、");
    for (const fact of [
      "滑鼠類型",
      "手長",
      "掌寬",
      "握法",
      "左右手",
      "掃描日期",
      "自己輸入",
      "哪些滑鼠合手",
    ]) {
      expect(list).toContain(fact);
    }
    expect(en.canRead).toHaveLength(zhTW.canRead.length);
    expect(en.cannotRead).toHaveLength(zhTW.cannotRead.length);
  });

  it("names what the assistant can save (report_outcome writes; fixer 2026-12-15)", () => {
    const html = consentHtml();
    expect(html).toContain(zhTW.canSaveHeading("Claude"));
    for (const item of zhTW.canSave) expect(html).toContain(item);
    const saves = zhTW.canSave.join("、");
    for (const fact of ["使用回報", "刪除", "舒適度", "長寬高", "問卷"]) {
      expect(saves).toContain(fact);
    }
    expect(en.canSave).toHaveLength(zhTW.canSave.length);
    // Between what it reads and what it never reads.
    expect(html.indexOf(zhTW.canSaveHeading("Claude"))).toBeGreaterThan(
      html.indexOf(zhTW.canRead.at(-1)!),
    );
    expect(html.indexOf(zhTW.canSaveHeading("Claude"))).toBeLessThan(
      html.indexOf(zhTW.cannotHeading),
    );
  });

  it("without passport:report the 「可以存到你的帳號」 section is not shown; the title stays", () => {
    const html = consentHtml(zhTW, "kirby.liu@example.org", false);
    expect(html).not.toContain(zhTW.canSaveHeading("Claude"));
    for (const item of zhTW.canSave) expect(html).not.toContain(item);
    expect(html).toContain(zhTW.consentTitle("Claude"));
    for (const item of zhTW.canRead) expect(html).toContain(item);
    expect(html).toContain(zhTW.cannotHeading);
    const enHtml = consentHtml(en, "kirby.liu@example.org", false);
    expect(enHtml).not.toContain(en.canSaveHeading("Claude"));
  });

  it("renders in English from the en table", () => {
    const html = consentHtml(en);
    expect(html).toContain(en.consentTitle("Claude"));
    expect(html).toContain(en.allow);
  });

  it("the sign-in view has the Google button and no consent form", () => {
    const html = renderToStaticMarkup(
      createElement(SignInView, {
        copy: zhTW,
        label: "Claude",
        backUrl,
        signInAction: noop,
      }),
    );
    expect(html).toContain(zhTW.continueWithGoogle);
    expect(html).toContain(zhTW.signInTitle);
    expect(html).toContain(zhTW.signInBody("Claude"));
    expect(html).toContain(zhTW.signInFinePrint);
    expect(html).toContain(zhTW.backToClient("Claude"));
    expect(html).toContain('src="/images/google-g.png"');
    expect(html).not.toContain('name="ticket"');
    expect(html).not.toContain(CONSENT_FORM_ACTION);
  });

  it("the message view has a title and a body only", () => {
    const html = renderToStaticMarkup(
      createElement(MessageView, { title: "T", body: "B" }),
    );
    expect(html).toContain("<h1");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("oauth-back");
  });
});

describe("the page is full-bleed", () => {
  // globals.css gives every <main> max-width 44rem and an 18vh top margin,
  // which left a black band above the page and cut the glow off at its sides
  // (Kirby's rehearsal, 2026-12-14).
  it(".oauth undoes the global <main> width and margin", () => {
    const css = readFileSync("src/app/oauth/authorize/oauth.css", "utf8");
    const rule = /\.oauth \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/max-width:\s*none;/);
    expect(rule).toMatch(/(^|\s)margin:\s*0;/);
  });
});
