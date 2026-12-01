/** Moves the photo at `from` to position `to`; index 0 is the cover. Returns the same array when nothing changes. */
export function movePhoto<T>(photos: readonly T[], from: number, to: number): T[] {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= photos.length || to >= photos.length || from === to) return photos.slice();
  const next = photos.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved as T);
  return next;
}
export const makeCover = <T>(photos: readonly T[], index: number): T[] => movePhoto(photos, index, 0);
export const PHOTO_DRAG_TYPE = "application/x-listing-photo-index";
