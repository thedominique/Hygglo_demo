// Auto-grow sizing for the checkout "Message to the owner" textarea.
export const NOTE_MIN_HEIGHT = 48; // matches --control-md: one line, placeholder centred
export const NOTE_MAX_HEIGHT = NOTE_MIN_HEIGHT * 3;

/** Height for content whose natural (border-box) height is `contentHeight`; `capped` means it scrolls internally. */
export function fitNoteHeight(contentHeight: number, min = NOTE_MIN_HEIGHT, max = NOTE_MAX_HEIGHT): { height: number; capped: boolean } {
  const natural = Number.isFinite(contentHeight) ? Math.ceil(contentHeight) : min;
  return { height: Math.min(max, Math.max(min, natural)), capped: natural > max };
}
