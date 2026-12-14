"use client";

import { useRef, useState } from "react";
import type { FitResponse } from "@/lib/contracts/fit";
import type { Locale } from "@/lib/contracts/locale";
import { resultsAdditionsCopy } from "@/lib/copy/results-additions";
import {
  buildPassportText,
  passportHandOf,
  type PassportHand,
} from "@/lib/results/passportText";
import { fetchScanMeasurements } from "@/components/viewer/fetchMeasurements";

type Phase = "idle" | "loading" | "copied" | "copyFailed" | "loadFailed";

interface HandFacts {
  hand: PassportHand;
  scannedAt: Date | null;
  typedByHand: boolean;
}

/** Thrown inside the copy when the hand data could not be read. */
class LoadFailed extends Error {}

/**
 * 「複製手型護照」 (demo prep 2026-12-15; candidate, 未拍板): copies a short
 * plain text (`buildPassportText`) the person can paste into any AI. The
 * hand numbers and scan date are read once from the measurements route, on
 * the first click, and kept for later clicks.
 *
 * Where the browser allows it, the clipboard write starts inside the click
 * with a pending `ClipboardItem`, so Safari keeps the user gesture while the
 * data loads; otherwise it waits for the data and calls `writeText`. If the
 * clipboard refuses, the text is shown in a read-only box to select by hand
 * (the error-photo code and the device link do the same).
 */
export function PassportCopyButton({
  scanId,
  response,
  language,
}: {
  scanId: string;
  response: FitResponse;
  language: Locale;
}) {
  const copy = resultsAdditionsCopy(language).passport;
  const [phase, setPhase] = useState<Phase>("idle");
  const [fallbackText, setFallbackText] = useState<string | null>(null);
  const facts = useRef<HandFacts | null>(null);

  async function loadFacts(): Promise<HandFacts> {
    if (facts.current) return facts.current;
    const outcome = await fetchScanMeasurements(scanId);
    if (outcome.status !== "ready") throw new LoadFailed();
    facts.current = passportHandOf(outcome.response);
    return facts.current;
  }

  async function makeText(): Promise<string> {
    const { hand, scannedAt, typedByHand } = await loadFacts();
    return buildPassportText({
      fit: response,
      hand,
      scannedAt,
      typedByHand,
      language,
    });
  }

  async function onClick() {
    if (phase === "loading") return;
    setPhase("loading");
    setFallbackText(null);
    const textPromise = makeText();
    // Settles the promise for the branches that never await it.
    textPromise.catch(() => {});
    try {
      const clipboard =
        typeof navigator === "undefined" ? undefined : navigator.clipboard;
      if (clipboard?.write && typeof ClipboardItem !== "undefined") {
        await clipboard.write([
          new ClipboardItem({
            "text/plain": textPromise.then(
              (text) => new Blob([text], { type: "text/plain" }),
            ),
          }),
        ]);
      } else if (clipboard?.writeText) {
        await clipboard.writeText(await textPromise);
      } else {
        throw new Error("No clipboard.");
      }
      setPhase("copied");
    } catch {
      try {
        // The data loaded but the clipboard refused: show it to select.
        setFallbackText(await textPromise);
        setPhase("copyFailed");
      } catch {
        setPhase("loadFailed");
      }
    }
  }

  const status =
    phase === "copied"
      ? copy.copied
      : phase === "copyFailed"
        ? copy.copyFailed
        : phase === "loadFailed"
          ? copy.loadFailed
          : "";

  return (
    <section className="results-passport" data-testid="passport-copy">
      <button
        type="button"
        className="button-secondary results-passport-button"
        aria-disabled={phase === "loading" || undefined}
        onClick={() => void onClick()}
      >
        {phase === "loading" ? copy.preparing : copy.button}
      </button>
      <p className="results-passport-hint">{copy.hint}</p>
      <p role="status" aria-live="polite" className="results-passport-status">
        {status}
      </p>
      {fallbackText !== null && (
        <textarea
          className="results-passport-text"
          aria-label={copy.textLabel}
          readOnly
          rows={8}
          value={fallbackText}
          onFocus={(event) => event.currentTarget.select()}
        />
      )}
    </section>
  );
}
