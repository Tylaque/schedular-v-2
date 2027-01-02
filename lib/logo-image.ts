import { createHash } from "node:crypto";
import sharp from "sharp";
import { fitLogo, LOGO_MAX_BYTES, LOGO_TOO_BIG, LOGO_WRONG_TYPE } from "@/lib/logo";

sharp.cache(false);
sharp.concurrency(1);

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPG = Buffer.from([0xff, 0xd8, 0xff]);
const MAX_PIXELS = 25_000_000;
// Three times the size it is shown at, so it stays sharp on phones.
const MAX_WIDTH = 540;
const MAX_HEIGHT = 160;
const WHITE = "#ffffff";
const DARK = "#111827";

export type ProcessedLogo = { image: Buffer<ArrayBuffer>; contentType: "image/png" | "image/jpeg"; width: number; height: number; version: string };

/** A message the person uploading can act on. */
export class LogoError extends Error {}

/**
 * Opens an uploaded file as a picture and makes a new, small one from it, so
 * nothing else in the file is ever kept. See-through logos get a plain
 * background, which keeps them readable in dark mode and in every mail app.
 */
export async function processLogo(input: Buffer): Promise<ProcessedLogo> {
  if (input.length > LOGO_MAX_BYTES) throw new LogoError(LOGO_TOO_BIG);
  const format = input.subarray(0, 8).equals(PNG) ? "png" : input.subarray(0, 3).equals(JPG) ? "jpeg" : null;
  if (!format) throw new LogoError(LOGO_WRONG_TYPE);
  try {
    return await remake(input, format);
  } catch (err) {
    if (err instanceof LogoError) throw err;
    if (/pixel limit/i.test(String(err))) throw new LogoError("This picture is too large. Please use one under 5,000 pixels wide and tall.");
    throw new LogoError("We couldn't open this picture. It may be damaged. Please save it again as a PNG or JPG and retry.");
  }
}

async function remake(input: Buffer, format: "png" | "jpeg"): Promise<ProcessedLogo> {
  const open = () => sharp(input, { limitInputPixels: MAX_PIXELS, failOn: "error" });
  if ((await open().metadata()).format !== format) throw new LogoError(LOGO_WRONG_TYPE);

  const { data, info } = await open()
    .autoOrient()
    .resize({ width: 1200, height: 1200, fit: "inside", withoutEnlargement: true })
    .toColourspace("srgb")
    .ensureAlpha()
    .raw({ depth: "uchar" })
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 4) throw new Error("unexpected picture layout");

  const look = inspect(data, info.width, info.height);
  if (!look) throw new LogoError("This picture is blank. Please choose another.");
  const { left, top, width, height, seeThrough, mostlyLight } = look;
  if (Math.max(width, height) < 48) throw new LogoError("This picture is too small to look sharp. Please use one at least 48 pixels wide.");
  if (Math.max(width / height, height / width) > 10) throw new LogoError("This picture is too long and thin to read. Please use a more compact version of the logo.");

  // See-through logos get a margin, so the background doesn't hug the edges.
  const pad = (size: { width: number; height: number }) => (seeThrough ? Math.max(4, Math.round(Math.min(size.width, size.height) * 0.12)) : 0);
  const space = pad(fitLogo({ width, height }, MAX_WIDTH, MAX_HEIGHT));
  const size = fitLogo({ width, height }, MAX_WIDTH - 2 * space, MAX_HEIGHT - 2 * space);
  const margin = Math.min(space, pad(size));
  const background = seeThrough && mostlyLight ? DARK : WHITE;

  const picture = sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
    .extract({ left, top, width, height })
    .resize({ ...size, fit: "fill" })
    .flatten({ background })
    .extend({ top: margin, bottom: margin, left: margin, right: margin, background });
  const image = Buffer.from(await (format === "png"
    ? picture.png({ palette: true, quality: 95, effort: 7 })
    : picture.jpeg({ quality: 90, chromaSubsampling: "4:4:4" })).toBuffer());
  return {
    image,
    contentType: format === "png" ? "image/png" : "image/jpeg",
    width: size.width + 2 * margin,
    height: size.height + 2 * margin,
    version: createHash("sha256").update(image).digest("hex").slice(0, 10),
  };
}

/**
 * The part of the picture that shows, and whether its outline is light enough to
 * vanish on white. Only the outline counts: white letters inside a coloured
 * badge are fine on white.
 */
function inspect(px: Buffer, w: number, h: number) {
  const alpha = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : px[(y * w + x) * 4 + 3]);
  let left = w, top = h, right = -1, bottom = -1, seeThrough = false, edge = 0, light = 0, dark = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const a = alpha(x, y);
      if (a < 250) seeThrough = true;
      if (a < 10) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
      if (a < 200 || (alpha(x - 2, y) > 60 && alpha(x + 2, y) > 60 && alpha(x, y - 2) > 60 && alpha(x, y + 2) > 60)) continue;
      const i = (y * w + x) * 4;
      const brightness = (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 255;
      edge++;
      if (brightness > 0.82) light++;
      else if (brightness < 0.3) dark++;
    }
  }
  if (right < 0) return null;
  return { left, top, width: right - left + 1, height: bottom - top + 1, seeThrough, mostlyLight: light > edge * 0.2 && light > dark };
}
