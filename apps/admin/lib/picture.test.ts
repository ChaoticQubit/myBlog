import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { LIMITS, planWidths, processPicture, REFUSALS, type Variant, WIDTHS } from "./picture.ts";

type Format = "jpeg" | "png" | "webp" | "avif";
type Colour = { r: number; g: number; b: number; alpha?: number };

const RED = { r: 200, g: 30, b: 40 };

const solid = (width: number, height: number, background: Colour = RED) =>
  sharp({
    create: { width, height, channels: background.alpha === undefined ? 3 : 4, background },
  });

const encoded = (format: Format, width = 64, height = 48) =>
  solid(width, height).toFormat(format).toBuffer();

async function accepted(bytes: Buffer): Promise<readonly Variant[]> {
  const result = await processPicture(bytes);
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return result.variants;
}

const refusal = async (bytes: Buffer) => {
  const result = await processPicture(bytes);
  return result.ok ? "accepted" : result.reason;
};

const pixel = async (bytes: Buffer, left: number, top: number) => [
  ...(await sharp(bytes).extract({ left, top, width: 1, height: 1 }).raw().toBuffer()),
];

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}

function declaring(png: Buffer, width: number, height: number): Buffer {
  const header = Buffer.from(png.subarray(16, 29));
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  return Buffer.concat([png.subarray(0, 8), chunk("IHDR", header), png.subarray(33)]);
}

const ftyp = (...brands: string[]) => {
  const box = Buffer.alloc(12 + 4 * brands.length);
  box.writeUInt32BE(box.length, 0);
  box.write(`ftyp${brands[0]}`, 4, "latin1");
  box.write(brands.slice(1).join(""), 16, "latin1");
  return Buffer.concat([box, randomBytes(64)]);
};

const twoFrames = (format: "webp" | "gif") => {
  const frames = Buffer.concat([Buffer.alloc(8 * 8 * 3, 0), Buffer.alloc(8 * 8 * 3, 255)]);
  return sharp(frames, { raw: { width: 8, height: 16, channels: 3, pageHeight: 8 } })
    .toFormat(format)
    .toBuffer();
};

const noise = (width: number, height: number) =>
  sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } });

describe("which files are taken", () => {
  test.each(["jpeg", "png", "webp", "avif"] as const)("%s is taken and kept as WebP", async (f) => {
    const [only, ...more] = await accepted(await encoded(f));
    expect(more).toEqual([]);
    expect(only).toMatchObject({ width: 64, height: 48 });
    expect((await sharp(only?.bytes).metadata()).format).toBe("webp");
    expect(only?.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  test("the bytes decide, so a wrong extension or sent type changes nothing", async () => {
    expect(await refusal(Buffer.from("this is not a picture.jpg"))).toBe(REFUSALS.unknown);
    expect((await accepted(await encoded("png"))).length).toBe(1);
  });

  test.each([
    ["SVG", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), "svg"],
    ["SVG behind an XML head", Buffer.from('\ufeff <?xml version="1.0"?><svg/>'), "svg"],
    ["HEIC", ftyp("heic", "mif1", "heic"), "heic"],
    ["HEIF", ftyp("mif1", "mif1", "heic"), "heic"],
    ["moving AVIF", ftyp("avis", "avif", "avis"), "animated"],
    ["a PDF", Buffer.from("%PDF-1.7 sample"), "unknown"],
    ["nothing", Buffer.alloc(0), "empty"],
  ] as const)("%s is refused with its sentence", async (_, bytes, key) => {
    expect(await refusal(bytes)).toBe(REFUSALS[key]);
  });

  test("GIF, moving WebP and moving PNG are refused", async () => {
    expect(await refusal(await twoFrames("gif"))).toBe(REFUSALS.gif);
    expect(await refusal(await twoFrames("webp"))).toBe(REFUSALS.animated);
    const still = await encoded("png");
    const control = chunk("acTL", Buffer.from([0, 0, 0, 2, 0, 0, 0, 0]));
    const moving = Buffer.concat([still.subarray(0, 33), control, still.subarray(33)]);
    expect(await refusal(moving)).toBe(REFUSALS.animated);
  });

  test("every refusal is one plain sentence that says what to do", () => {
    for (const sentence of Object.values(REFUSALS)) {
      expect(sentence).toMatch(/^[A-Z].*\. .*(send|Send).*\.$/);
    }
  });
});

describe("broken and hostile pictures", () => {
  test.each(["jpeg", "png", "webp", "avif"] as const)("a cut off %s is refused", async (f) => {
    const whole = await noise(200, 200).toFormat(f).toBuffer();
    expect(await refusal(whole.subarray(0, Math.floor(whole.length * 0.6)))).toBe(REFUSALS.damaged);
  });

  test("a picture that claims more than it holds is refused", async () => {
    const small = await encoded("png", 10, 10);
    expect(await refusal(declaring(small, 2000, 2000))).toBe(REFUSALS.damaged);
    expect(await refusal(declaring(small, 60_000, 60_000))).toBe(REFUSALS.pixels);
  });

  test("a decompression bomb is refused before it is opened", async () => {
    const bomb = await solid(9000, 9000).png({ compressionLevel: 9 }).toBuffer();
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(await refusal(bomb)).toBe(REFUSALS.pixels);
  }, 60_000);

  test("a side over the limit is refused and one at the limit is taken", async () => {
    expect(await refusal(await encoded("png", LIMITS.side + 1, 4))).toBe(REFUSALS.side);
    const widest = await accepted(await encoded("png", LIMITS.side, 4));
    expect(widest.map((v) => v.width)).toEqual([...WIDTHS]);
    expect(widest.every((v) => v.height >= 1)).toBe(true);
  });

  test("work that runs out of time is refused", async () => {
    const result = await processPicture(await encoded("jpeg"), 0);
    expect(result).toEqual({ ok: false, reason: REFUSALS.slow });
  });

  test("too much to store and work past its time limit are both refused", async () => {
    const huge = await noise(2000, 9900).jpeg({ quality: 100 }).toBuffer();
    expect(await refusal(huge)).toBe(REFUSALS.stored);
    expect(await processPicture(huge, 200)).toEqual({ ok: false, reason: REFUSALS.slow });
  }, 120_000);
});

describe("what is kept", () => {
  test("three widths, never larger than the picture", async () => {
    expect(WIDTHS).toEqual([688, 1376, 1974]);
    expect(planWidths(1)).toEqual([1]);
    expect(planWidths(688)).toEqual([688]);
    expect(planWidths(900)).toEqual([688, 900]);
    expect(planWidths(1400)).toEqual([688, 1376, 1400]);
    expect(planWidths(6000)).toEqual([688, 1376, 1974]);
    expect(() => planWidths(0)).toThrow("a picture has a width");
    expect(() => planWidths(1.5)).toThrow("a picture has a width");
  });

  test("a tiny and a large picture", async () => {
    const tiny = await accepted(await encoded("png", 1, 1));
    expect(tiny).toMatchObject([{ width: 1, height: 1 }]);
    const large = await accepted(await encoded("jpeg", 6000, 4000));
    expect(large.map(({ width, height }) => [width, height])).toEqual([
      [688, 459],
      [1376, 917],
      [1974, 1316],
    ]);
  }, 60_000);

  test("the same picture gives the same bytes every time", async () => {
    const source = await noise(900, 600).jpeg().toBuffer();
    const first = await accepted(source);
    const second = await accepted(source);
    expect(second.map((v) => v.hash)).toEqual(first.map((v) => v.hash));
  });

  test("a picture is turned upright by its orientation tag", async () => {
    const half = await solid(20, 20, { r: 0, g: 0, b: 255 }).png().toBuffer();
    const sideways = await solid(40, 20)
      .composite([{ input: half, left: 20, top: 0 }])
      .withMetadata({ orientation: 6 })
      .jpeg({ quality: 100, chromaSubsampling: "4:4:4" })
      .toBuffer();
    const [upright] = await accepted(sideways);
    expect(upright).toMatchObject({ width: 20, height: 40 });
    const [topRed] = await pixel(upright?.bytes as Buffer, 10, 5);
    const [bottomRed] = await pixel(upright?.bytes as Buffer, 10, 35);
    expect(topRed).toBeGreaterThan(150);
    expect(bottomRed).toBeLessThan(60);
  });

  test.each(["jpeg", "png", "webp", "avif"] as const)(
    "place, camera, comments and profile are gone from a %s",
    async (format) => {
      const marked = await solid(1600, 900)
        .withExif({
          IFD0: { Make: "SECRETMAKE", Model: "SECRETMODEL", ImageDescription: "SECRETWORDS" },
          IFD2: { DateTimeOriginal: "2001:02:03 04:05:06" },
          IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 30/1 26/1", GPSMapDatum: "SECRETDATUM" },
        })
        .withXmp('<?xpacket begin=""?><x:xmpmeta xmlns:x="adobe:ns:meta/">SECRETXMP</x:xmpmeta>')
        .withIccProfile("p3")
        .toFormat(format)
        .toBuffer();
      const before = await sharp(marked).metadata();
      expect(before.exif?.includes("SECRETDATUM")).toBe(true);
      expect(before.icc).toBeDefined();
      for (const { bytes } of await accepted(marked)) {
        for (const trace of ["SECRET", "2001:02:03", "Exif", "EXIF", "ICCP", "XMP ", "xmpmeta"]) {
          expect(bytes.includes(trace)).toBe(false);
        }
        const after = await sharp(bytes).metadata();
        expect([after.exif, after.icc, after.xmp, after.orientation]).toEqual([
          undefined,
          undefined,
          undefined,
          undefined,
        ]);
        expect(after.space).toBe("srgb");
      }
    },
    60_000,
  );

  test("a JPEG comment is gone", async () => {
    const plain = await encoded("jpeg");
    const comment = Buffer.from("SECRETCOMMENT");
    const head = Buffer.from([0xff, 0xfe, 0, comment.length + 2]);
    const marked = Buffer.concat([plain.subarray(0, 2), head, comment, plain.subarray(2)]);
    const [only] = await accepted(marked);
    expect(only?.bytes.includes("SECRET")).toBe(false);
  });

  test("colours of a wide gamut picture are converted, not reread", async () => {
    const green = { r: 0, g: 200, b: 0 };
    const tagged = await solid(8, 8, green).withIccProfile("p3").png().toBuffer();
    const stored = await sharp(tagged).keepIccProfile().raw().toBuffer();
    expect(stored[0]).toBeGreaterThan(40);
    const [only] = await accepted(tagged);
    const [r, g, b] = await pixel(only?.bytes as Buffer, 4, 4);
    expect(r).toBeLessThan(20);
    expect(Math.abs((g as number) - 200)).toBeLessThan(8);
    expect(b).toBeLessThan(20);
  });

  test.each(["png", "webp", "avif"] as const)("transparency of a %s is kept", async (format) => {
    const clear = await solid(32, 32, { r: 0, g: 0, b: 0, alpha: 0 }).toFormat(format).toBuffer();
    const [only] = await accepted(clear);
    expect((await sharp(only?.bytes).metadata()).hasAlpha).toBe(true);
    expect((await pixel(only?.bytes as Buffer, 16, 16))[3]).toBe(0);
  });
});
