import sharp from "sharp";

export const MAX_PHOTO_BYTES = 1_048_576;
export class PhotoError extends Error {}
/** Only bounded raster images are accepted; decode/re-encode strips all metadata. */
export async function sanitizeListingPhoto(value: string): Promise<{ bytes: Buffer; mime: "image/jpeg"; dataUrl: string }> {
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match || match[2]!.length > Math.ceil(MAX_PHOTO_BYTES / 3) * 4) throw new PhotoError("Choose a JPEG, PNG or WebP photo no larger than 1 MB.");
  const bytes = Buffer.from(match[2]!, "base64");
  if (!bytes.length || bytes.length > MAX_PHOTO_BYTES || bytes.toString("base64") !== match[2]) throw new PhotoError("The photo encoding is invalid or exceeds 1 MB.");
  const actual = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? "jpeg"
    : bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ? "png"
    : bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP" ? "webp" : null;
  if (actual !== match[1]) throw new PhotoError("The photo content does not match its image type.");
  try {
    const image = sharp(bytes, { limitInputPixels: 16_000_000, failOn: "warning", animated: false });
    const metadata = await image.metadata();
    if ((metadata.pages ?? 1) > 1 || !metadata.width || !metadata.height || metadata.width * metadata.height > 16_000_000) throw new Error("Unsupported dimensions");
    const clean = await image.rotate().resize({ width: 1200, height: 1200, fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: 82, mozjpeg: false }).toBuffer();
    if (clean.length > MAX_PHOTO_BYTES) throw new Error("Encoded image too large");
    return { bytes: clean, mime: "image/jpeg", dataUrl: `data:image/jpeg;base64,${clean.toString("base64")}` };
  } catch { throw new PhotoError("This photo could not be read. Choose a non-animated JPEG, PNG or WebP image (up to 16 megapixels)."); }
}
