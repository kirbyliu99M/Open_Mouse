/**
 * The hidden data-tester page, flow v2 (candidate 未拍板, Kirby 2026-12-08;
 * contract src/lib/contracts/tester.ts) in a real browser: code -> consent ->
 * tape (one reading each) -> the real camera in tester mode, reference chosen
 * in the camera -> result (sent); 再拍一張 goes straight back to the camera;
 * the tape can be edited and the photo switched off; a shot is given up.
 * Both tester routes are mocked (page.route: no database, no Blob store),
 * and `/api/scans` must never be called.
 *
 * Runs on the fake-camera project only (paper-edge-full.y4m), on
 * `/scan/tester/demo`: the dev-only twin of `/scan/tester` whose camera
 * answers "measured" (on A4) for a REAL captured frame (the live-measured
 * demo's pipeline), so the prepared photo is a real JPEG from the camera.
 *
 *   PLAYWRIGHT_PORT=3217 npx playwright test tester-page \
 *     --project=chromium-camera-paper-edge --workers=1
 *
 * With `TESTER_SHOTS_DIR=<folder>` it also saves phone-size screenshots of
 * each step there (for review; never into the repository).
 */
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { TESTER_CONSENT_V3 } from "../../src/lib/contracts/tester";
import { testerCopy as copy } from "../../src/lib/tester/copy";
import { inspectJpeg } from "../../src/lib/error-photo/jpeg";
import { scanTourCopy } from "../../src/lib/copy/scan-tour";
import { dismissFirstRun } from "./fixtures/first-run";

const DEMO = "/scan/tester/demo";

test.beforeEach(async ({ page }, testInfo) => {
  void page;
  test.skip(
    testInfo.project.name !== "chromium-camera-paper-edge",
    "Needs the fake-camera project (paper-edge-full.y4m).",
  );
});

test.describe.configure({ timeout: 180_000 });

/** The parts of a multipart/form-data body. */
function parseMultipart(body: Buffer, contentType: string) {
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  if (!boundary) throw new Error(`no boundary in ${contentType}`);
  const delimiter = Buffer.from(`--${boundary[1] ?? boundary[2]}`);
  const parts = new Map<string, Buffer>();
  let at = body.indexOf(delimiter);
  while (at !== -1) {
    const start = at + delimiter.length;
    if (body.subarray(start, start + 2).toString() === "--") break;
    const next = body.indexOf(delimiter, start);
    if (next === -1) break;
    const chunk = body.subarray(start + 2, next - 2);
    const headerEnd = chunk.indexOf("\r\n\r\n");
    const name = /name="([^"]+)"/.exec(
      chunk.subarray(0, headerEnd).toString(),
    )?.[1];
    if (name) parts.set(name, chunk.subarray(headerEnd + 4));
    at = next;
  }
  return parts;
}

/** Screenshots for review when TESTER_SHOTS_DIR is set. */
async function shot(page: Page, name: string) {
  const dir = process.env.TESTER_SHOTS_DIR;
  if (!dir) return;
  await page.screenshot({ path: join(dir, `${name}.png`), fullPage: true });
}

type Box = { x: number; y: number; width: number; height: number };

function overlaps(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

/** Waits for the measured sheet (confirming the frame if asked) and taps 繼續. */
async function continueFromMeasured(page: Page) {
  const confirm = page.getByTestId("paper-adjust-confirm");
  const sheet = page.locator("dialog.easyResultSheet[open]");
  await expect(confirm.or(sheet).first()).toBeVisible({ timeout: 60_000 });
  if (await confirm.isVisible()) await confirm.click();
  await expect(sheet).toBeVisible({ timeout: 20_000 });
  await sheet.getByTestId("answers-continue-button").click();
}

test("code to a sent shot; another shot straight from the result; giving up sends no photo", async ({
  page,
}) => {
  const checks: unknown[] = [];
  const shots: {
    code: string;
    record: Record<string, unknown>;
    photo?: Buffer;
  }[] = [];
  let scansCalled = 0;
  await page.route("**/api/scans**", async (route) => {
    scansCalled++;
    await route.fulfill({ status: 500, body: "{}" });
  });
  await page.route("**/api/tester/check", async (route) => {
    checks.push(route.request().postDataJSON());
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ participant: "P07" }),
    });
  });
  await page.route("**/api/tester/shots", async (route) => {
    const request = route.request();
    const parts = parseMultipart(
      request.postDataBuffer() ?? Buffer.alloc(0),
      request.headers()["content-type"] ?? "",
    );
    const record = JSON.parse(parts.get("record")?.toString() ?? "{}");
    shots.push({
      code: parts.get("code")?.toString() ?? "",
      record,
      ...(parts.has("photo") ? { photo: parts.get("photo")! } : {}),
    });
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ shotId: record.shotId }),
    });
  });

  // 1. Code.
  // The project runs as an English browser (locale en-US, playwright.config):
  // the page is zh-TW only all the same, and /en/ sends it to the bare URL.
  await page.goto(`/en${DEMO}`);
  await expect(page).toHaveURL(new RegExp(`${DEMO}$`));
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-TW");
  await expect(page.getByTestId("tester-step-code")).toBeVisible();
  await page.getByLabel(copy.code.label).fill("p07-k7q2m9");
  await shot(page, "1-code");
  await page.getByRole("button", { name: copy.code.submit }).click();
  await expect(page.getByTestId("tester-step-consent")).toBeVisible();
  expect(checks).toEqual([{ code: "P07-K7Q2M9" }]);
  await expect(page.getByText(copy.code.participant("P07"))).toBeVisible();

  // 2. Consent: three points, the rest folded, ONE checkbox gates 開始.
  const start = page.getByRole("button", { name: copy.consent.next });
  await expect(start).toBeDisabled();
  await expect(page.getByRole("checkbox")).toHaveCount(1);
  for (const point of copy.consent.points)
    await expect(page.getByText(point)).toBeVisible();
  await expect(page.getByText(copy.consent.details[0])).toBeHidden();
  await page.getByText(copy.consent.more).click();
  await expect(page.getByText(copy.consent.details[0])).toBeVisible();
  await shot(page, "2-consent");
  await page.getByRole("checkbox", { name: copy.consent.agree }).check();
  await start.click();

  // 3. Tape, step 1／3: one box per measure. An empty submit says what is
  // missing and focuses it; a swapped pair gets a hint, never a block.
  await expect(page.getByTestId("tester-step-tape")).toBeVisible();
  await expect(page.getByText(copy.stepLabel(1, 3))).toBeAttached();
  await page.getByRole("button", { name: copy.tape.next }).click();
  await expect(page.getByText(copy.tape.handRequired)).toBeVisible();
  await expect(
    page.getByRole("radio", { name: copy.tape.left, exact: true }),
  ).toBeFocused();
  await expect(page.locator("[data-field]")).toHaveCount(2);
  await page.getByRole("radio", { name: copy.tape.right, exact: true }).check();
  const length = page.getByLabel(copy.tape.handLength, { exact: true });
  const width = page.getByLabel(copy.tape.palmWidth, { exact: true });
  await expect(length).toHaveAttribute("aria-required", "true");
  await length.fill("84");
  await width.fill("188");
  await expect(page.getByText(copy.tape.swapped)).toBeVisible();
  await length.fill("188");
  await width.fill("84");
  await expect(page.getByText(copy.tape.swapped)).toHaveCount(0);
  // Errors go as their fields are fixed.
  await expect(page.getByText(copy.tape.required)).toHaveCount(0);
  await expect(page.getByText(copy.tape.handRequired)).toHaveCount(0);
  // The photo goes by default; the switch says so in words.
  const photo = page.getByRole("switch", { name: copy.tape.photo });
  await expect(photo).toBeChecked();
  await expect(page.getByText(copy.tape.photoOn)).toBeVisible();
  // No conditions are asked any more (Kirby 2026-12-08).
  await expect(page.getByLabel("手機型號")).toHaveCount(0);
  await shot(page, "3-tape");
  await page.getByRole("button", { name: copy.tape.next }).click();

  // 4. The real camera in tester mode, with no declared reference: the
  // camera's own reference control, as on /scan/easy. First visit: the
  // tour's welcome says the photo will be sent, not "stays on the phone".
  await expect(
    page.getByTestId("scan-tour").getByText(copy.scan.photoNotice),
  ).toBeVisible({ timeout: 30_000 });
  // The camera's own words are Chinese too.
  await expect(
    page.getByText(scanTourCopy("zh-TW").welcomeTitle, { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(scanTourCopy("en").welcomeTitle, { exact: true }),
  ).toHaveCount(0);
  await shot(page, "4a-tour-welcome");
  await dismissFirstRun(page);
  const giveUp = page.getByTestId("tester-give-up");
  await expect(giveUp).toHaveText(copy.scan.giveUp);
  await expect(page.locator(".manualEntry-handle")).toHaveCount(0);
  await expect(page.getByTestId("tester-reference-chip")).toHaveCount(0);
  await expect(
    page.locator('.easyBottomRow [data-tour="reference-chip"]'),
  ).toBeVisible();
  await continueFromMeasured(page);

  // 5. Result, step 3／3: sent, which shot it was, the comparison.
  await expect(page.getByTestId("tester-step-result")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: copy.result.sentTitle }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("tester-send-status")).toHaveText(
    copy.result.count(1),
  );
  const diffs = page.getByTestId("tester-diff");
  await expect(diffs).toHaveCount(2);
  // Demo pipeline: 190 / 84 mm; tape 188 / 84.
  await expect(diffs.nth(0)).toHaveText("+2.0");
  await expect(diffs.nth(1)).toHaveText("0.0");
  await shot(page, "5-result");

  expect(shots).toHaveLength(1);
  const sent = shots[0]!;
  expect(sent.code).toBe("P07-K7Q2M9");
  const r = sent.record;
  expect(r.consent).toBe(TESTER_CONSENT_V3);
  expect(r.tape).toEqual({
    hand: "right",
    handLength: { a: { first: 188 } },
    palmWidth: { a: { first: 84 } },
  });
  // This browser tells no model (Pixel 7 emulation): the kind of device only.
  expect(r).toMatchObject({
    phoneModel: "Android",
    reference: "a4",
    deliberatelyPoor: false,
    captureMode: "camera",
    gaveUp: false,
    measured: {
      handLengthMm: 190,
      palmWidthMm: 84,
      calibrationMethod: "paper-edge",
    },
  });
  expect(r).not.toHaveProperty("surface");
  expect(r).not.toHaveProperty("lighting");
  expect(r.attempts).toBeGreaterThanOrEqual(1);
  expect(r.firstTryOk).toBe(r.attempts === 1);
  // The photo: a clean JPEG of exactly the size the record states.
  expect(sent.photo).toBeDefined();
  const jpeg = inspectJpeg(new Uint8Array(sent.photo!));
  expect(jpeg.ok).toBe(true);
  if (jpeg.ok) {
    expect(jpeg.app1Segments).toBe(0);
    expect({ widthPx: jpeg.width, heightPx: jpeg.height }).toEqual(r.photo);
  }

  // The result offers the photo switch for the next shot too.
  const nextPhoto = page.getByRole("switch", { name: copy.result.nextPhoto });
  await expect(nextPhoto).toBeChecked();

  // 6. 修改捲尺數值 shows what was typed; 返回 goes back to the result and
  // drops what was typed meanwhile. The photo is switched off on the tape
  // page and stays off for the next shot.
  await page.getByTestId("tester-edit-tape").click();
  await expect(page.getByTestId("tester-step-tape")).toBeVisible();
  await expect(length).toHaveValue("188");
  await expect(width).toHaveValue("84");
  await length.fill("190");
  await page.getByRole("button", { name: copy.back }).click();
  await expect(page.getByTestId("tester-step-result")).toBeVisible();
  await page.getByTestId("tester-edit-tape").click();
  await expect(length).toHaveValue("188");
  await photo.uncheck();
  await expect(page.getByText(copy.tape.photoOff)).toBeVisible();
  await page.getByRole("button", { name: copy.tape.next }).click();

  // 7. On a 375 px phone: 這次放棄 sits in the top bar without touching the
  // hand chip or help, at least 44 px tall; giving up sends the attempts and
  // the tape, no photo and no measurement.
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(giveUp).toBeVisible({ timeout: 30_000 });
  const pill = (await giveUp.boundingBox())!;
  expect(pill.height).toBeGreaterThanOrEqual(44);
  const others = await page
    .locator(".easyScanTopRight > *")
    .evaluateAll((els) =>
      els.map((el) => {
        const b = el.getBoundingClientRect();
        return { x: b.x, y: b.y, width: b.width, height: b.height };
      }),
    );
  expect(others.length).toBeGreaterThan(0);
  for (const other of others)
    if (other.width > 0) expect(overlaps(pill, other)).toBe(false);
  await shot(page, "7-scan-375");
  // The reference is chosen in the camera: switch to Letter, then give up;
  // the record names the reference in use.
  await page.locator('.easyBottomRow [data-tour="reference-chip"]').click();
  await giveUp.click();
  await expect(page.getByTestId("tester-step-giveUp")).toBeVisible();
  await expect(page.getByText(copy.giveUp.body)).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "8-give-up");
  await page.getByTestId("tester-give-up-confirm").click();
  await expect(
    page.getByRole("heading", { name: copy.result.gaveUpTitle }),
  ).toBeVisible();
  await expect(page.getByTestId("tester-send-status")).toHaveText(
    copy.result.gaveUpLead,
  );
  await shot(page, "9-give-up-sent");
  expect(shots).toHaveLength(2);
  const gaveUp = shots[1]!;
  expect(gaveUp.photo).toBeUndefined();
  expect(gaveUp.record).toMatchObject({
    gaveUp: true,
    reference: "letter",
    tape: r.tape,
  });
  expect(gaveUp.record.measured).toBeUndefined();
  expect(gaveUp.record.shotId).not.toBe(r.shotId);

  // The result's switch shows the choice made on the tape page.
  await expect(nextPhoto).not.toBeChecked();
  await expect(page.getByText(copy.tape.photoOff)).toBeVisible();

  // 8. 再拍一張 from a result goes straight back to the camera: no tape page.
  await page.getByTestId("tester-next").click();
  await expect(giveUp).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("tester-step-tape")).toHaveCount(0);
  expect(scansCalled).toBe(0);
});

test("open mode: no code step; the browser's anonymous id is kept, shown, and sent", async ({
  page,
}) => {
  const sent: { code: string; record: Record<string, unknown> }[] = [];
  await page.route("**/api/scans**", (route) =>
    route.fulfill({ status: 500, body: "{}" }),
  );
  await page.route("**/api/tester/check", (route) =>
    route.fulfill({ status: 500, body: "{}" }),
  );
  await page.route("**/api/tester/shots", async (route) => {
    const request = route.request();
    const parts = parseMultipart(
      request.postDataBuffer() ?? Buffer.alloc(0),
      request.headers()["content-type"] ?? "",
    );
    const record = JSON.parse(parts.get("record")?.toString() ?? "{}");
    sent.push({ code: parts.get("code")?.toString() ?? "", record });
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ shotId: record.shotId }),
    });
  });

  // A browser that tells its phone model (Chromium on Android does).
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgentData", {
      configurable: true,
      value: {
        getHighEntropyValues: () => Promise.resolve({ model: "SM-S9280" }),
      },
    });
  });
  await page.goto(`${DEMO}?open=1`);
  await expect(page.getByTestId("tester-step-consent")).toBeVisible();
  await expect(
    page.getByRole("button", { name: copy.consent.reenterCode }),
  ).toHaveCount(0);
  const line = page.getByTestId("tester-participant");
  await expect(line).toContainText("要求刪除資料時需要它");
  const id = /W[A-HJ-NP-Z2-9]{8}/.exec((await line.textContent()) ?? "")?.[0];
  expect(id).toBeTruthy();
  await shot(page, "open-1-consent");

  // A later visit in the same browser keeps the same id.
  await page.reload();
  await expect(line).toContainText(id!);

  await page.getByRole("checkbox", { name: copy.consent.agree }).check();
  await page.getByRole("button", { name: copy.consent.next }).click();
  await expect(page.getByTestId("tester-step-tape")).toBeVisible();
  await page.getByRole("radio", { name: copy.tape.right, exact: true }).check();
  await page.getByLabel(copy.tape.handLength, { exact: true }).fill("188");
  await page.getByLabel(copy.tape.palmWidth, { exact: true }).fill("84");
  await page.getByRole("button", { name: copy.tape.next }).click();
  await dismissFirstRun(page);
  await continueFromMeasured(page);
  await expect(
    page.getByRole("heading", { name: copy.result.sentTitle }),
  ).toBeVisible({ timeout: 30_000 });
  expect(sent.map((s) => s.code)).toEqual([id]);
  // The model the browser told is recorded; nothing was asked.
  expect(sent[0]!.record.phoneModel).toBe("SM-S9280");
});
