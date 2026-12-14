import type { FitEntry, FitResponse } from "@/lib/contracts/fit";
import type { Locale } from "@/lib/contracts/locale";
import { resultsScreensCopy } from "@/lib/copy/results-screens";
import { dimensionDelta, formatMmValue, formatSignedMmValue } from "./format";

type Targets = FitResponse["targets"];

export interface TargetDeltaRow {
  key: keyof Targets;
  label: "rowLength" | "rowGripWidth" | "rowHeight";
  targetMm: number;
  /** The width the engine judged for the grip-width row; the listed dimension otherwise. */
  actualMm: number;
  deltaMm: number;
  /** True when `actualMm` is the engine's effective grip width and differs from the listed width. */
  adjusted: boolean;
}

/**
 * Below this gap (mm) the effective and listed widths read as the same at the
 * table's one decimal, so no note is shown. Display rounding only, not a cut
 * on the fit.
 */
const SAME_WIDTH_MM = 0.05;

function finiteParam(
  params: Record<string, number>,
  key: string,
): number | undefined {
  const value = params[key];
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/**
 * The three rows of 「你的理想尺寸與這支滑鼠的比較」. Length and height are the
 * listed dimension minus the target. Grip width is what the engine judged
 * (demo prep 2026-12-15, candidate, 未拍板 (2026-12-15)): the EFFECTIVE width,
 * after the side-curvature and ergonomic thumb-rest corrections
 * (`scoreGripWidth*` in src/server/fit/subscores*.ts), read from the
 * sub-score's own `params` (`effectiveWidthMm`, `deltaMm`) so the sign agrees
 * with the engine and with the 「握寬」 sentence. An entry without those
 * params (an old stored fit, a hand-made fixture) falls back to the listed
 * width, as before.
 */
export function targetDeltaRows(
  targets: Targets,
  entry: Pick<FitEntry, "mouse" | "subscores">,
): TargetDeltaRow[] {
  const { mouse } = entry;
  const plain = (
    key: "lengthMm" | "heightMm",
    label: "rowLength" | "rowHeight",
  ): TargetDeltaRow => ({
    key,
    label,
    targetMm: targets[key],
    actualMm: mouse[key],
    deltaMm: dimensionDelta(mouse[key], targets[key]),
    adjusted: false,
  });

  const params = entry.subscores.gripWidth.reason.params;
  const effectiveMm = finiteParam(params, "effectiveWidthMm");
  const engineDeltaMm = finiteParam(params, "deltaMm");
  const width: TargetDeltaRow =
    effectiveMm === undefined
      ? {
          key: "gripWidthMm",
          label: "rowGripWidth",
          targetMm: targets.gripWidthMm,
          actualMm: mouse.widthMm,
          deltaMm: dimensionDelta(mouse.widthMm, targets.gripWidthMm),
          adjusted: false,
        }
      : {
          key: "gripWidthMm",
          label: "rowGripWidth",
          targetMm: targets.gripWidthMm,
          actualMm: effectiveMm,
          deltaMm:
            engineDeltaMm ?? dimensionDelta(effectiveMm, targets.gripWidthMm),
          adjusted: Math.abs(effectiveMm - mouse.widthMm) >= SAME_WIDTH_MM,
        };

  return [
    plain("lengthMm", "rowLength"),
    width,
    plain("heightMm", "rowHeight"),
  ];
}

/**
 * "Your ideal mouse" targets next to this mouse's dimensions, with the
 * actual-minus-target delta. The grip-width row uses the engine's effective
 * width (`targetDeltaRows`), and a short note says so when it differs from
 * the listed width.
 */
export function TargetDeltas({
  targets,
  entry,
  language,
}: {
  targets: Targets;
  entry: Pick<FitEntry, "mouse" | "subscores">;
  language: Locale;
}) {
  const copy = resultsScreensCopy(language).targetDeltas;
  const rows = targetDeltaRows(targets, entry);
  const adjusted = rows.some((row) => row.adjusted);
  return (
    <>
      <table className="results-targetDeltas">
        <caption>{copy.caption}</caption>
        <thead>
          <tr>
            <th scope="col">{copy.dimension}</th>
            <th scope="col">{copy.ideal}</th>
            <th scope="col">{copy.thisMouse}</th>
            <th scope="col">{copy.diff}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ key, label, targetMm, actualMm, deltaMm }) => (
            <tr key={key}>
              <th scope="row">{copy[label]}</th>
              <td className="results-tabularNum">{formatMmValue(targetMm)}</td>
              <td className="results-tabularNum">{formatMmValue(actualMm)}</td>
              <td className="results-tabularNum">
                {formatSignedMmValue(deltaMm)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {adjusted && (
        <p className="results-targetDeltas-note">{copy.gripWidthNote}</p>
      )}
    </>
  );
}
