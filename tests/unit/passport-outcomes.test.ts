/**
 * `report_outcome` storage (Kirby 2026-12-14 (a) and (b); candidate, 未拍板
 * 2026-12-15): the pure rules (`surveyRatingOf`, `mergedSurveyEdit`,
 * `resolveOutcomeMouse`, `isMissingTableError`), `saveOutcome` against the
 * in-memory survey fake, and on PGlite (a real Postgres with the repo's
 * migrations): the outcome repo, its cascades, the soft answer before the
 * migration, and that a saved feel reaches the calibration source with no
 * special case.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("server-only", () => ({}));
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SURVEY_CONSENT_VERSION } from "../../src/lib/contracts/survey";
import { startOfUtcDay } from "../../src/server/survey/profile";
import type { StoredAnswers } from "../../src/server/survey/repo";
import {
  isMissingTableError,
  mergedSurveyEdit,
  resolveOutcomeMouse,
  saveOutcome,
  surveyRatingOf,
  type OutcomeReport,
  type PassportOutcomeRepo,
} from "../../src/server/passport-mcp/outcomes";
import { makeEntry, makeFit } from "./analysis-fixtures";
import { MIGRATION_FILES, applyMigrations } from "./fixtures/pglite";
import {
  NOW,
  createFakeSurveyWorld,
  createPgliteSurveyWorld,
  type SurveyWorld,
} from "./fixtures/survey-world";

const report = (over: Partial<OutcomeReport> = {}): OutcomeReport => ({
  outcome: "kept",
  comfort: 5,
  feel: { length: 0, width: 0, height: 0 },
  ...over,
});

const contribution = (scanId: string, userId: string, mouseId: string) => ({
  scanId,
  userId,
  consentVersion: SURVEY_CONSENT_VERSION,
  consentedAt: startOfUtcDay(NOW),
  markedAt: NOW,
  handLengthBinMm: 185,
  palmWidthBinMm: 80,
  gripStyle: "claw" as const,
  mainUse: "gaming" as const,
  feedback: "a comment",
  ratings: [
    {
      mouseId,
      satisfaction: 3,
      duration: "1_to_3_years" as const,
      painPoints: [],
      isCurrent: true,
    },
  ],
  otherMouse: null,
});

describe("surveyRatingOf: the survey's own semantics", () => {
  it("comfort is the satisfaction; a dimension off either way is a pain point, 0 is not", () => {
    expect(
      surveyRatingOf(
        report({ comfort: 4, feel: { length: 1, width: 0, height: -1 } }),
      ),
    ).toEqual({
      kind: "rating",
      satisfaction: 4,
      painPoints: ["length", "height"],
    });
  });

  it("returned counts too: the person held it", () => {
    expect(surveyRatingOf(report({ outcome: "returned" })).kind).toBe("rating");
  });

  it("no feel at all: nothing for the survey", () => {
    expect(surveyRatingOf(report({ feel: {} }))).toEqual({
      kind: "skip",
      reason: "no_feel",
    });
  });

  it("a mouse never held (deciding, did not buy): not a rating", () => {
    for (const outcome of ["deciding", "did_not_buy"] as const) {
      expect(surveyRatingOf(report({ outcome }))).toEqual({
        kind: "skip",
        reason: "not_held",
      });
    }
  });

  it("only some dimensions: not a rating (the survey would read the rest as just right)", () => {
    expect(surveyRatingOf(report({ feel: { length: 0, width: 0 } }))).toEqual({
      kind: "skip",
      reason: "partial_feel",
    });
  });

  it("no comfort: not a rating (the survey needs its stars)", () => {
    expect(surveyRatingOf(report({ comfort: undefined }))).toEqual({
      kind: "skip",
      reason: "no_comfort",
    });
  });
});

describe("mergedSurveyEdit", () => {
  const stored: StoredAnswers = {
    mainUse: "gaming",
    feedback: "keep me",
    ratings: [
      {
        slug: "a",
        satisfaction: 3,
        duration: "1_to_3_years",
        painPoints: ["weight"],
        isCurrent: true,
      },
      {
        slug: "b",
        satisfaction: 2,
        duration: null,
        painPoints: [],
        isCurrent: false,
      },
    ],
    otherMice: [{ brand: "razer", sizeFeel: "small", isCurrent: false }],
  };

  it("adds a new mouse and keeps everything else as it was", () => {
    const merged = mergedSurveyEdit(stored, "c", {
      satisfaction: 5,
      painPoints: [],
    });
    expect(merged.ok && merged.replaced).toBe(false);
    expect(merged.ok && merged.body).toEqual({
      mainUse: "gaming",
      feedback: "keep me",
      ratings: [
        {
          slug: "a",
          satisfaction: 3,
          duration: "1_to_3_years",
          painPoints: ["weight"],
          current: true,
        },
        { slug: "b", satisfaction: 2, painPoints: [], current: false },
        { slug: "c", satisfaction: 5, painPoints: [], current: false },
      ],
      otherMice: [{ brand: "razer", sizeFeel: "small", current: false }],
    });
  });

  it("a mouse already rated: new stars and size pain points; the other pain points, the duration and the current marker kept", () => {
    const rated: StoredAnswers = {
      ...stored,
      ratings: [
        {
          ...stored.ratings[0]!,
          painPoints: ["weight", "length", "buttons"],
        },
        stored.ratings[1]!,
      ],
    };
    const merged = mergedSurveyEdit(rated, "a", {
      satisfaction: 5,
      painPoints: ["width"],
    });
    expect(merged.ok && merged.replaced).toBe(true);
    const body = merged.ok ? merged.body : null;
    expect(body?.ratings[0]).toEqual({
      slug: "a",
      satisfaction: 5,
      duration: "1_to_3_years",
      painPoints: ["weight", "buttons", "width"],
      current: true,
    });
    expect(body?.ratings).toHaveLength(2);
  });

  it("a stored set the survey's schema refuses for another reason (two current markers): invalid, not too_many", () => {
    const twoCurrent: StoredAnswers = {
      ...stored,
      otherMice: [{ brand: "razer", sizeFeel: "small", isCurrent: true }],
    };
    expect(
      mergedSurveyEdit(twoCurrent, "c", { satisfaction: 4, painPoints: [] }),
    ).toEqual({ ok: false, reason: "invalid" });
  });

  it("over the account's limit: too_many", () => {
    const full: StoredAnswers = {
      ...stored,
      ratings: Array.from({ length: 30 }, (_, i) => ({
        slug: `m${i}`,
        satisfaction: 4,
        duration: null,
        painPoints: [],
        isCurrent: false,
      })),
      otherMice: [],
    };
    expect(
      mergedSurveyEdit(full, "new", { satisfaction: 4, painPoints: [] }),
    ).toEqual({ ok: false, reason: "too_many" });
  });
});

describe("resolveOutcomeMouse: check_fit's matching, giving a slug", () => {
  const fit = makeFit({
    results: [
      makeEntry({
        mouse: {
          ...makeEntry().mouse,
          slug: "razer-deathadder-v3-pro",
          brand: "Razer",
          model: "DeathAdder V3 Pro",
        },
        variants: [
          {
            slug: "razer-deathadder-v3",
            model: "DeathAdder V3",
            weightG: 59,
          },
        ],
      }),
      makeEntry({
        rank: 3,
        mouse: {
          ...makeEntry().mouse,
          slug: "razer-deathadder-v2",
          brand: "Razer",
          model: "DeathAdder V2",
        },
      }),
      makeEntry({
        rank: 2,
        mouse: {
          ...makeEntry().mouse,
          slug: "logitech-g703",
          brand: "Logitech",
          model: "G703 Lightspeed",
        },
      }),
    ],
  });

  it("a card's main model", () => {
    expect(resolveOutcomeMouse(fit, "G703")).toEqual({
      status: "found",
      slug: "logitech-g703",
      name: "Logitech G703 Lightspeed",
    });
  });

  it("a variant gets its own slug, not the card's", () => {
    expect(resolveOutcomeMouse(fit, "Razer DeathAdder V3")).toEqual({
      status: "found",
      slug: "razer-deathadder-v3",
      name: "Razer DeathAdder V3",
    });
  });

  it("an excluded mouse still resolves (it can be owned)", () => {
    expect(resolveOutcomeMouse(fit, "Lift Vertical")).toMatchObject({
      status: "found",
      slug: "logitech-lift-vertical",
    });
  });

  it("several mice: ambiguous with the names, never a guess", () => {
    expect(resolveOutcomeMouse(fit, "DeathAdder")).toMatchObject({
      status: "ambiguous",
      names: expect.arrayContaining([
        "Razer DeathAdder V3 Pro",
        "Razer DeathAdder V2",
      ]),
    });
  });

  it("a card and its variant: each name gives its own slug", () => {
    expect(resolveOutcomeMouse(fit, "DeathAdder V3")).toMatchObject({
      status: "found",
      slug: "razer-deathadder-v3",
    });
    expect(resolveOutcomeMouse(fit, "deathadder v3 pro")).toMatchObject({
      status: "found",
      slug: "razer-deathadder-v3-pro",
    });
  });

  it("nothing: none, with similar names", () => {
    const r = resolveOutcomeMouse(fit, "G704 Lightspeed");
    expect(r.status).toBe("none");
    expect(r.status === "none" && r.didYouMean).toContain(
      "Logitech G703 Lightspeed",
    );
  });
});

describe("isMissingTableError", () => {
  it("finds 42P01 on the error or in its causes", () => {
    expect(isMissingTableError({ code: "42P01" })).toBe(true);
    expect(
      isMissingTableError(
        Object.assign(new Error("x"), { cause: { code: "42P01" } }),
      ),
    ).toBe(true);
    expect(isMissingTableError(new Error("x"))).toBe(false);
    expect(isMissingTableError({ code: "23505" })).toBe(false);
    expect(isMissingTableError(null)).toBe(false);
  });
});

describe("saveOutcome with the in-memory survey", () => {
  let world: SurveyWorld;
  let inserted: unknown[];
  const outcomes: Pick<PassportOutcomeRepo, "insert"> = {
    insert: async (row) => {
      inserted.push(row);
      return "stored";
    },
  };

  beforeEach(async () => {
    world = createFakeSurveyWorld();
    inserted = [];
    await world.addUser("user-1");
  });

  async function contributed() {
    const mouseId = await world.addMouse("mouse-a");
    await world.addMouse("mouse-b");
    const scan = await world.addScan({ userId: "user-1" });
    expect(
      await world.surveyRepo.recordContribution(
        contribution(scan.scanId, "user-1", mouseId),
      ),
    ).toBe("stored");
    return scan.scanId;
  }

  it("keeps the outcome row and adds the feel as a survey rating", async () => {
    const scanId = await contributed();
    const result = await saveOutcome(
      { outcomes, survey: world.surveyRepo },
      "user-1",
      scanId,
      "mouse-b",
      report({
        comfort: 4,
        grip: "palm",
        note: "nice",
        feel: { length: 1, width: 0, height: 0 },
      }),
    );
    expect(result).toEqual({ status: "saved", calibration: "saved" });
    expect(inserted).toEqual([
      {
        userId: "user-1",
        scanId,
        mouseSlug: "mouse-b",
        outcome: "kept",
        comfort: 4,
        grip: "palm",
        note: "nice",
      },
    ]);
    const answers = await world.surveyRepo.readAnswers("user-1");
    expect(answers.mainUse).toBe("gaming");
    expect(answers.feedback).toBe("a comment");
    expect(
      answers.ratings.map((r) => [
        r.slug,
        r.satisfaction,
        r.painPoints,
        r.isCurrent,
      ]),
    ).toEqual([
      ["mouse-a", 3, [], true],
      ["mouse-b", 4, ["length"], false],
    ]);
  });

  it("a mouse already rated: replaced, one rating per mouse, its duration kept, and the answer says replaced", async () => {
    const scanId = await contributed();
    const result = await saveOutcome(
      { outcomes, survey: world.surveyRepo },
      "user-1",
      scanId,
      "mouse-a",
      report({ comfort: 5 }),
    );
    expect(result).toEqual({ status: "saved", calibration: "replaced" });
    const answers = await world.surveyRepo.readAnswers("user-1");
    expect(answers.ratings).toHaveLength(1);
    expect(answers.ratings[0]).toMatchObject({
      slug: "mouse-a",
      satisfaction: 5,
      painPoints: [],
      duration: "1_to_3_years",
      isCurrent: true,
    });
  });

  it("a comfort calibration does not read (under 4) is written but marked untuned", async () => {
    const scanId = await contributed();
    expect(
      await saveOutcome(
        { outcomes, survey: world.surveyRepo },
        "user-1",
        scanId,
        "mouse-b",
        report({
          outcome: "returned",
          comfort: 2,
          feel: { length: 1, width: 1, height: 0 },
        }),
      ),
    ).toEqual({ status: "saved", calibration: "saved_untuned" });
    expect(
      await saveOutcome(
        { outcomes, survey: world.surveyRepo },
        "user-1",
        scanId,
        "mouse-a",
        report({ comfort: 3 }),
      ),
    ).toEqual({ status: "saved", calibration: "replaced_untuned" });
  });

  it("no survey answered yet: the outcome is kept, the survey is not touched", async () => {
    await world.addMouse("mouse-a");
    const result = await saveOutcome(
      { outcomes, survey: world.surveyRepo },
      "user-1",
      "scan-1",
      "mouse-a",
      report(),
    );
    expect(result).toEqual({ status: "saved", calibration: "needs_survey" });
    expect(inserted).toHaveLength(1);
    expect(await world.contributions()).toEqual([]);
  });

  it("a report that is not a rating never reads the survey", async () => {
    const survey = {
      readAnswers: vi.fn(),
      findMouseIdsBySlug: vi.fn(),
      replaceAnswers: vi.fn(),
    };
    const result = await saveOutcome(
      { outcomes, survey },
      "user-1",
      "scan-1",
      "mouse-a",
      report({ outcome: "did_not_buy", comfort: undefined, feel: {} }),
    );
    expect(result).toEqual({ status: "saved", calibration: "no_feel" });
    expect(survey.readAnswers).not.toHaveBeenCalled();
  });

  it("a failing survey write: the outcome stays kept, calibration failed, error reported", async () => {
    const onSurveyError = vi.fn();
    const result = await saveOutcome(
      {
        outcomes,
        survey: {
          readAnswers: async () => {
            throw new Error("db down");
          },
          findMouseIdsBySlug: vi.fn(),
          replaceAnswers: vi.fn(),
        },
        onSurveyError,
      },
      "user-1",
      "scan-1",
      "mouse-a",
      report(),
    );
    expect(result).toEqual({ status: "saved", calibration: "failed" });
    expect(onSurveyError).toHaveBeenCalledOnce();
  });

  it("the outcome table missing: unavailable, and the survey is not written either", async () => {
    const survey = {
      readAnswers: vi.fn(),
      findMouseIdsBySlug: vi.fn(),
      replaceAnswers: vi.fn(),
    };
    const result = await saveOutcome(
      {
        outcomes: {
          insert: async () => {
            throw Object.assign(new Error("relation does not exist"), {
              code: "42P01",
            });
          },
        },
        survey,
      },
      "user-1",
      "scan-1",
      "mouse-a",
      report(),
    );
    expect(result).toEqual({ status: "unavailable" });
    expect(survey.readAnswers).not.toHaveBeenCalled();
  });

  it("any other insert failure is thrown (the tool layer answers a generic error)", async () => {
    await expect(
      saveOutcome(
        {
          outcomes: {
            insert: async () => {
              throw new Error("boom");
            },
          },
          survey: world.surveyRepo,
        },
        "user-1",
        "scan-1",
        "mouse-a",
        report(),
      ),
    ).rejects.toThrow("boom");
  });

  it("an unknown mouse or a scan that is gone: nothing more is written", async () => {
    for (const status of ["unknown_mouse", "scan_gone"] as const) {
      const survey = {
        readAnswers: vi.fn(),
        findMouseIdsBySlug: vi.fn(),
        replaceAnswers: vi.fn(),
      };
      expect(
        await saveOutcome(
          { outcomes: { insert: async () => status }, survey },
          "user-1",
          "scan-1",
          "mouse-a",
          report(),
        ),
      ).toEqual({ status });
      expect(survey.readAnswers).not.toHaveBeenCalled();
    }
  });
});

describe("on a real Postgres (PGlite)", () => {
  let world: Awaited<ReturnType<typeof createPgliteSurveyWorld>>;
  let repo: PassportOutcomeRepo;
  let source: Awaited<
    ReturnType<
      (typeof import("../../src/server/fit/survey-reference-source"))["createDrizzleSurveyReferenceSource"]
    >
  >;

  beforeAll(async () => {
    world = await createPgliteSurveyWorld();
    const { createDrizzlePassportOutcomeRepo } =
      await import("../../src/server/passport-mcp/outcome-repo");
    const { createDrizzleSurveyReferenceSource } =
      await import("../../src/server/fit/survey-reference-source");
    type Db = NonNullable<
      Parameters<typeof createDrizzlePassportOutcomeRepo>[0]
    >;
    repo = createDrizzlePassportOutcomeRepo(world.db as Db);
    source = createDrizzleSurveyReferenceSource(world.db as Db);
  });
  afterAll(() => world.close());
  beforeEach(() => world.reset());

  const count = async (sql: string, params: unknown[] = []) =>
    Number((await world.pg.query<{ n: number }>(sql, params)).rows[0]!.n);

  it("insert, list (newest first, with the mouse's name) and owner-only delete", async () => {
    await world.addUser("user-1");
    await world.addUser("user-2");
    await world.addMouse("mouse-a");
    const scan = await world.addScan({ userId: "user-1" });
    expect(
      await repo.insert({
        userId: "user-1",
        scanId: scan.scanId,
        mouseSlug: "mouse-a",
        outcome: "kept",
        comfort: 4,
        grip: "claw",
        note: "good",
      }),
    ).toBe("stored");
    expect(
      await repo.insert({
        userId: "user-1",
        scanId: scan.scanId,
        mouseSlug: "mouse-a",
        outcome: "returned",
        comfort: null,
        grip: null,
        note: null,
      }),
    ).toBe("stored");
    const rows = await repo.listForUser("user-1");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.mouseName).toBe("Brand mouse-a");
    expect(rows.map((r) => r.outcome).sort()).toEqual(["kept", "returned"]);
    // The note comes back for the owner's 「使用回報」 row (fixer, 2026-12-15).
    expect(rows.map((r) => r.note).sort()).toEqual(["good", null]);
    expect(await repo.listForUser("user-2")).toEqual([]);

    // Someone else's id deletes nothing.
    expect(await repo.deleteForUser("user-2", rows[0]!.id)).toBe(false);
    expect(await repo.deleteForUser("user-1", rows[0]!.id)).toBe(true);
    expect(await repo.listForUser("user-1")).toHaveLength(1);
    const stored = await world.pg.query<{ source: string }>(
      `select source from passport_outcomes`,
    );
    expect(stored.rows.map((r) => r.source)).toEqual(["connector"]);
  });

  it("writes nothing for an unknown mouse or for another user's scan", async () => {
    await world.addUser("user-1");
    await world.addUser("user-2");
    await world.addMouse("mouse-a");
    const theirs = await world.addScan({ userId: "user-2" });
    const base = {
      userId: "user-1",
      scanId: theirs.scanId,
      outcome: "kept" as const,
      comfort: null,
      grip: null,
      note: null,
    };
    expect(await repo.insert({ ...base, mouseSlug: "nope" })).toBe(
      "unknown_mouse",
    );
    expect(await repo.insert({ ...base, mouseSlug: "mouse-a" })).toBe(
      "scan_gone",
    );
    expect(
      await count(`select count(*)::int as n from passport_outcomes`),
    ).toBe(0);
  });

  it("goes with the scan and with the account (cascade)", async () => {
    await world.addUser("user-1");
    await world.addMouse("mouse-a");
    const one = await world.addScan({ userId: "user-1" });
    const two = await world.addScan({ userId: "user-1" });
    for (const scanId of [one.scanId, two.scanId]) {
      await repo.insert({
        userId: "user-1",
        scanId,
        mouseSlug: "mouse-a",
        outcome: "kept",
        comfort: null,
        grip: null,
        note: null,
      });
    }
    await world.deleteScan(one.scanId);
    expect(
      await count(`select count(*)::int as n from passport_outcomes`),
    ).toBe(1);
    await world.pg.query(`delete from users where id = 'user-1'`);
    expect(
      await count(`select count(*)::int as n from passport_outcomes`),
    ).toBe(0);
  });

  it("the CHECKs refuse a comfort outside 1 to 5 and an over-long note", async () => {
    await world.addUser("user-1");
    const mouseId = await world.addMouse("mouse-a");
    const scan = await world.addScan({ userId: "user-1" });
    const insert = (comfort: number | null, note: string | null) =>
      world.pg.query(
        `insert into passport_outcomes (user_id, scan_id, mouse_id, outcome, comfort, note) values ('user-1', $1, $2, 'kept', $3, $4)`,
        [scan.scanId, mouseId, comfort, note],
      );
    await expect(insert(6, null)).rejects.toThrow();
    await expect(insert(null, "x".repeat(501))).rejects.toThrow();
    await expect(insert(null, "")).rejects.toThrow();
  });

  it("a saved feel reaches the calibration source exactly like a survey rating", async () => {
    await world.addUser("user-1");
    const a = await world.addMouse("mouse-a");
    await world.addMouse("mouse-b");
    const scan = await world.addScan({ userId: "user-1" });
    expect(
      await world.surveyRepo.recordContribution(
        contribution(scan.scanId, "user-1", a),
      ),
    ).toBe("stored");

    const result = await saveOutcome(
      { outcomes: repo, survey: world.surveyRepo },
      "user-1",
      scan.scanId,
      "mouse-b",
      report({ comfort: 5, feel: { length: 0, width: -1, height: 0 } }),
    );
    expect(result).toEqual({ status: "saved", calibration: "saved" });

    const ratings = await source.loadRatings("user-1");
    expect(ratings.map((r) => [r.slug, r.satisfaction, r.painPoints])).toEqual([
      ["mouse-a", 3, []],
      ["mouse-b", 5, ["width"]],
    ]);
    expect(await repo.listForUser("user-1")).toHaveLength(1);
  });

  it("before migration 0018 the insert fails as a missing table, so the tool answers softly", async () => {
    const pg = new PGlite();
    try {
      await applyMigrations(
        pg,
        0,
        MIGRATION_FILES.indexOf("0018_passport_outcomes.sql"),
      );
      const { createDrizzlePassportOutcomeRepo } =
        await import("../../src/server/passport-mcp/outcome-repo");
      type Db = NonNullable<
        Parameters<typeof createDrizzlePassportOutcomeRepo>[0]
      >;
      const old = createDrizzlePassportOutcomeRepo(
        drizzle(pg) as unknown as Db,
      );
      const survey = {
        readAnswers: vi.fn(),
        findMouseIdsBySlug: vi.fn(),
        replaceAnswers: vi.fn(),
      };
      expect(
        await saveOutcome(
          { outcomes: old, survey },
          "user-1",
          "11111111-1111-4111-8111-111111111111",
          "mouse-a",
          report(),
        ),
      ).toEqual({ status: "unavailable" });
      await expect(old.listForUser("user-1")).rejects.toSatisfy(
        isMissingTableError,
      );
    } finally {
      await pg.close();
    }
  });
});
