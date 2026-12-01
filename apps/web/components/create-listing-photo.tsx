export const MAX_UPLOAD_BYTES = 1_048_576;
export const MAX_LISTING_PHOTOS = 5;
export async function prepareListingPhotos(existing: string[], files: File[]): Promise<string[]> {
  if (existing.length + files.length > MAX_LISTING_PHOTOS) throw new Error("Choose up to 5 photos in total. Remove a photo before adding another.");
  const photos = [...existing];
  for (const file of files) photos.push(await prepareListingPhoto(file));
  return photos;
}
export function photoDimensions(width: number, height: number): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) throw new Error("This photo has invalid dimensions.");
  const ratio = Math.min(1, 1200 / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)) };
}
/** Re-encoding the pixels strips EXIF/location metadata before upload. */
export async function prepareListingPhoto(file: File): Promise<string> {
  if (!file.type.startsWith("image/") || file.size > 20 * 1024 * 1024) throw new Error("Choose an image under 20 MB. JPEG, PNG and WebP work best.");
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => { throw new Error("This photo format could not be opened. Try a JPEG, PNG or WebP photo."); });
    const dimensions = photoDimensions(image.naturalWidth, image.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = dimensions.width; canvas.height = dimensions.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Photo processing is not supported in this browser.");
    context.fillStyle = "#ffffff"; context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.84, 0.7, 0.55]) {
      const dataUrl = canvas.toDataURL("image/jpeg", quality);
      if (dataUrl.startsWith("data:image/jpeg;base64,") && (dataUrl.length - 23) * 3 / 4 <= MAX_UPLOAD_BYTES) return dataUrl;
    }
    throw new Error("This photo is still too large. Choose a simpler or smaller image.");
  } finally { URL.revokeObjectURL(url); }
}
