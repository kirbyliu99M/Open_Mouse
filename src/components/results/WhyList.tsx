import type { FitCoverage, FitEntry } from "@/lib/contracts/fit";
import { en as enBands, zhTW as zhBands } from "@/lib/copy/fit-bands";
import { RESULTS_PAGE_COPY } from "@/lib/copy/results-page";
import type { Locale } from "@/lib/contracts/locale";
import {
  CAVEAT_LEVELS,
  caveatSentence,
  reasonSentence,
  reasonsOf,
  shownCaveats,
} from "@/lib/results/caveats";

const BAND_COPY = { "zh-TW": zhBands, en: enBands } as const;

/** Reasons under 「為什麼是這支」; the connector shows the first two of the same list. */
export const WHY_MAX = 3;

/**
 * "Why this mouse": the reasons of the shared rule (`reasonsOf` in
 * `src/lib/results/caveats.ts`; at most `WHY_MAX`), one line each: the
 * strongest POSITIVE sub-scores with their `impact` sentence, or, for a good /
 * very good pick with none, one near reason with its `impactNear` sentence
 * (2026-12-14, candidate, 未拍板). A caveat never appears here: it goes to
 * `CaveatList`, which leaves the near reason's sub-score out. Deterministic:
 * it never calls the written analysis, so it is the same on every page. No
 * numbers of its own. `coverage` is the response's (`FitResponse.coverage`):
 * out of the catalogue's length range no length reason is listed (2026-12-15,
 * candidate, 未拍板), the same call the connector and the analysis make.
 */
export function WhyList({
  entry,
  language,
  coverage,
}: {
  entry: FitEntry;
  language: Locale;
  coverage?: FitCoverage;
}) {
  const reasons = reasonsOf(entry, coverage).slice(0, WHY_MAX);
  if (reasons.length === 0) return null;
  const copy = RESULTS_PAGE_COPY[language];
  return (
    <section className="results-why" aria-labelledby="results-why-heading">
      <h2 id="results-why-heading" className="results-why-heading">
        {copy.whyHeading}
      </h2>
      <ul className="results-why-list">
        {reasons.map((reason) => (
          <li key={reason.subscore} data-subscore={reason.subscore}>
            <span className="results-why-label">
              {copy.subscoreShort[reason.subscore]}
            </span>
            <span className="results-why-text">
              {reasonSentence(reason, BAND_COPY[language])}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * 「要注意」 then 「小提醒」: the caveats of the shared rule
 * (`src/lib/results/caveats.ts`), the same list and sentences as the
 * connector's watchOut. Reuses the why list's styles; no new visual language.
 * 2026-12-14, candidate (未拍板). Takes the same `coverage` as `WhyList`, so
 * the near reason it leaves out is the one `WhyList` shows (2026-12-15).
 */
export function CaveatList({
  entry,
  language,
  coverage,
}: {
  entry: FitEntry;
  language: Locale;
  coverage?: FitCoverage;
}) {
  const caveats = shownCaveats(entry, coverage);
  if (caveats.length === 0) return null;
  const copy = RESULTS_PAGE_COPY[language];
  const bands = BAND_COPY[language];
  return (
    <>
      {CAVEAT_LEVELS.map((level) => {
        const items = caveats.filter((c) => c.level === level);
        if (items.length === 0) return null;
        const id = `results-caveat-heading-${level}`;
        return (
          <section
            key={level}
            className="results-caveats"
            data-level={level}
            aria-labelledby={id}
          >
            <h2 id={id} className="results-caveat-heading">
              {bands.caveatLabel[level]}
            </h2>
            <ul className="results-caveat-list">
              {items.map((c) => (
                <li
                  key={c.subscore}
                  data-subscore={c.subscore}
                  data-level={c.level}
                >
                  <span className="results-why-label">
                    {copy.subscoreShort[c.subscore]}
                  </span>
                  <span className="results-why-text">
                    {caveatSentence(c, bands)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}
