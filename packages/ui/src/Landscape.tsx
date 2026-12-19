import { buildEngraving } from "./lib/engraving";

const DRAWING = buildEngraving();

/**
 * Decorative hatched mountain drawing with a sun and birds.
 * Colors come from theme tokens through CSS classes.
 */
export function Landscape() {
  return (
    <svg
      className="landscape"
      viewBox="0 0 360 200"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <clipPath id="landscape-clip">
          <ellipse cx="180" cy="103" rx="161" ry="85" />
        </clipPath>
      </defs>
      <g clipPath="url(#landscape-clip)">
        <circle className="landscape-sun" cx="219" cy="68" r="42" />
        {DRAWING.sky.map((d) => (
          <path key={d} className="landscape-sky" d={d} strokeWidth=".75" />
        ))}
        {DRAWING.ridges.map((ridge) => (
          <g key={ridge.weight}>
            <path className="landscape-ridge" d={ridge.outline} strokeWidth=".85" />
            <path className="landscape-hatch" d={ridge.hatch} strokeWidth={ridge.weight} />
          </g>
        ))}
      </g>
      <path className="landscape-birds" d={DRAWING.birds} strokeWidth="1.4" />
    </svg>
  );
}
