// Patron photos: checked, turned upright, shrunk to at most 1920 px, and always re-encoded as
// a fresh JPEG. Re-encoding drops every bit of metadata the phone wrote (GPS location, device
// model, time, thumbnails), and anything hidden in the original file along with it.

import sharp from "sharp";
import { MAX_PHOTO_PX } from "@photowall/shared";

// One image at a time and no cache: the container's memory is limited.
sharp.cache(false);
sharp.concurrency(1);

/** About 50 megapixels: more than any phone camera's JPEG, far short of a decompression bomb. */
const MAX_INPUT_PIXELS = 50_000_000;
export const THUMB_PX = 480;

/** What phones send: JPEG, PNG, WebP, HEIC/AVIF (when the build can read it), GIF (first frame). */
const ACCEPTED = new Set(["jpeg", "png", "webp", "heif", "avif", "gif", "tiff"]);

export class UploadError extends Error {}

export interface ProcessedPhoto {
  data: Buffer;
  thumb: Buffer;
  width: number;
  height: number;
}

// Several phones uploading at once would each decode a big photo: queue them instead.
let chain: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

export function processPhoto(input: Buffer): Promise<ProcessedPhoto> {
  return oneAtATime(() => encode(input));
}

async function encode(input: Buffer): Promise<ProcessedPhoto> {
  let meta: Awaited<ReturnType<ReturnType<typeof sharp>["metadata"]>>;
  try {
    meta = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  } catch {
    throw new UploadError("That file isn't a photo we can read. Send a JPG or PNG.");
  }
  if (!meta.format || !ACCEPTED.has(meta.format)) throw new UploadError("That file isn't a photo. Send a JPG or PNG.");
  if (!meta.width || !meta.height) throw new UploadError("That photo has no size.");
  if (meta.width * meta.height > MAX_INPUT_PIXELS) throw new UploadError("That photo is far too large.");
  if (meta.width < 64 || meta.height < 64) throw new UploadError("That photo is too small to show on a TV.");

  try {
    const { data, info } = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS })
      .rotate() // upright from the EXIF orientation, which is then dropped with the rest
      .resize({ width: MAX_PHOTO_PX, height: MAX_PHOTO_PX, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#000000" })
      .toColourspace("srgb")
      .jpeg({ quality: 82, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    const thumb = await sharp(data).resize({ width: THUMB_PX, height: THUMB_PX, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 72 }).toBuffer();
    return { data, thumb, width: info.width, height: info.height };
  } catch {
    throw new UploadError("That photo couldn't be processed. Try another one.");
  }
}

export const TV_WIDTH = 1920;
export const TV_HEIGHT = 1080;
/** A Roku scene picture: at most 1920x1080 and about 1 MB (SDK 0.36.0 SCENE_PICTURE_MAX). */
const TV_MAX_BYTES = 950_000;

/**
 * The photo as one 1920x1080 picture for a TV that draws scenes (a Roku): the photo whole
 * ("contain") over a blurred, darkened copy of itself that fills the frame, as the web TV page
 * draws it. Made once, when staff approve the photo.
 */
export function tvComposite(photo: Buffer): Promise<Buffer> {
  return oneAtATime(async () => {
    const back = await sharp(photo)
      .resize({ width: 480, height: 270, fit: "cover" })
      .blur(12)
      .modulate({ brightness: 0.45, saturation: 1.1 })
      .resize({ width: TV_WIDTH, height: TV_HEIGHT, fit: "fill" })
      .toBuffer();
    const front = await sharp(photo).resize({ width: TV_WIDTH, height: TV_HEIGHT, fit: "inside", withoutEnlargement: false }).toBuffer();
    const composed = sharp(back).composite([{ input: front, gravity: "center" }]);
    for (const quality of [82, 72, 62, 50]) {
      const out = await composed.clone().jpeg({ quality, mozjpeg: true }).toBuffer();
      if (out.length <= TV_MAX_BYTES || quality === 50) return out;
    }
    throw new Error("unreachable");
  });
}
