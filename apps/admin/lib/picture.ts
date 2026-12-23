import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import sharp from "sharp";

export const LIMITS = {
  receivedBytes: 25 * 1024 * 1024,
  storedBytes: 10 * 1024 * 1024,
  pixels: 50_000_000,
  side: 10_000,
  milliseconds: 30_000,
};

/** The text column at 43rem, the same column on a double density screen, and the wide image at 987px on one. */
export const WIDTHS = [688, 1376, 1974] as const;

const QUALITY = 85;

export const REFUSALS = {
  empty: "The file is empty. Choose a picture and send it again.",
  unknown:
    "This is not a picture the site can use. Save it as JPEG, PNG, WebP or AVIF and send that.",
  svg: "SVG files can carry scripts, so they are not taken. Export it as a PNG and send that.",
  heic: "This is an HEIC photo, as an iPhone saves them. Export it as JPEG and send that.",
  gif: "GIF files are not taken, moving or still. Save one frame as a PNG and send that.",
  animated: "Moving pictures are not taken. Save one still frame as a PNG or JPEG and send that.",
  damaged: "This picture is damaged or cut off. Export it again and send the new file.",
  pixels: "This picture is over 50 megapixels. Make it smaller and send it again.",
  side: "This picture is over 10,000 pixels on one side. Make it smaller and send it again.",
  slow: "This picture took too long to work on. Make it smaller and send it again.",
  stored: "This picture is too detailed to store. Make it smaller and send it again.",
} as const;

export type Variant = {
  readonly width: number;
  readonly height: number;
  readonly hash: string;
  readonly bytes: Buffer;
};

export type Processed =
  | { readonly ok: true; readonly variants: readonly Variant[] }
  | { readonly ok: false; readonly reason: string };

type Kind = "jpeg" | "png" | "webp" | "avif";

sharp.cache(false);

const HEIC_BRANDS = ["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1"];

function brandsOf(bytes: Buffer): string[] {
  if (bytes.toString("latin1", 4, 8) !== "ftyp") return [];
  const end = Math.min(bytes.readUInt32BE(0), bytes.length, 256);
  const brands = [bytes.toString("latin1", 8, 12)];
  for (let at = 16; at + 4 <= end; at += 4) brands.push(bytes.toString("latin1", at, at + 4));
  return brands;
}

function movingPng(bytes: Buffer): boolean {
  for (let at = 8; at + 8 <= bytes.length; at += 12 + bytes.readUInt32BE(at)) {
    const type = bytes.toString("latin1", at + 4, at + 8);
    if (type === "IDAT") return false;
    if (type === "acTL") return true;
  }
  return false;
}

function sniff(bytes: Buffer): Kind | keyof typeof REFUSALS {
  if (bytes.length === 0) return "empty";
  const head = bytes.toString("latin1", 0, 12);
  if (head.startsWith("\xff\xd8\xff")) return "jpeg";
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return movingPng(bytes) ? "animated" : "png";
  if (head.startsWith("RIFF") && head.endsWith("WEBP")) return "webp";
  if (head.startsWith("GIF8")) return "gif";
  const brands = brandsOf(bytes);
  if (brands.includes("avis")) return "animated";
  if (brands.includes("avif")) return "avif";
  if (brands.some((brand) => HEIC_BRANDS.includes(brand))) return "heic";
  const start = bytes
    .toString("utf8", 0, 1024)
    .replace(/^\ufeff/, "")
    .trimStart();
  return /^<(\?xml|svg|!doctype svg|!--)/i.test(start) ? "svg" : "unknown";
}

const isKind = (found: string): found is Kind => ["jpeg", "png", "webp", "avif"].includes(found);

export function planWidths(width: number): number[] {
  assert(Number.isInteger(width) && width > 0, "a picture has a width");
  const smaller = WIDTHS.filter((target) => target < width);
  return smaller.length === WIDTHS.length ? smaller : [...smaller, width];
}

const refuse = (key: keyof typeof REFUSALS): Processed => ({ ok: false, reason: REFUSALS[key] });

function whyFailed(error: unknown): Processed {
  const message = error instanceof Error ? error.message : "";
  if (message.includes("pixel limit")) return refuse("pixels");
  return refuse(message.includes("timeout") ? "slow" : "damaged");
}

async function encode(source: Buffer, kind: Kind, timeLimit: number): Promise<Processed> {
  const deadline = Date.now() + timeLimit;
  const found = await sharp(source, { limitInputPixels: false, failOn: "error" }).metadata();
  const agrees =
    kind === "avif"
      ? found.format === "heif" && found.compression === "av1"
      : found.format === kind;
  if (!agrees) return refuse("damaged");
  if ((found.pages ?? 1) > 1) return refuse("animated");
  const { width, height } = found.autoOrient;
  if (width * height > LIMITS.pixels) return refuse("pixels");
  if (width > LIMITS.side || height > LIMITS.side) return refuse("side");

  const variants: Variant[] = [];
  for (const target of planWidths(width)) {
    const left = deadline - Date.now();
    if (left <= 0) return refuse("slow");
    const { data, info } = await sharp(source, {
      limitInputPixels: LIMITS.pixels,
      failOn: "error",
      sequentialRead: true,
    })
      .autoOrient()
      .resize({ width: target, withoutEnlargement: true })
      .webp({ quality: QUALITY, smartSubsample: true })
      .timeout({ seconds: Math.ceil(left / 1000) })
      .toBuffer({ resolveWithObject: true });
    if (data.length > LIMITS.storedBytes) return refuse("stored");
    const hash = createHash("sha256").update(data).digest("hex");
    variants.push({ width: info.width, height: info.height, hash, bytes: data });
  }
  return { ok: true, variants };
}

/** Turns received bytes into the sizes to store: upright, sRGB, WebP and carrying no metadata. */
export async function processPicture(
  bytes: Buffer,
  timeLimit: number = LIMITS.milliseconds,
): Promise<Processed> {
  const kind = sniff(bytes);
  if (!isKind(kind)) return refuse(kind);
  try {
    return await encode(bytes, kind, timeLimit);
  } catch (error) {
    return whyFailed(error);
  }
}
