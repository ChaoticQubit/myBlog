"use client";

import { useEffect, useState } from "react";

export type CompareOutputView = { label: string; caption: string; text: string };

export type OutputCompareProps = {
  title: string;
  explanation: string;
  outputs: readonly [CompareOutputView, CompareOutputView];
};

/**
 * Two reviewed, pre-rendered outputs of the same diagram. Without script both
 * stay on the page, one after the other, and both print. Once the page is
 * interactive a switch shows one at a time, never changing the text itself.
 */
export function OutputCompare({ title, explanation, outputs }: OutputCompareProps) {
  const [enhanced, setEnhanced] = useState(false);
  const [shown, setShown] = useState(0);
  useEffect(() => setEnhanced(true), []);
  return (
    <div className="compare">
      <p className="compare-title">{title}</p>
      {enhanced ? (
        <fieldset className="compare-switch">
          <legend className="sr-only">Choose an output</legend>
          {outputs.map((output, index) => (
            <button
              key={output.label}
              type="button"
              className="icon-button"
              aria-pressed={shown === index}
              onClick={() => setShown(index)}
            >
              {output.label}
            </button>
          ))}
        </fieldset>
      ) : null}
      <div className="compare-outputs">
        {outputs.map((output, index) => (
          <figure
            key={output.label}
            className="compare-output"
            hidden={enhanced && shown !== index}
          >
            <figcaption>
              <strong>{output.label}.</strong> {output.caption}
            </figcaption>
            <pre className="compare-text">{output.text}</pre>
          </figure>
        ))}
      </div>
      <p className="compare-explanation">{explanation}</p>
    </div>
  );
}
