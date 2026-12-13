import { expect, test, type APIRequestContext } from "@playwright/test";
import { en, zhTW } from "../../src/lib/copy/site-meta";
import { SITE_NAME, SITE_URL } from "../../src/lib/site";

/**
 * Brand icons and share-preview metadata (Palmate). The image routes come from
 * Next's file convention in src/app/, which puts a content hash in the href, so
 * the hrefs are read from the page rather than written here. The og and twitter
 * image URLs must be absolute. `npm run dev` swaps `metadataBase` for the local
 * origin, so only a production build (`next build` + `next start`) puts
 * SITE_URL in them: run with BRAND_EXPECT_SITE_URL=1 against one to check that.
 * The image request goes to the local server on the same path either way.
 */
const EXPECT_SITE_URL = process.env.BRAND_EXPECT_SITE_URL === "1";

/** The page description, which both share cards repeat. */
const DESCRIPTION = en.description;

/** An absolute URL, and under SITE_URL when checking a production build. */
function expectAbsolute(url: string | null, label: string) {
  expect(url, label).toBeTruthy();
  expect(url!, label).toMatch(/^https?:\/\/[^/]+\//);
  if (EXPECT_SITE_URL)
    expect(url!.startsWith(`${SITE_URL}/`), label).toBe(true);
}

/**
 * Reads one <meta> value by attribute name (`property` or `name`). Not scoped
 * to <head>: Next streams metadata for a browser user agent, so the tags can
 * land in <body> (crawlers get them in <head>).
 */
async function metaContent(
  page: import("@playwright/test").Page,
  attr: "property" | "name",
  key: string,
): Promise<string | null> {
  return page.locator(`meta[${attr}="${key}"]`).first().getAttribute("content");
}

async function expectImage(
  request: APIRequestContext,
  pathAndQuery: string,
  contentType: RegExp,
) {
  const res = await request.get(pathAndQuery);
  expect(res.status(), pathAndQuery).toBe(200);
  expect(res.headers()["content-type"], pathAndQuery).toMatch(contentType);
  expect((await res.body()).length, pathAndQuery).toBeGreaterThan(0);
}

function localPath(href: string): string {
  const url = new URL(href, SITE_URL);
  return url.pathname + url.search;
}

test.describe("brand icons and share preview", () => {
  test("head links the icons, and each one is served as an image", async ({
    page,
    request,
  }) => {
    await page.goto("/");

    // Wait for the first icon link, then read them all.
    const iconLinks = page.locator('head link[rel="icon"]');
    await expect(iconLinks.first()).toHaveAttribute("href", /./);
    const iconHrefs = await iconLinks.evaluateAll((els) =>
      els.map((el) => el.getAttribute("href") ?? ""),
    );
    expect(iconHrefs.some((h) => h.includes("favicon.ico"))).toBe(true);
    // icon.png too: a path with "icon" in it that is not the favicon.
    expect(
      iconHrefs.some((h) => h.includes("icon") && !h.includes("favicon")),
    ).toBe(true);
    for (const href of iconHrefs) {
      await expectImage(request, localPath(href), /^image\//);
    }

    const apple = await page
      .locator('head link[rel="apple-touch-icon"]')
      .first()
      .getAttribute("href");
    expect(apple).toBeTruthy();
    await expectImage(request, localPath(apple!), /^image\/png/);

    // The bare /favicon.ico path browsers request on their own.
    await expectImage(
      request,
      "/favicon.ico",
      /^image\/(x-icon|vnd\.microsoft\.icon)/,
    );
  });

  test("head carries the Open Graph and Twitter card tags", async ({
    page,
    request,
  }) => {
    await page.goto("/");

    // The home page's share title is its own <title> (SEO foundation,
    // 2026-10-28); the site name stays in og:site_name.
    expect(await metaContent(page, "property", "og:title")).toBe(en.homeTitle);
    expect(await metaContent(page, "property", "og:site_name")).toBe(SITE_NAME);
    expect(await metaContent(page, "property", "og:type")).toBe("website");

    const ogImage = await metaContent(page, "property", "og:image");
    expectAbsolute(ogImage, "og:image");
    await expectImage(request, localPath(ogImage!), /^image\/png/);

    expect(await metaContent(page, "name", "twitter:card")).toBe(
      "summary_large_image",
    );
    expect(await metaContent(page, "name", "twitter:title")).toBe(en.homeTitle);

    // Both cards say the same sentence as the page description.
    await expect(
      page.locator('meta[name="description"]').first(),
    ).toHaveAttribute("content", DESCRIPTION);
    await expect(
      page.locator('meta[property="og:description"]').first(),
    ).toHaveAttribute("content", DESCRIPTION);
    await expect(
      page.locator('meta[name="twitter:description"]').first(),
    ).toHaveAttribute("content", DESCRIPTION);

    const twitterImage = await metaContent(page, "name", "twitter:image");
    expectAbsolute(twitterImage, "twitter:image");
    await expectImage(request, localPath(twitterImage!), /^image\/png/);
  });

  // A crawler's language comes from its Accept-Language: none at all is the
  // default (zh-TW), en-US is English. Each case uses a fresh request context,
  // so no header comes from the page's locale.
  for (const { name, acceptLanguage, description, homeTitle } of [
    {
      name: "no Accept-Language (zh-TW)",
      acceptLanguage: null,
      description: zhTW.description,
      homeTitle: zhTW.homeTitle,
    },
    {
      name: "Accept-Language: en-US",
      acceptLanguage: "en-US",
      description: en.description,
      homeTitle: en.homeTitle,
    },
  ]) {
    test(`a link-preview crawler gets the share tags inside <head>, ${name}`, async ({
      playwright,
      baseURL,
    }) => {
      const api = await playwright.request.newContext({ baseURL });
      try {
        const res = await api.get("/", {
          headers: {
            "user-agent": "facebookexternalhit/1.1",
            ...(acceptLanguage ? { "accept-language": acceptLanguage } : {}),
          },
        });
        expect(res.status()).toBe(200);
        const html = await res.text();
        const head = html.slice(html.indexOf("<head"), html.indexOf("</head>"));
        expect(head).toContain(`property="og:title" content="${homeTitle}"`);
        expect(head).toContain(
          `property="og:site_name" content="${SITE_NAME}"`,
        );
        expect(head).toMatch(
          /property="og:image" content="https?:\/\/[^"]+\/opengraph-image\.png/,
        );
        expect(head).toContain(
          'name="twitter:card" content="summary_large_image"',
        );
        expect(head).toContain(`name="description" content="${description}"`);
        expect(head).toContain(
          `property="og:description" content="${description}"`,
        );
        expect(head).toContain(
          `name="twitter:description" content="${description}"`,
        );
        if (EXPECT_SITE_URL) {
          expect(head).toContain(`content="${SITE_URL}/opengraph-image.png`);
        }
        expect(head).toContain('rel="apple-touch-icon"');
        expect(head).toContain('name="robots" content="index, follow"');
      } finally {
        await api.dispose();
      }
    });
  }

  test("the home page is indexable and names its canonical address", async ({
    page,
  }) => {
    await page.goto("/");
    const robots = await metaContent(page, "name", "robots");
    expect(robots ?? "").not.toContain("noindex");
    await expect(page.locator('head link[rel="canonical"]')).toHaveAttribute(
      "href",
      SITE_URL,
    );
  });

  test("the account page stays noindex", async ({ page }) => {
    // The first request compiles the page under `next dev`.
    test.setTimeout(120_000);
    await page.goto("/account", { timeout: 90_000 });
    expect(await metaContent(page, "name", "robots")).toContain("noindex");
  });
});
