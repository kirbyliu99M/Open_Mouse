/**
 * 「使用回報」 on 我的檔案 (report_outcome storage; candidate, 未拍板
 * 2026-12-15): the section rendered to static markup in zh-TW, its slot after
 * 已連接的 AI 助理, the page's read (`readOutcomesState`) and the owner-only
 * delete (`deleteOwnOutcome`). The server action is replaced: this test
 * renders, it never submits.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/app/account/outcome-actions", () => ({
  deleteOutcome: async () => "idle",
}));

import { AccountView } from "../../src/app/account/AccountView";
import {
  OutcomesSection,
  outcomeMeta,
} from "../../src/app/account/OutcomesSection";
import { en, zhTW } from "../../src/lib/copy/account";
import {
  deleteOwnOutcome,
  readOutcomesState,
  type OutcomesState,
} from "../../src/server/passport-mcp/outcome-account";

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";

const render = (state: OutcomesState) =>
  renderToStaticMarkup(createElement(OutcomesSection, { state }));

const row = (over: Partial<OutcomesStateRow> = {}): OutcomesStateRow => ({
  id: ID_A,
  mouseName: "Logitech G703 Lightspeed",
  outcome: "kept",
  comfort: 4,
  grip: "claw",
  note: null,
  // 2026-12-14T17:00Z is 12/15 in Asia/Taipei.
  createdAt: "2026-12-14T17:00:00.000Z",
  ...over,
});
type OutcomesStateRow = Extract<OutcomesState, { kind: "ok" }>["rows"][number];

describe("OutcomesSection", () => {
  it("one row: mouse name, outcome, comfort, grip and Taipei date, and a delete button for that row", () => {
    const html = render({ kind: "ok", rows: [row()] });
    const meta = "留著・舒適度 4/5・抓握・12/15";
    expect(html).toContain(zhTW.outcomesHeading);
    expect(html).toContain(zhTW.outcomesIntro);
    expect(html).toContain("Logitech G703 Lightspeed");
    expect(html).toContain(meta);
    expect(html).toContain(`name="id" value="${ID_A}"`);
    expect(html).toContain(
      `aria-label="${zhTW.deleteOutcomeLabel("Logitech G703 Lightspeed", meta)}"`,
    );
    expect(html).toContain(zhTW.deleteOutcome);
    expect(html).toContain("profile-danger");
  });

  it("a row each, and the parts a report lacks are left out of its line", () => {
    const html = render({
      kind: "ok",
      rows: [
        row(),
        row({
          id: ID_B,
          mouseName: "Razer DeathAdder V3",
          outcome: "did_not_buy",
          comfort: null,
          grip: null,
        }),
      ],
    });
    expect(html).toContain(`value="${ID_A}"`);
    expect(html).toContain(`value="${ID_B}"`);
    expect(html).toContain("沒買・12/15");
  });

  it("the person's own note is shown back as escaped text (fixer, 2026-12-15)", () => {
    const html = render({
      kind: "ok",
      rows: [row({ note: "側邊<b>有點滑</b>" })],
    });
    expect(html).toContain("profile-outcome-note");
    expect(html).toContain("側邊&lt;b&gt;有點滑&lt;/b&gt;");
    expect(html).not.toContain("<b>");
    expect(render({ kind: "ok", rows: [row()] })).not.toContain(
      "profile-outcome-note",
    );
  });

  it("a read error says so and draws no rows", () => {
    const html = render({ kind: "error" });
    expect(html).toContain(zhTW.outcomesReadError);
    expect(html).not.toContain('name="id"');
  });

  it("outcomeMeta in English uses a middle dot and the English words", () => {
    expect(
      outcomeMeta(
        {
          outcome: "returned",
          comfort: 2,
          grip: "palm",
          createdAt: row().createdAt,
        },
        en,
        "en",
      ),
    ).toBe("Returned · Comfort 2/5 · Palm · Dec 15");
  });

  it("every outcome has a word in both languages", () => {
    for (const copy of [zhTW, en]) {
      expect(Object.keys(copy.outcomeLabels).sort()).toEqual([
        "deciding",
        "did_not_buy",
        "kept",
        "returned",
      ]);
    }
  });

  it("sits right after 已連接的 AI 助理 and before 資料; absent when not given", () => {
    const html = renderToStaticMarkup(
      createElement(AccountView, {
        scans: [],
        assistants: createElement("section", null, zhTW.assistantsHeading),
        outcomes: createElement(OutcomesSection, {
          state: { kind: "ok", rows: [row()] },
        }),
      }),
    );
    const assistants = html.indexOf(zhTW.assistantsHeading);
    const outcomes = html.indexOf(zhTW.outcomesHeading);
    const data = html.indexOf(`>${zhTW.dataHeading}<`);
    expect(assistants).toBeGreaterThan(-1);
    expect(outcomes).toBeGreaterThan(assistants);
    expect(data).toBeGreaterThan(outcomes);

    const without = renderToStaticMarkup(
      createElement(AccountView, { scans: [] }),
    );
    expect(without).not.toContain(zhTW.outcomesHeading);
  });
});

describe("readOutcomesState", () => {
  const stored = {
    id: ID_A,
    mouseName: "Logitech G703 Lightspeed",
    outcome: "kept",
    comfort: 4,
    grip: "claw",
    note: "按鍵很好按",
    createdAt: new Date("2026-12-14T17:00:00.000Z"),
  };

  it("rows with ISO dates, newest first as the repo gave them", async () => {
    const state = await readOutcomesState(
      { listForUser: async () => [stored] },
      "user-1",
    );
    expect(state).toEqual({
      kind: "ok",
      rows: [{ ...stored, createdAt: "2026-12-14T17:00:00.000Z" }],
    });
  });

  it("no report: null, so the section is not drawn", async () => {
    expect(
      await readOutcomesState({ listForUser: async () => [] }, "user-1"),
    ).toBeNull();
  });

  it("table not migrated yet (42P01): null, and nothing is logged", async () => {
    const onError = vi.fn();
    const missing = Object.assign(new Error("query failed"), {
      cause: { code: "42P01" },
    });
    expect(
      await readOutcomesState(
        {
          listForUser: async () => {
            throw missing;
          },
        },
        "user-1",
        onError,
      ),
    ).toBeNull();
    expect(onError).not.toHaveBeenCalled();
  });

  it("any other failure: the error state, logged", async () => {
    const onError = vi.fn();
    expect(
      await readOutcomesState(
        {
          listForUser: async () => {
            throw new Error("boom");
          },
        },
        "user-1",
        onError,
      ),
    ).toEqual({ kind: "error" });
    expect(onError).toHaveBeenCalledOnce();
  });
});

describe("deleteOwnOutcome", () => {
  const form = (id: string | null) => {
    const f = new FormData();
    if (id !== null) f.set("id", id);
    return f;
  };

  it("deletes by the session's user and the form's id, never another user's", async () => {
    const deleteForUser = vi.fn(async () => true);
    const state = await deleteOwnOutcome(
      { getUserId: async () => "user-1", repo: { deleteForUser } },
      form(ID_A),
    );
    expect(state).toBe("idle");
    expect(deleteForUser).toHaveBeenCalledWith("user-1", ID_A);
  });

  it("nothing to delete (gone, or someone else's): still idle, and says nothing more", async () => {
    const state = await deleteOwnOutcome(
      {
        getUserId: async () => "user-1",
        repo: { deleteForUser: async () => false },
      },
      form(ID_B),
    );
    expect(state).toBe("idle");
  });

  it("signed out: error, and the repo is never asked", async () => {
    const deleteForUser = vi.fn(async () => true);
    expect(
      await deleteOwnOutcome(
        { getUserId: async () => null, repo: { deleteForUser } },
        form(ID_A),
      ),
    ).toBe("error");
    expect(deleteForUser).not.toHaveBeenCalled();
  });

  it("a missing or malformed id: error, and the repo is never asked", async () => {
    const deleteForUser = vi.fn(async () => true);
    for (const id of [null, "", "not-a-uuid", `${ID_A}' or 1=1`]) {
      expect(
        await deleteOwnOutcome(
          { getUserId: async () => "user-1", repo: { deleteForUser } },
          form(id),
        ),
      ).toBe("error");
    }
    expect(deleteForUser).not.toHaveBeenCalled();
  });

  it("a failing delete: error, logged by class", async () => {
    const onError = vi.fn();
    expect(
      await deleteOwnOutcome(
        {
          getUserId: async () => "user-1",
          repo: {
            deleteForUser: async () => {
              throw new Error("db down");
            },
          },
          onError,
        },
        form(ID_A),
      ),
    ).toBe("error");
    expect(onError).toHaveBeenCalledOnce();
  });
});
