import { ImageResponse } from "next/og";
import { SITE_NAME } from "./site";

export const CARD_SIZE = { width: 1200, height: 630 } as const;
export const CARD_TYPE = "image/png";
const MAX_TITLE = 120;

/**
 * Draws a 1200 by 630 social card from the site name and one title. Uses the
 * font bundled with next/og, so a build fetches nothing.
 */
export function card(title: string, name: string = SITE_NAME): ImageResponse {
  const shown = title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1)}…` : title;
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: 80,
        background: "#12100e",
        color: "#f3ede4",
      }}
    >
      <div style={{ fontSize: 36, color: "#b9ad9c" }}>{name}</div>
      <div style={{ fontSize: 72, lineHeight: 1.15 }}>{shown}</div>
    </div>,
    CARD_SIZE,
  );
}
