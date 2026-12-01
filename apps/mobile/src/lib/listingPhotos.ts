// Native photo picking and preparation for listings. The pure rules live in listingDraft.ts.
import * as Crypto from "expo-crypto";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { Directory, File, Paths } from "expo-file-system";
import { assetProblem, JPEG_QUALITIES, jpegDataUrl, PhotoProblem, resizeTarget, type DraftPhoto } from "./listingDraft";

export type PickSource = "library" | "camera";
export type PickOutcome =
  | { kind: "picked"; photos: DraftPhoto[]; skipped: string[] }
  | { kind: "canceled" }
  | { kind: "denied"; canAskAgain: boolean; source: PickSource };

export const photoDigest = (dataUrl: string) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, dataUrl);
const safeSegment = (value: string) => value.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80) || "owner";
function ownerDirectory(ownerId: string): Directory { return new Directory(Paths.document, "listing-photos", safeSegment(ownerId)); }

/**
 * Writes the exact prepared JPEG to the app's document directory, so a draft or a frozen publish
 * attempt can be replayed byte-for-byte after an app restart (no re-encoding).
 */
async function persistExact(ownerId: string, id: string, base64: string): Promise<string> {
  const directory = ownerDirectory(ownerId);
  if (!directory.exists) directory.create({ intermediates: true });
  const file = new File(directory, `${safeSegment(id)}.jpg`);
  await file.write(base64, { encoding: "base64" });
  return file.uri;
}

/** Re-encodes any local image to a bounded, metadata-free JPEG data URL accepted by the API, stored durably for `ownerId`. */
export async function preparePhoto(uri: string, ownerId: string): Promise<DraftPhoto> {
  // Decode once to learn the real (orientation-corrected) size, then resize from that bitmap.
  const loader = ImageManipulator.manipulate(uri);
  const decoded = await loader.renderAsync();
  let image = decoded;
  try {
    const target = resizeTarget(decoded.width, decoded.height);
    if (target) {
      const resizer = ImageManipulator.manipulate(decoded).resize(target);
      try { image = await resizer.renderAsync(); } finally { resizer.release(); }
    }
    for (const compress of JPEG_QUALITIES) {
      const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress, base64: true });
      const dataUrl = jpegDataUrl(saved.base64);
      if (dataUrl) {
        const id = Crypto.randomUUID();
        const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
        const durableUri = await persistExact(ownerId, id, base64);
        return { id, dataUrl, uri: durableUri, width: saved.width, height: saved.height, sha256: await photoDigest(dataUrl) };
      }
    }
  } finally {
    if (image !== decoded) image.release();
    decoded.release();
    loader.release();
  }
  throw new PhotoProblem("This photo is still over 1 MB after compression. Choose a simpler photo.");
}

async function permission(source: PickSource) {
  const current = source === "camera" ? await ImagePicker.getCameraPermissionsAsync() : await ImagePicker.getMediaLibraryPermissionsAsync();
  if (current.granted) return current;
  if (!current.canAskAgain) return current;
  return source === "camera" ? ImagePicker.requestCameraPermissionsAsync() : ImagePicker.requestMediaLibraryPermissionsAsync();
}

/** Asks for permission explicitly, opens the native picker/camera and prepares up to `limit` photos. */
export async function pickPhotos(source: PickSource, limit: number, ownerId: string): Promise<PickOutcome> {
  if (limit < 1) throw new PhotoProblem("Choose up to 5 photos in total. Remove a photo before adding another.");
  const granted = await permission(source);
  if (!granted.granted) return { kind: "denied", canAskAgain: granted.canAskAgain, source };
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], quality: 1, exif: false, base64: false };
  const result = source === "camera"
    ? await ImagePicker.launchCameraAsync(options)
    : await ImagePicker.launchImageLibraryAsync({ ...options, allowsMultipleSelection: limit > 1, selectionLimit: limit, orderedSelection: true });
  if (result.canceled || !result.assets?.length) return { kind: "canceled" };
  const photos: DraftPhoto[] = [];
  const skipped: string[] = [];
  for (const asset of result.assets.slice(0, limit)) {
    const problem = assetProblem(asset);
    if (problem) { skipped.push(problem); continue; }
    try { photos.push(await preparePhoto(asset.uri, ownerId)); }
    catch (error) { skipped.push(error instanceof PhotoProblem ? error.message : "One photo could not be prepared. Try another photo."); }
  }
  if (result.assets.length > limit) skipped.push(`Only ${limit} more ${limit === 1 ? "photo fits" : "photos fit"}; the rest were not added.`);
  return { kind: "picked", photos, skipped };
}

// Prepared photos stay in memory for this app process, so a remounted screen reuses them directly.
const prepared = new Map<string, DraftPhoto>();
export function rememberPhotos(photos: readonly DraftPhoto[]) { for (const photo of photos) prepared.set(photo.id, photo); }
export function forgetPhotos(ids: readonly string[]) { for (const id of ids) prepared.delete(id); }

/** Deletes exactly these prepared photo files (only files inside this app's listing-photos folder). */
export function deletePhotoFiles(photos: readonly { uri: string }[]) {
  const root = new Directory(Paths.document, "listing-photos").uri;
  for (const { uri } of photos) {
    try { if (uri.startsWith(root)) { const file = new File(uri); if (file.exists) file.delete(); } } catch { /* best effort */ }
  }
}

/**
 * Reads stored photos back unchanged. A photo is restored only if its bytes are a valid JPEG and,
 * when a digest was recorded, match it exactly; anything else is reported lost, never re-encoded or faked.
 */
export async function restorePhotos(stored: { id: string; uri: string; width: number; height: number; sha256?: string }[]): Promise<{ photos: DraftPhoto[]; lost: number }> {
  const photos: DraftPhoto[] = [];
  let lost = 0;
  for (const item of stored) {
    const cached = prepared.get(item.id);
    if (cached && (!item.sha256 || cached.sha256 === item.sha256)) { photos.push(cached); continue; }
    try {
      const file = new File(item.uri);
      if (!file.exists) { lost += 1; continue; }
      const dataUrl = jpegDataUrl(await file.base64());
      const sha256 = dataUrl ? await photoDigest(dataUrl) : null;
      if (!dataUrl || !sha256 || (item.sha256 && item.sha256 !== sha256)) { lost += 1; continue; }
      photos.push({ id: item.id, dataUrl, uri: item.uri, width: item.width, height: item.height, sha256 });
    } catch { lost += 1; }
  }
  return { photos, lost };
}
