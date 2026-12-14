/**
 * 「已連接的 AI 助理」 (spec 3.7, Pencil AU-6; candidate, 未拍板), rendered to
 * static markup in zh-TW, and its slot in the profile page between 我的滑鼠 and
 * 資料. The server action is replaced: this test renders, it never submits.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/app/account/assistant-actions", () => ({
  disconnectAssistant: async () => "idle",
}));

import {
  AssistantsSection,
  type AssistantsState,
} from "../../src/app/account/AssistantsSection";
import { AccountView } from "../../src/app/account/AccountView";
import { zhTW } from "../../src/lib/copy/account";

const render = (state: AssistantsState) =>
  renderToStaticMarkup(createElement(AssistantsSection, { state }));

const row = (
  family: string,
  expiresAt: string,
  label: string | null = "Claude",
  connectedAt: string | null = null,
  canReport = true,
) => ({
  family,
  label,
  expiresAt,
  connectedAt,
  canReport,
});

describe("AssistantsSection", () => {
  it("shows when it was connected (Pencil AU-6 連接時間), in Taipei time, when the family id carries it", () => {
    // 2026-12-12T17:00Z is 12/13 in Asia/Taipei.
    const html = render({
      kind: "ok",
      rows: [
        row(
          "famOne",
          "2026-12-27T20:00:00.000Z",
          "Claude",
          "2026-12-12T17:00:00.000Z",
        ),
      ],
    });
    expect(html).toContain(zhTW.assistantConnectedOn("12/13"));
    expect(zhTW.assistantConnectedOn("12/13")).toBe("12/13 連接");
    expect(html).not.toContain(zhTW.assistantActiveUntil("12/28"));
    expect(html).toContain(
      `aria-label="${zhTW.disconnectLabel("Claude", zhTW.assistantConnectedOn("12/13"))}"`,
    );
  });

  it("one connection without a connection time: icon, Claude, 有效到 date in Taipei time, one 中斷連接 for that family, no 全部", () => {
    // 2026-12-27T20:00Z is 12/28 in Asia/Taipei.
    const html = render({
      kind: "ok",
      rows: [row("famOne", "2026-12-27T20:00:00.000Z")],
    });
    expect(html).toContain(zhTW.assistantsHeading);
    expect(html).toContain("Claude");
    expect(html).toContain(zhTW.assistantActiveUntil("12/28"));
    expect(html).toContain('name="target" value="famOne"');
    expect(html).toContain(
      `aria-label="${zhTW.disconnectLabel("Claude", zhTW.assistantActiveUntil("12/28"))}"`,
    );
    expect(html).toContain(zhTW.disconnect);
    expect(html).not.toContain(zhTW.disconnectAll);
    expect(html).toContain("profile-danger");
    expect(html).toContain(zhTW.assistantsSignOutNote);
    expect(html).not.toContain(zhTW.assistantsEmpty);
  });

  it("two connections: a row each, and 全部中斷連接", () => {
    const html = render({
      kind: "ok",
      rows: [
        row("famTwo", "2027-01-05T04:00:00.000Z"),
        row("famOne", "2026-12-27T20:00:00.000Z"),
      ],
    });
    expect(html).toContain('value="famTwo"');
    expect(html).toContain('value="famOne"');
    expect(html).toContain('name="target" value="all"');
    expect(html).toContain(zhTW.disconnectAll);
  });

  it("no connection: the empty line and the sign-out note, no button", () => {
    const html = render({ kind: "ok", rows: [] });
    expect(html).toContain(zhTW.assistantsEmpty);
    expect(html).toContain(zhTW.assistantsSignOutNote);
    expect(html).not.toContain("<button");
    expect(html).not.toContain(zhTW.assistantsIntro);
  });

  it("with a connection, the Pencil AU-6 description sits under the heading", () => {
    const html = render({
      kind: "ok",
      rows: [row("famOne", "2026-12-27T20:00:00.000Z")],
    });
    expect(zhTW.assistantsIntro).toBe(
      "這些助理可以讀取你的手型和合手結果；連接時允許的話，也能在你要求時存下使用回報。中斷後就不能再讀取或存檔，已存的回報會保留。",
    );
    const intro = html.indexOf(zhTW.assistantsIntro);
    expect(intro).toBeGreaterThan(html.indexOf(zhTW.assistantsHeading));
    expect(intro).toBeLessThan(html.indexOf("<ul"));
  });

  it("a read-only connection (no passport:report) says 只能讀取 and how to reconnect; others do not", () => {
    const readOnly = render({
      kind: "ok",
      rows: [
        row(
          "famOld",
          "2026-12-27T20:00:00.000Z",
          "Claude",
          "2026-12-12T17:00:00.000Z",
          false,
        ),
        row(
          "famNew",
          "2027-01-05T04:00:00.000Z",
          "Claude",
          "2026-12-15T02:00:00.000Z",
        ),
      ],
    });
    const oldMeta = `${zhTW.assistantConnectedOn("12/13")} · ${zhTW.assistantReadOnly}`;
    expect(readOnly).toContain(oldMeta);
    expect(readOnly).toContain(
      `aria-label="${zhTW.disconnectLabel("Claude", oldMeta)}"`,
    );
    expect(readOnly).toContain(zhTW.assistantsReadOnlyNote);
    // With an old and a new row side by side, the note points at this page's
    // 中斷連接 for the old row: a disconnect inside the assistant never reaches
    // Palmate, so the old row would otherwise stay listed.
    expect(zhTW.assistantsReadOnlyNote).toContain(`「${zhTW.disconnect}」`);
    expect(readOnly).toContain('value="famOld"');
    // Only the old row is marked.
    expect(readOnly.split(zhTW.assistantReadOnly).length - 1).toBe(
      // the row's meta, its aria-label, and the note quotes the word once
      3,
    );

    const allFull = render({
      kind: "ok",
      rows: [row("famNew", "2027-01-05T04:00:00.000Z")],
    });
    expect(allFull).not.toContain(zhTW.assistantReadOnly);
    expect(allFull).not.toContain(zhTW.assistantsReadOnlyNote);
  });

  it("a failed read still offers 全部中斷連接", () => {
    const html = render({ kind: "error" });
    expect(html).toContain(zhTW.assistantsReadError);
    expect(html).toContain('value="all"');
    expect(html).toContain(zhTW.disconnectAll);
  });

  it("an unknown product falls back to the generic name", () => {
    const html = render({
      kind: "ok",
      rows: [row("famOne", "2026-12-27T20:00:00.000Z", null)],
    });
    expect(html).toContain(zhTW.assistantFallbackName);
  });
});

describe("the profile page slot", () => {
  it("draws the section between 我的滑鼠 and 資料, and nothing when not given", () => {
    const section = createElement(AssistantsSection, {
      state: { kind: "ok", rows: [] },
    });
    const withIt = renderToStaticMarkup(
      createElement(AccountView, { scans: [], assistants: section }),
    );
    const mice = withIt.indexOf(zhTW.miceHeading);
    const assistants = withIt.indexOf(zhTW.assistantsHeading);
    const data = withIt.indexOf(`>${zhTW.dataHeading}<`);
    expect(mice).toBeGreaterThan(-1);
    expect(assistants).toBeGreaterThan(mice);
    expect(data).toBeGreaterThan(assistants);

    const without = renderToStaticMarkup(
      createElement(AccountView, { scans: [] }),
    );
    expect(without).not.toContain(zhTW.assistantsHeading);
  });
});
