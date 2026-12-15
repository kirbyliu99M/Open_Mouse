/**
 * What the hand-passport MCP tools say, built from a finished fit (2026-12-13,
 * candidate, 未拍板). Pure: every number here comes from the engine or the
 * stored scan (hard rule 2); this file only picks and words them.
 *
 * Two promises the tests pin:
 * - no mouse dimension, weight or score ever leaves here. A recommendation is a
 *   name, a band word and reason sentences (the catalogue's values stay on the
 *   site; see the hand-data commercial research of 2026-12-02);
 * - the only millimetres are the person's own hand length and palm width
 *   (Kirby 2026-12-13: the profile is band + mm).
 *
 * Words come from the site's own copy (`fit-bands.ts`, `results-page.ts`), so
 * the assistant and the results page say the same thing. Which strengths and
 * caveats a mouse gets, their order and their strong / mild grade come from
 * `src/lib/results/caveats.ts`, the results page's own rule (2026-12-14,
 * candidate): the connector's two reasons are the first two of the page's
 * 「為什麼是這支」, and its watch-outs are the page's 「要注意」 then 「小提醒」.
 * A good / very good mouse with no positive code still gets one reason, a
 * "roughly matches" sentence (`reasonsOf`, 2026-12-14, candidate, 未拍板);
 * that sub-score is then not a watch-out.
 *
 * The MCP Apps card fields (spec 5.3, 2026-12-13; candidate) are strings,
 * null or booleans only, never numbers, because `structuredContent` is read
 * by the model too: `bandKey`, `image` (absolute URL of the main shell's
 * photo on a fixed origin), `whyKeys` / `watchOutKeys` (index-aligned
 * sub-score labels), `watchOutLevels` (index-aligned "strong" / "mild"),
 * `handTypeKicker` / `handTypeNote` (constant copy next to the hand type),
 * the profile's `measurementsNote` (constant copy, or null for typed sizes)
 * and the profile's `scanUrl`.
 */
import mouseMediaFile from "../../data/mouse-media.json";
import type {
  FitCoverage,
  FitEntry,
  FitResponse,
  GripStyle,
  Subscore,
} from "../../lib/contracts/fit";
import type { HandMeasurements } from "../../lib/contracts/measurement";
import { zhTW as BAND_COPY } from "../../lib/copy/fit-bands";
import { zhTW as ADDITIONS_COPY } from "../../lib/copy/results-additions";
import { RESULTS_PAGE_COPY } from "../../lib/copy/results-page";
import { zhTW as SCREENS_COPY } from "../../lib/copy/results-screens";
import type { FitBand } from "../../lib/contracts/fit-bands";
import { bandOf } from "../../lib/fit/bands";
import {
  bandMeaning,
  caveatSentence,
  reasonSentence,
  reasonsOf,
  shownCaveats,
  type Caveat,
} from "../../lib/results/caveats";
import { parseMouseMedia, type MouseMedia } from "../../lib/results/mouseMedia";
import { SITE_URL } from "../../lib/site";

const HAND_COPY = RESULTS_PAGE_COPY["zh-TW"];

/**
 * Reasons in the connector's "why" list; the results page shows three of the
 * same list (`WhyList`). 2026-12-14, candidate (未拍板).
 */
export const WHY_MAX = 2;
/** The words over the hand type, the same as the results page's kicker (「適合你的滑鼠型」). */
export const HAND_TYPE_KICKER = HAND_COPY.handKicker;
/**
 * One shared note for `get_hand_profile` and `recommend`: the hand type is a
 * mouse type worked out from the grip, and it can change with the grip
 * (Kirby item 4, 2026-12-14; candidate, 未拍板).
 */
export const HAND_TYPE_NOTE = HAND_COPY.handTypeNote;

/**
 * Next to a real scan's `measurementsMm` (option A, Kirby 2026-12-15): the
 * scan's 掌寬 (landmarks 5-17, joint centres) is smaller than a ruler width.
 * The MCP Apps card draws it under the hand rows, so it is written for the
 * person (the copyable passport's line, one source): no parameter names. The
 * "don't send these back as typed sizes" rule for the model lives in the
 * server instructions (`SCAN_NOT_TYPED`), the `palmWidthMm` description and
 * the width errors (`SCAN_WIDTH_HINT`). Only the width is called a scan
 * number: a `user-length` scan's hand length is the person's ruler number.
 * Constant copy, no digit. A typed (manual-entry) profile gets null: its
 * numbers are the ruler numbers the person typed, and `typedByHand` already
 * says so. candidate, 未拍板 (2026-12-15).
 */
export const SCAN_MEASUREMENTS_NOTE = ADDITIONS_COPY.passport.scanNote;

/** A scan older than this is flagged for a re-scan. Candidate, 未拍板. */
export const RESCAN_AFTER_DAYS = 180;
export const RECOMMEND_DEFAULT_LIMIT = 3;
export const RECOMMEND_MAX_LIMIT = 5;

const GRIP_ZH: Record<GripStyle, string> = HAND_COPY.handGrip;
const HAND_ZH = { left: "左手", right: "右手" } as const;

const EXCLUSION_ZH = {
  wrong_hand: "這支是另一隻手用的版本，和你掃描的手不同邊。",
  vertical_form_factor: "這是直立式滑鼠，目前的尺寸模型不評估這類形狀。",
  trackball_form_factor: "這是軌跡球，目前的尺寸模型不評估這類裝置。",
} as const;

/**
 * The line shown instead of every band while the hand is outside the
 * catalogue's length range: the results page's own `coverageNotice`, chosen
 * the way `ResultsView` chooses it (`direction`, null meaning `partial`), so
 * the connector is never more absolute than the site (demo prep 2026-12-15;
 * the strings are the site's candidates). Null when bands are shown.
 *
 * `single` (check_fit, one mouse): the site's above / below sentences say
 * 「下面是最接近的幾支」, which points at nothing there, so that clause is
 * left out (`SINGLE_COVERAGE_NOTE`); partial names no list and is reused.
 */
export function scoresHiddenNoteOf(
  coverage: FitCoverage | undefined,
  single = false,
): string | null {
  if (coverage?.lengthOutOfRange !== true) return null;
  const direction = coverage.direction ?? "partial";
  if (single && direction !== "partial") return SINGLE_COVERAGE_NOTE[direction];
  return HAND_COPY.coverageNotice[direction];
}

/**
 * The site's above / below coverage notices without 「下面是最接近的幾支」,
 * for a one-mouse check_fit answer (fixer 2026-12-15).
 * candidate, 未拍板 (2026-12-15)
 */
export const SINGLE_COVERAGE_NOTE = {
  above: "你需要的滑鼠長度超過目錄裡最長的款式，所以不顯示合手度分數。",
  below: "你需要的滑鼠長度比目錄裡最短的款式還短，所以不顯示合手度分數。",
} as const;

/**
 * The user's own assistant may look up what Palmate does not judge (demo prep
 * 2026-12-15; candidate, 未拍板). `RESEARCH_GUIDANCE` goes into the server
 * instructions of `initialize`; `RESEARCH_HINT` is the short form in
 * `recommend` / `check_fit` answers. Plain zh-TW, no hype, no health claim.
 * candidate, 未拍板 (2026-12-15)
 */
export const RESEARCH_GUIDANCE =
  "使用者想知道尺寸以外的優缺點（感測器、重量、按鍵微動、電池、軟體、可信的評測）時，你可以上網查，但要和 Palmate 的尺寸判斷分開寫，並列出來源；不要因此改動 Palmate 的排序或分級。當成理性的購物參考：提到預算、考慮使用者已經有的滑鼠，不誇大。";
export const RESEARCH_HINT =
  "尺寸以外的優缺點（感測器、重量、微動、電池、軟體、評測）可以上網查，和這裡的尺寸判斷分開寫並附來源；不改變這裡的排序與分級。記得考慮預算和已有的滑鼠。";

/**
 * `check_fit`'s 「更合手的選擇」 for a fair / poor mouse: at most this many
 * other cards, `very_good` first; with no `very_good` in the ranking, the
 * best `good` ones instead. Cut value: candidate, 未拍板 (2026-12-15).
 */
export const ALTERNATIVES_MAX = 2;

export interface ScanFacts {
  scannedAt: Date;
  calibrationMethod: string | null;
}

/** Taipei calendar date, YYYY-MM-DD. */
export function taipeiDate(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

function handTypeLabelZh(fit: FitResponse): string | null {
  const t = fit.handType;
  if (!t) return null;
  return [
    HAND_COPY.handSize[t.size],
    HAND_COPY.handGrip[t.grip],
    HAND_COPY.handWidth[t.width],
  ].join(HAND_COPY.handTitleSeparator);
}

export function buildHandProfile(
  fit: FitResponse,
  measurements: HandMeasurements,
  scan: ScanFacts,
  now: Date,
  /** Origin of the site's links (the card's re-scan button). */
  siteOrigin: string,
) {
  // Calendar days in Taipei, the same calendar as `scannedOn`.
  const days = Math.max(
    0,
    Math.round(
      (Date.parse(taipeiDate(now)) - Date.parse(taipeiDate(scan.scannedAt))) /
        86_400_000,
    ),
  );
  const handType = handTypeLabelZh(fit);
  const typedByHand = scan.calibrationMethod === "manual-entry";
  return {
    hasProfile: true as const,
    scannedOn: taipeiDate(scan.scannedAt),
    daysSinceScan: days,
    suggestRescan: days > RESCAN_AFTER_DAYS,
    hand: HAND_ZH[fit.hand],
    handType,
    handTypeKicker: handType ? HAND_TYPE_KICKER : null,
    handTypeNote: handType ? HAND_TYPE_NOTE : null,
    grip: {
      used: GRIP_ZH[fit.gripStyle.used],
      // Unstated: every engine predicts the grip from palm length / hand
      // length, not from the hand-type label (which is itself worked out from
      // the grip). Review 2026-12-14; candidate wording, 未拍板.
      source: fit.gripStyle.stated ? "使用者自己選的" : "依手的比例推估",
    },
    measurementsMm: {
      handLength: Math.round(measurements.handLengthMm),
      palmWidth: Math.round(measurements.palmWidthMm),
    },
    measurementsNote: typedByHand ? null : SCAN_MEASUREMENTS_NOTE,
    typedByHand,
    note: BAND_COPY.provisional,
    /** For the MCP Apps card's re-scan button (spec 5.3; candidate). */
    scanUrl: `${siteOrigin}/scan/easy`,
  };
}

function displayName(brand: string, model: string): string {
  return `${brand} ${model}`;
}

/**
 * The short label of a sub-score ("長度", "握寬", "高度與駝峰"…), from the
 * results page's own copy: the card's left column of a reason row.
 */
const SUBSCORE_LABEL_ZH: Record<Subscore, string> = SCREENS_COPY.subscoreLabel;

/**
 * Where links and card images point. `site` is the route's origin for page
 * and scan links; `asset` is a FIXED origin (SITE_URL or the OAuth issuer,
 * never `request.url`, red-team 12) for photos, the same origin the card's
 * CSP `resourceDomains` lists and its `<img>` check accepts.
 */
export interface Origins {
  site: string;
  asset: string;
}

let mediaCache: MouseMedia | null = null;

/**
 * Absolute URL of a shell's product photo, or null when it has none. Always
 * the MAIN shell's photo, even when a variant is the one shown (decisions
 * #15: it always exists). Path from `src/data/mouse-media.json`, which only
 * holds `/images/mice/<name>.webp` paths (its schema).
 */
function photoOf(mainSlug: string, assetOrigin: string): string | null {
  const media = (mediaCache ??= parseMouseMedia(mouseMediaFile));
  const entry = Object.hasOwn(media, mainSlug) ? media[mainSlug] : undefined;
  return entry?.image ? `${assetOrigin}${entry.image}` : null;
}

function bandWords(
  entry: FitEntry,
  scoresHidden: boolean,
  /** The caveats listed next to it: a sentence never claims unseen mismatches. */
  shown: readonly Caveat[],
): { band: string | null; meaning: string | null; bandKey: FitBand | null } {
  if (scoresHidden) return { band: null, meaning: null, bandKey: null };
  const band = bandOf(entry.total);
  if (!band) return { band: null, meaning: null, bandKey: null };
  return {
    band: BAND_COPY.bands[band].label,
    // Null for fair / poor with no strong caveat to show (caveats.ts).
    meaning: bandMeaning(band, shown, BAND_COPY),
    // The card colours the pill by this key, never by the Chinese label.
    bandKey: band,
  };
}

const CONNECTIVITY_ZH = { wireless: "無線", wired: "有線" } as const;

export function presentEntry(
  entry: FitEntry,
  /**
   * The response's `coverage`. Out of the catalogue's length range no score
   * or band is shown, and (with a direction) no length reason either, the
   * results page's own call (caveats.ts; 2026-12-15, candidate, 未拍板).
   */
  coverage: FitCoverage | undefined,
  origins: Origins,
  /** Show the shell member with this connectivity, when the main one is not. */
  want?: "wired" | "wireless",
) {
  const members = [
    {
      slug: entry.mouse.slug,
      model: entry.mouse.model,
      connectivity: entry.mouse.connectivity ?? null,
    },
    ...(entry.variants ?? []).map((v) => ({
      slug: v.slug,
      model: v.model,
      connectivity: v.connectivity ?? null,
    })),
  ];
  const shown =
    (want && members.find((m) => m.connectivity === want)) || members[0]!;
  // The results page's own rule (caveats.ts): the reasons (strengths by
  // score, or the one near reason), the caveats strong then mild, worst
  // first, at most three. Scores only order and grade here; none leaves this
  // function.
  const scoresHidden = coverage?.lengthOutOfRange === true;
  const why = reasonsOf(entry, coverage).slice(0, WHY_MAX);
  const caveats = shownCaveats(entry, coverage);
  return {
    name: displayName(entry.mouse.brand, shown.model),
    ...bandWords(entry, scoresHidden, caveats),
    why: why.map((r) => reasonSentence(r, BAND_COPY)),
    // Index-aligned with `why` / `watchOut`: the sub-score each sentence is
    // about, for the card's "key | sentence" rows (spec 5.3; candidate).
    whyKeys: why.map((c) => SUBSCORE_LABEL_ZH[c.subscore]),
    watchOut: caveats.map((c) => caveatSentence(c, BAND_COPY)),
    watchOutKeys: caveats.map((c) => SUBSCORE_LABEL_ZH[c.subscore]),
    // Index-aligned with `watchOut`: "strong" (要注意) or "mild" (小提醒).
    // Strings only (card fields rule). 2026-12-14, candidate.
    watchOutLevels: caveats.map((c) => c.level),
    sameShell: members
      .filter((m) => m !== shown)
      .map((m) => displayName(entry.mouse.brand, m.model)),
    connectivity: shown.connectivity
      ? CONNECTIVITY_ZH[shown.connectivity]
      : null,
    page: `${origins.site}/mice/${encodeURIComponent(shown.slug)}`,
    image: photoOf(entry.mouse.slug, origins.asset),
  };
}

export interface RecommendOptions {
  limit?: number;
  connectivity?: "wired" | "wireless";
  shape?: "symmetrical" | "ergonomic";
}

function matchesFilters(entry: FitEntry, opts: RecommendOptions): boolean {
  if (opts.shape && entry.mouse.shape !== opts.shape) return false;
  if (opts.connectivity) {
    const all = [
      entry.mouse.connectivity,
      ...(entry.variants ?? []).map((v) => v.connectivity),
    ];
    if (!all.includes(opts.connectivity)) return false;
  }
  return true;
}

export function buildRecommendation(
  fit: FitResponse,
  opts: RecommendOptions,
  siteOrigin: string,
  /** Fixed origin of card photos (see `Origins`). */
  assetOrigin: string = SITE_URL,
) {
  const origins: Origins = { site: siteOrigin, asset: assetOrigin };
  const limit = Math.min(
    RECOMMEND_MAX_LIMIT,
    Math.max(1, opts.limit ?? RECOMMEND_DEFAULT_LIMIT),
  );
  const items = fit.results
    .filter((e) => matchesFilters(e, opts))
    .slice(0, limit)
    .map((e) => presentEntry(e, fit.coverage, origins, opts.connectivity));
  const handType = handTypeLabelZh(fit);
  return {
    handType,
    handTypeKicker: handType ? HAND_TYPE_KICKER : null,
    handTypeNote: handType ? HAND_TYPE_NOTE : null,
    gripUsed: GRIP_ZH[fit.gripStyle.used],
    items,
    scoresHiddenNote: scoresHiddenNoteOf(fit.coverage),
    reminder:
      "這是依手型的估算，不是購買建議；如果你現在的滑鼠用得順手，不一定要換。",
    note: BAND_COPY.provisional,
    researchHint: RESEARCH_HINT,
  };
}

/** Lower case, letters and digits only: "G Pro X Superlight 2" → "gproxsuperlight2". */
export function normaliseName(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Brand names people type in Chinese, mapped to the catalogue's spelling. */
const BRAND_ALIASES: readonly [RegExp, string][] = [
  [/羅技/g, "logitech "],
  [/雷蛇/g, "razer "],
  [/卓威/g, "zowie "],
  [/海盜船/g, "corsair "],
  [/華碩/g, "asus "],
  [/賽睿/g, "steelseries "],
];
/** Colour words that never decide which shell a mouse is. */
const COLOUR_WORDS =
  /(白色|黑色|粉色|粉紅|紅色|藍色|綠色|紫色|white|black|pink|red|blue|green|purple)/gi;

function cleanQuery(query: string): string {
  let q = query;
  for (const [re, to] of BRAND_ALIASES) q = q.replace(re, to);
  return q.replace(COLOUR_WORDS, " ");
}

/** Normalised suffixes of a name that start on a word: "ASUS ROG Chakram X" → asusrogchakramx, rogchakramx, chakramx, x. */
function wordStarts(name: string): string[] {
  const words = name
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 0);
  return words.map((_, i) => words.slice(i).join(""));
}

interface Candidate {
  full: string;
  model: string;
  name: string;
  starts: string[];
  kind: "ranked" | "variant" | "excluded";
  entry?: FitEntry;
  exclusion?: FitResponse["excluded"][number];
}

function candidate(
  brand: string,
  model: string,
  rest: Pick<Candidate, "kind" | "entry" | "exclusion">,
): Candidate {
  const name = displayName(brand, model);
  return {
    full: normaliseName(name),
    model: normaliseName(model),
    name,
    starts: wordStarts(name),
    ...rest,
  };
}

function candidatesOf(fit: FitResponse): Candidate[] {
  const out: Candidate[] = [];
  for (const e of fit.results) {
    out.push(
      candidate(e.mouse.brand, e.mouse.model, { kind: "ranked", entry: e }),
    );
    for (const v of e.variants ?? []) {
      out.push(
        candidate(e.mouse.brand, v.model, { kind: "variant", entry: e }),
      );
    }
  }
  for (const x of fit.excluded) {
    out.push(candidate(x.brand, x.model, { kind: "excluded", exclusion: x }));
  }
  return out;
}

/** Same shell (one ranked card) or same excluded row: one mouse for ambiguity. */
function identity(c: Candidate): unknown {
  return c.entry ?? c.exclusion;
}

export type FindResult =
  | { status: "found"; hit: Candidate }
  | { status: "ambiguous"; names: string[] }
  | { status: "none" };

function findOnce(all: Candidate[], q: string): FindResult {
  if (q.length < 2) return { status: "none" };
  const exact = all.find((c) => c.full === q || c.model === q);
  if (exact) return { status: "found", hit: exact };
  // The query names a catalogue mouse plus more (a colour, a shop's words):
  // the longest catalogue model it contains is the most specific one.
  const inside = all
    .filter((c) => c.model.length >= 4 && q.includes(c.model))
    .sort((a, b) => b.model.length - a.model.length);
  if (inside.length > 0) {
    const best = inside[0] as Candidate;
    const tied = inside.filter(
      (c) =>
        c.model.length === best.model.length && identity(c) !== identity(best),
    );
    if (tied.length === 0) return { status: "found", hit: best };
  }
  // The query is the start of a word in a name ("G703", "Superlight 2"). One
  // mouse matching is an answer; several is a question back, never a guess.
  const prefixed = all.filter((c) => c.starts.some((w) => w.startsWith(q)));
  const mice = new Map<unknown, Candidate>();
  for (const c of prefixed)
    if (!mice.has(identity(c))) mice.set(identity(c), c);
  if (mice.size === 1) {
    return { status: "found", hit: [...mice.values()][0] as Candidate };
  }
  // "Superlight 2" is the whole tail of exactly one name ("G Pro X Superlight 2"),
  // and only the start of the others ("… Superlight 2c", "… 2 DEX").
  const whole = new Map<unknown, Candidate>();
  for (const c of prefixed) {
    if (c.starts.includes(q) && !whole.has(identity(c)))
      whole.set(identity(c), c);
  }
  if (whole.size === 1) {
    return { status: "found", hit: [...whole.values()][0] as Candidate };
  }
  if (mice.size > 1) {
    return {
      status: "ambiguous",
      names: [...mice.values()].slice(0, 5).map((c) => c.name),
    };
  }
  return { status: "none" };
}

/**
 * Which catalogue mouse a typed name means. Exact brand + model (or model)
 * first; then the most specific catalogue model the query contains; then a
 * match at the start of a word, but only when exactly one mouse matches.
 * Chinese brand names and colour words are tried away when the raw text
 * finds nothing. Never picks one of several: that is `ambiguous`.
 */
export function findMouse(fit: FitResponse, query: string): FindResult {
  const all = candidatesOf(fit);
  const raw = findOnce(all, normaliseName(query));
  if (raw.status === "found") return raw;
  const cleaned = findOnce(all, normaliseName(cleanQuery(query)));
  if (cleaned.status !== "none") return cleaned;
  return raw;
}

/**
 * Words that say "a mouse" rather than which one. Stripped from the query
 * only (never from catalogue names, where Wired / Wireless tell models apart),
 * so "Nonexistent Mouse ZZ999" does not match every "WLmouse …" name
 * (connector feedback 2026-12-14). `\b` keeps a typed "WLmouse" whole.
 */
const GENERIC_WORDS =
  /\b(?:mouse|mice|gaming|wireless|wired)\b|滑鼠|無線|有線|電競/gi;

/** Length of the longest common subsequence: the tie-break between equal substrings. */
function commonSubsequence(a: string, b: string): number {
  let prev = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const row = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      row[j] =
        a[i - 1] === b[j - 1]
          ? prev[j - 1]! + 1
          : Math.max(prev[j]!, row[j - 1]!);
    }
    prev = row;
  }
  return prev[b.length]!;
}

/**
 * Up to `n` catalogue names close to a query that matched nothing; [] when
 * nothing is close enough. The query goes through the lookup's own clean-up
 * (Chinese brand names, colours) and loses its generic words; a name must then
 * share an unbroken run of at least max(4, 40 % of the query) characters with
 * it. Ties go to the longer common subsequence, then the shorter name, never
 * to the user's fit rank (so the suggestions depend on the query, not the hand).
 */
export function similarNames(fit: FitResponse, query: string, n = 3): string[] {
  const q = normaliseName(
    cleanQuery(query.replace(/\bwl\s+mouse\b/gi, "wlmouse")).replace(
      GENERIC_WORDS,
      " ",
    ),
  );
  if (q.length < 3) return [];
  const need = Math.max(4, Math.ceil(q.length * 0.4));
  const run = (s: string) => {
    let best = 0;
    for (let i = 0; i < q.length; i++) {
      for (let j = i + best + 1; j <= q.length; j++) {
        if (!s.includes(q.slice(i, j))) break;
        best = j - i;
      }
    }
    return best;
  };
  return candidatesOf(fit)
    .map((c) => ({ name: c.name, full: c.full, s: run(c.full) }))
    .filter((c) => c.s >= need)
    .map((c) => ({ ...c, t: commonSubsequence(q, c.full) }))
    .sort((a, b) => b.s - a.s || b.t - a.t || a.full.length - b.full.length)
    .filter((c, i, all) => all.findIndex((d) => d.name === c.name) === i)
    .slice(0, n)
    .map((c) => c.name);
}

export function buildCheckFit(
  fit: FitResponse,
  query: string,
  siteOrigin: string,
  /** Fixed origin of card photos (see `Origins`). */
  assetOrigin: string = SITE_URL,
) {
  const scoresHidden = fit.coverage?.lengthOutOfRange === true;
  const result = findMouse(fit, query);
  if (result.status === "ambiguous") {
    return {
      found: false as const,
      query,
      message: "這個名稱對到好幾支滑鼠，請問是哪一支？",
      didYouMean: result.names,
    };
  }
  if (result.status === "none") {
    return {
      found: false as const,
      query,
      message: "目錄裡找不到這支滑鼠，可能是名稱不同，或還沒收錄。",
      didYouMean: similarNames(fit, query),
    };
  }
  const hit = result.hit;
  if (hit.kind === "excluded" && hit.exclusion) {
    return {
      found: true as const,
      name: hit.name,
      status: "excluded" as const,
      reason: EXCLUSION_ZH[hit.exclusion.reason],
    };
  }
  const entry = hit.entry as FitEntry;
  const shown = presentEntry(entry, fit.coverage, {
    site: siteOrigin,
    asset: assetOrigin,
  });
  const band = scoresHidden ? null : bandOf(entry.total);
  const weak = band === "fair" || band === "poor";
  // Other cards (one per shell: `results` is grouped), best first. Very good
  // ones when there are any, else good ones (2026-12-15, candidate).
  const others = (b: FitBand) =>
    fit.results.filter((e) => e !== entry && bandOf(e.total) === b);
  const veryGood = weak ? others("very_good") : [];
  const altBand: FitBand | null = !weak
    ? null
    : veryGood.length > 0
      ? "very_good"
      : others("good").length > 0
        ? "good"
        : null;
  const alternatives = altBand
    ? others(altBand)
        .slice(0, ALTERNATIVES_MAX)
        .map((e) => displayName(e.mouse.brand, e.mouse.model))
    : [];
  return {
    found: true as const,
    name: hit.name,
    status: "ranked" as const,
    ...(hit.kind === "variant"
      ? { sameShellAs: displayName(entry.mouse.brand, entry.mouse.model) }
      : {}),
    band: shown.band,
    bandKey: shown.bandKey,
    meaning: shown.meaning,
    why: shown.why,
    whyKeys: shown.whyKeys,
    watchOut: shown.watchOut,
    watchOutKeys: shown.watchOutKeys,
    watchOutLevels: shown.watchOutLevels,
    alternatives,
    // The band word the alternatives share (「非常適合你」 or the good one),
    // so the assistant never promises more than they are. The card does not
    // draw it: it shows only 「更合手的選擇：」 and the names, which is true
    // for either band (the checked mouse is fair or poor).
    // candidate, 未拍板 (2026-12-15)
    alternativesBand: altBand ? BAND_COPY.bands[altBand].label : null,
    scoresHiddenNote: scoresHiddenNoteOf(fit.coverage, true),
    page: shown.page,
    image: shown.image,
    note: BAND_COPY.provisional,
    researchHint: RESEARCH_HINT,
  };
}
