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
 * the assistant and the results page say the same thing.
 */
import type {
  FitEntry,
  FitResponse,
  GripStyle,
  ReasonCode,
  Subscore,
} from "../../lib/contracts/fit";
import { SUBSCORES } from "../../lib/contracts/fit";
import type { HandMeasurements } from "../../lib/contracts/measurement";
import { zhTW as BAND_COPY } from "../../lib/copy/fit-bands";
import { RESULTS_PAGE_COPY } from "../../lib/copy/results-page";
import { bandOf } from "../../lib/fit/bands";
import {
  NEGATIVE_REASON_CODES,
  POSITIVE_REASON_CODES,
} from "../analysis/reasonText";

const HAND_COPY = RESULTS_PAGE_COPY["zh-TW"];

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

export const SCORES_HIDDEN_NOTE =
  "你的手長超出目錄裡滑鼠的長度範圍，這次只列出順序，不標分級。";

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
) {
  const days = Math.max(
    0,
    Math.floor((now.getTime() - scan.scannedAt.getTime()) / 86_400_000),
  );
  return {
    hasProfile: true as const,
    scannedOn: taipeiDate(scan.scannedAt),
    daysSinceScan: days,
    suggestRescan: days > RESCAN_AFTER_DAYS,
    hand: HAND_ZH[fit.hand],
    handType: handTypeLabelZh(fit),
    grip: {
      used: GRIP_ZH[fit.gripStyle.used],
      source: fit.gripStyle.stated ? "使用者自己選的" : "依手型推估",
    },
    measurementsMm: {
      handLength: Math.round(measurements.handLengthMm),
      palmWidth: Math.round(measurements.palmWidthMm),
    },
    typedByHand: scan.calibrationMethod === "manual-entry",
    note: BAND_COPY.provisional,
  };
}

function displayName(brand: string, model: string): string {
  return `${brand} ${model}`;
}

/** The entry's reason codes, strongest weight first. */
function codesOf(entry: FitEntry): { code: ReasonCode; weight: number }[] {
  return SUBSCORES.map((k: Subscore) => ({
    code: entry.subscores[k].reason.code,
    weight: entry.subscores[k].weight,
  })).sort((a, b) => b.weight - a.weight);
}

function bandWords(entry: FitEntry, scoresHidden: boolean) {
  if (scoresHidden) return { band: null, meaning: null };
  const band = bandOf(entry.total);
  if (!band) return { band: null, meaning: null };
  return {
    band: BAND_COPY.bands[band].label,
    meaning: BAND_COPY.bands[band].meaning,
  };
}

export function presentEntry(
  entry: FitEntry,
  scoresHidden: boolean,
  siteOrigin: string,
) {
  const codes = codesOf(entry);
  const why = codes
    .filter((c) => POSITIVE_REASON_CODES.has(c.code))
    .slice(0, 2)
    .map((c) => BAND_COPY.impact[c.code]);
  const watchOut = codes
    .filter((c) => NEGATIVE_REASON_CODES.has(c.code))
    .slice(0, 1)
    .map((c) => BAND_COPY.impact[c.code]);
  return {
    name: displayName(entry.mouse.brand, entry.mouse.model),
    ...bandWords(entry, scoresHidden),
    why,
    watchOut,
    sameShell: (entry.variants ?? []).map((v) =>
      displayName(entry.mouse.brand, v.model),
    ),
    connectivity:
      entry.mouse.connectivity === "wireless"
        ? "無線"
        : entry.mouse.connectivity === "wired"
          ? "有線"
          : null,
    page: `${siteOrigin}/mice/${encodeURIComponent(entry.mouse.slug)}`,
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
) {
  const scoresHidden = fit.coverage?.lengthOutOfRange === true;
  const limit = Math.min(
    RECOMMEND_MAX_LIMIT,
    Math.max(1, opts.limit ?? RECOMMEND_DEFAULT_LIMIT),
  );
  const items = fit.results
    .filter((e) => matchesFilters(e, opts))
    .slice(0, limit)
    .map((e) => presentEntry(e, scoresHidden, siteOrigin));
  return {
    handType: handTypeLabelZh(fit),
    gripUsed: GRIP_ZH[fit.gripStyle.used],
    items,
    scoresHiddenNote: scoresHidden ? SCORES_HIDDEN_NOTE : null,
    reminder:
      "這是依手型的估算，不是購買建議；如果你現在的滑鼠用得順手，不一定要換。",
    note: BAND_COPY.provisional,
  };
}

/** Lower case, letters and digits only: "G Pro X Superlight 2" → "gproxsuperlight2". */
export function normaliseName(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

interface Candidate {
  full: string;
  model: string;
  name: string;
  kind: "ranked" | "variant" | "excluded";
  entry?: FitEntry;
  exclusion?: FitResponse["excluded"][number];
}

function candidatesOf(fit: FitResponse): Candidate[] {
  const out: Candidate[] = [];
  for (const e of fit.results) {
    const name = displayName(e.mouse.brand, e.mouse.model);
    out.push({
      full: normaliseName(name),
      model: normaliseName(e.mouse.model),
      name,
      kind: "ranked",
      entry: e,
    });
    for (const v of e.variants ?? []) {
      const vname = displayName(e.mouse.brand, v.model);
      out.push({
        full: normaliseName(vname),
        model: normaliseName(v.model),
        name: vname,
        kind: "variant",
        entry: e,
      });
    }
  }
  for (const x of fit.excluded) {
    const name = displayName(x.brand, x.model);
    out.push({
      full: normaliseName(name),
      model: normaliseName(x.model),
      name,
      kind: "excluded",
      exclusion: x,
    });
  }
  return out;
}

/**
 * The catalogue entry a typed name means: an exact match on brand + model or
 * on the model alone first; otherwise the single entry whose name contains the
 * query, or is contained in it, with the closest length. Null when nothing (or
 * nothing unambiguous) matches.
 */
export function findMouse(fit: FitResponse, query: string): Candidate | null {
  const q = normaliseName(query);
  if (q.length < 2) return null;
  const all = candidatesOf(fit);
  const exact = all.find((c) => c.full === q || c.model === q);
  if (exact) return exact;
  const partial = all.filter(
    (c) =>
      c.full.includes(q) ||
      c.model.includes(q) ||
      (c.model.length >= 3 && q.includes(c.model)),
  );
  if (partial.length === 0) return null;
  partial.sort(
    (a, b) =>
      Math.abs(a.full.length - q.length) - Math.abs(b.full.length - q.length),
  );
  return partial[0] ?? null;
}

/** Up to `n` catalogue names sharing the most characters in order with the query. */
export function similarNames(fit: FitResponse, query: string, n = 3): string[] {
  const q = normaliseName(query);
  const score = (s: string) => {
    // Longest common substring length: cheap and good enough for typos.
    let best = 0;
    for (let i = 0; i < q.length; i++) {
      for (let j = i + 1; j <= q.length; j++) {
        if (j - i > best && s.includes(q.slice(i, j))) best = j - i;
      }
    }
    return best;
  };
  return candidatesOf(fit)
    .map((c) => ({ name: c.name, s: score(c.full) }))
    .filter((c) => c.s >= 3)
    .sort((a, b) => b.s - a.s)
    .slice(0, n)
    .map((c) => c.name);
}

export function buildCheckFit(
  fit: FitResponse,
  query: string,
  siteOrigin: string,
) {
  const scoresHidden = fit.coverage?.lengthOutOfRange === true;
  const hit = findMouse(fit, query);
  if (!hit) {
    return {
      found: false as const,
      query,
      message: "目錄裡找不到這支滑鼠，可能是名稱不同，或還沒收錄。",
      didYouMean: similarNames(fit, query),
    };
  }
  if (hit.kind === "excluded" && hit.exclusion) {
    return {
      found: true as const,
      name: hit.name,
      status: "excluded" as const,
      reason: EXCLUSION_ZH[hit.exclusion.reason],
    };
  }
  const entry = hit.entry as FitEntry;
  const shown = presentEntry(entry, scoresHidden, siteOrigin);
  const band = scoresHidden ? null : bandOf(entry.total);
  const weak = band === "fair" || band === "poor";
  const alternatives = weak
    ? fit.results
        .filter((e) => e !== entry && bandOf(e.total) === "very_good")
        .slice(0, 2)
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
    meaning: shown.meaning,
    why: shown.why,
    watchOut: shown.watchOut,
    alternatives,
    scoresHiddenNote: scoresHidden ? SCORES_HIDDEN_NOTE : null,
    page: shown.page,
    note: BAND_COPY.provisional,
  };
}
