import type { Listing } from "@demo/contracts";

export type ListingImage = { src: string; alt: string; contain?: boolean; detailOf?: string; artwork?: boolean };
export type ListingImages = { images: ListingImage[]; illustrative: boolean };

type DemoPhoto = "drill" | "saw" | "mixer" | "tent" | "kayak" | "sleeping" | "camera" | "drone" | "tripod" | "projector" | "glasses" | "grill" | "bike" | "mountainbike" | "mower" | "garden" | "hedge" | "speaker" | "audio-mixer" | "microphone" | "paddle" | "ski" | "racket"
  | "pressure-washer" | "canoe" | "camping-stove" | "snowshoes" | "action-camera" | "studio-flash" | "studio-flash-umbrella" | "e-bike-step-through" | "belt-sander" | "multi-tool" | "heat-gun" | "led-video-light" | "string-trimmer" | "tool-set" | "log-splitter" | "wood-chipper" | "wheelbarrow" | "fishing-rod" | "snowshoes-h39" | "camping-stove-h44" | "compass" | "hammock-stand" | "camping-table" | "trekking-poles" | "ebike-basket" | "bike-trailer-child" | "road-bike" | "fat-bike" | "folding-bike" | "wet-dry-vac" | "tile-cutter" | "floor-sander" | "tiller" | "kettle-grill" | "balloon-arch" | "raclette" | "patio-heater" | "chocolate-fountain" | "vacuum" | "instax" | "xc-skis" | "gimbal" | "string-lights" | "kids-bike" | "bike-tool" | "tandem" | "leaf-blower"
  | "angle-grinder-work" | "guitar-amp" | "nail-gun-3" | "scaffold-tower" | "concrete-vibrator" | "line-laser" | "party-tent" | "earth-auger" | "hose-reel" | "snow-blower" | "garden-shredder" | "raised-bed" | "leaf-rake" | "picnic-table" | "hiking-backpack" | "work-lights" | "towbar-bike-carrier" | "kids-tipi"
  | "rugged-camera" | "telephoto-lens" | "bluetooth-speaker" | "dj-controller" | "karaoke-machine" | "electric-guitar-amp" | "digital-piano" | "electronic-drums" | "subwoofer-speakers" | "disco-lights" | "turntable-speakers" | "podcast-microphone" | "dethatcher" | "cargo-bike"
  | "kids-skis" | "beach-volleyball-net" | "football-goal" | "yoga-mat" | "nordic-skates" | "punching-bag" | "snowboard" | "tennis-racket" | "folding-treadmill" | "wallpaper-steamer" | "bubble-machine" | "party-table-benches" | "touring-pulk" | "plates" | "ice-buckets"
  | "drywall-sander" | "jigsaw" | "rotary-hammer" | "sander" | "chainsaw" | "planer" | "mitre-saw";
const descriptions: Record<DemoPhoto, string> = {
  "drywall-sander": "Long-reach drywall sander",
  "kids-skis": "Kids skis",
  "beach-volleyball-net": "Beach volleyball net",
  "football-goal": "Football goal",
  "yoga-mat": "Yoga mat",
  "nordic-skates": "Nordic skates",
  "punching-bag": "Punching bag",
  "snowboard": "Snowboard",
  "tennis-racket": "Tennis racket",
  "folding-treadmill": "Folding treadmill",
  "wallpaper-steamer": "Wallpaper steamer",
  "bubble-machine": "Bubble machine",
  "party-table-benches": "Party table benches",
  "touring-pulk": "Touring pulk",
  "plates": "Plates",
  "ice-buckets": "Ice buckets",

  "rugged-camera": "Rugged camera",
  "telephoto-lens": "Telephoto lens",
  "bluetooth-speaker": "Bluetooth speaker",
  "dj-controller": "Dj controller",
  "karaoke-machine": "Karaoke machine",
  "electric-guitar-amp": "Electric guitar amp",
  "digital-piano": "Digital piano",
  "electronic-drums": "Electronic drums",
  "subwoofer-speakers": "Subwoofer speakers",
  "disco-lights": "Disco lights",
  "turntable-speakers": "Turntable speakers",
  "podcast-microphone": "Podcast microphone",
  "dethatcher": "Dethatcher",
  "cargo-bike": "Cargo bike",

  "angle-grinder-work": "Angle grinder in use",
  "guitar-amp": "Guitar amp",
  "nail-gun-3": "Gas nail gun",
  "scaffold-tower": "Scaffold tower",
  "concrete-vibrator": "Concrete vibrator",
  "line-laser": "Line laser",
  "party-tent": "Party tent",
  "earth-auger": "Earth auger",
  "hose-reel": "Hose reel",
  "snow-blower": "Snow blower",
  "garden-shredder": "Garden shredder",
  "raised-bed": "Raised bed",
  "leaf-rake": "Leaf rake",
  "picnic-table": "Picnic table",
  "hiking-backpack": "Hiking backpack",
  "work-lights": "Work lights on a tripod",
  "towbar-bike-carrier": "Hitch-mounted bicycle carrier",
  "kids-tipi": "Children's play tipi",

  "pressure-washer": "Pressure washer",
  "canoe": "Canoe",
  "camping-stove": "Camping stove",
  "snowshoes": "Snowshoes",
  "action-camera": "Action camera",
  "studio-flash": "Studio flash",
  "studio-flash-umbrella": "Studio flash umbrella",
  "e-bike-step-through": "E bike step through",
  "belt-sander": "Belt sander",
  "multi-tool": "Multi tool",
  "heat-gun": "Heat gun",
  "led-video-light": "Led video light",
  "string-trimmer": "String trimmer",
  "tool-set": "Tool set",
  "log-splitter": "Log splitter",
  "wood-chipper": "Wood chipper",
  "wheelbarrow": "Wheelbarrow",
  "fishing-rod": "Fishing rod",
  "snowshoes-h39": "Snowshoes",
  "camping-stove-h44": "Camping stove",
  "compass": "Compass",
  "hammock-stand": "Hammock stand",
  "camping-table": "Camping table",
  "trekking-poles": "Trekking poles",
  "ebike-basket": "Ebike basket",
  "bike-trailer-child": "Bike trailer child",
  "road-bike": "Road bike",
  "fat-bike": "Fat bike",
  "folding-bike": "Folding bike",
  "wet-dry-vac": "Wet dry vac",
  "tile-cutter": "Tile cutter",
  "floor-sander": "Floor sander",
  "tiller": "Tiller",
  "kettle-grill": "Kettle grill",
  "balloon-arch": "Balloon arch",
  "raclette": "Raclette",
  "patio-heater": "Patio heater",
  "chocolate-fountain": "Chocolate fountain",
  "vacuum": "Vacuum",
  "instax": "Instax",
  "xc-skis": "Xc skis",
  "gimbal": "Gimbal",
  "string-lights": "String lights",
  "kids-bike": "Kids bike",
  "bike-tool": "Bike tool",
  "tandem": "Tandem",
  "leaf-blower": "Leaf blower",

  drill: "Cordless drill", saw: "Circular saw in a workshop", mixer: "Portable concrete mixer",
  tent: "Camping tent outdoors", kayak: "Inflatable kayak", sleeping: "Sleeping bag",
  camera: "Digital camera with a lens", drone: "Camera drone", tripod: "Photography tripod",
  projector: "Video projector", glasses: "Wine glasses on a table", grill: "Outdoor barbecue grill",
  bike: "City bicycle", mountainbike: "Mountain bicycle", mower: "Lawn mower", garden: "Gardening tools", hedge: "Hedge trimmer",
  speaker: "PA loudspeaker", "audio-mixer": "Audio mixing console", microphone: "Wireless microphone",
  paddle: "Stand-up paddle board", ski: "Alpine ski equipment", racket: "Padel racket",
  jigsaw: "Jigsaw", "rotary-hammer": "Rotary hammer drill", sander: "Random orbit sander", chainsaw: "Cordless chainsaw",
  planer: "Electric hand planer", "mitre-saw": "Sliding mitre saw",
};

/**
 * Genuinely separate photographs of the SAME demo item (other exposures from the same photographer's series of that one tool/drone;
 * see public/demo-images/credits.txt). Labelled as other photos, never as crops. Shown after the overview wherever that base photo is used.
 */
const extraPhotos: Readonly<Partial<Record<DemoPhoto, readonly { file: string; label: string }[]>>> = {
  "nail-gun-3": [{ file: "nail-gun-2", label: "additional view 2" }, { file: "nail-gun", label: "additional view 3" }],
  "scaffold-tower": [{ file: "scaffold-tower-2", label: "additional view 2" }],
  "line-laser": [{ file: "line-laser-2", label: "additional view 2" }],
  "snow-blower": [{ file: "snow-blower-2", label: "additional view 2" }],
  "garden-shredder": [{ file: "garden-shredder-2", label: "additional view 2" }, { file: "garden-shredder-3", label: "additional view 3" }],
  "leaf-rake": [{ file: "leaf-rake-2", label: "additional view 2" }],

  "heat-gun": [{ file: "heat-gun-2", label: "additional view 2" }],
  "chocolate-fountain": [{ file: "chocolate-fountain-2", label: "additional view 2" }],
  "vacuum": [{ file: "vacuum-2", label: "additional view 2" }],
  "fishing-rod": [{ file: "fishing-rod-2", label: "additional view 2" }],
  "road-bike": [{ file: "road-bike-2", label: "additional view 2" }],
  "kettle-grill": [{ file: "kettle-grill-2", label: "additional view 2" }],
  "tool-set": [{ file: "tool-set-3", label: "additional view 2" }],
  "trekking-poles": [{ file: "trekking-poles-2", label: "additional view 2" }],
  "bike-tool": [{ file: "bike-tool-2", label: "additional view 2" }],
  "gimbal": [{ file: "gimbal-2", label: "additional view 2" }, { file: "gimbal-3", label: "additional view 3" }],
  "leaf-blower": [{ file: "leaf-blower-2", label: "additional view 2" }, { file: "leaf-blower-3", label: "engine and handle" }],
  "fat-bike": [{ file: "fat-bike-2", label: "additional view 2" }, { file: "fat-bike-3", label: "additional view 3" }],
  "log-splitter": [{ file: "log-splitter-2", label: "additional view 2" }],
  "compass": [{ file: "compass-2", label: "additional view 2" }],
  "raclette": [{ file: "raclette-2", label: "additional view 2" }],
  "camping-table": [{ file: "camping-table-2", label: "additional view 2" }],
  "instax": [{ file: "instax-2", label: "additional view 2" }],

  drone: [{ file: "drone-2", label: "folded, side view" }, { file: "drone-3", label: "front view" }, { file: "drone-4", label: "camera close-up" }],
  hedge: [{ file: "hedge-2", label: "on the workbench with battery" }, { file: "hedge-3", label: "side view" }],
  jigsaw: [{ file: "jigsaw-2", label: "cutting a board" }, { file: "jigsaw-3", label: "held in hand" }],
  "rotary-hammer": [{ file: "rotary-hammer-2", label: "drilling into concrete" }, { file: "rotary-hammer-3", label: "workshop overview" }],
  sander: [{ file: "sander-2", label: "with dust extraction hose" }, { file: "sander-3", label: "grip close-up" }],
  chainsaw: [{ file: "chainsaw-2", label: "cutting a branch" }],
  planer: [{ file: "planer-2", label: "front knob and base" }, { file: "planer-3", label: "planing a timber block" }],
  "mitre-saw": [{ file: "mitre-saw-2", label: "cutting a board" }, { file: "mitre-saw-3", label: "cutting, other side" }],
};
/** Exact seed id -> the one existing photo that actually depicts that kind of item. Only reviewed, exact-id mappings; no category/title fallbacks. */
const seedPhotos: Readonly<Record<number, DemoPhoto>> = {
  9: "wallpaper-steamer",
  24: "bubble-machine",
  23: "party-table-benches",

  28: "cargo-bike",

  7: "angle-grinder-work",
  39: "guitar-amp",
  5: "party-tent",

  2: "pressure-washer",
  4: "canoe",
  14: "camping-stove",
  16: "snowshoes",
  17: "action-camera",
  20: "studio-flash",
  27: "e-bike-step-through",
  11: "floor-sander",
  34: "tiller",
  31: "folding-bike",
  35: "leaf-blower",

  1: "drill", 3: "tent", 6: "camera", 8: "saw", 10: "mixer", 12: "tent", 13: "sleeping", 15: "kayak",
  18: "camera", 19: "drone", 21: "tripod", 22: "projector", 25: "glasses", 26: "grill", 29: "mountainbike",
  30: "bike", 32: "mower", 33: "hedge", 36: "speaker", 37: "audio-mixer", 38: "microphone", 40: "paddle",
  41: "ski", 42: "racket",
};

/**
 * Detail views are labelled, locally derived crops of the SAME illustrative photo (never presented as other angles or photos).
 * Every crop is a subject-bearing region; the overview stays first. Files: public/demo-images/<name>-detail*.jpg.
 */
const seedDetails: Readonly<Record<number, readonly { file: string; label: string }[]>> = {
  1: [{ file: "drill-detail", label: "chuck and label" }],
  6: [{ file: "camera-detail-lens", label: "lens" }, { file: "camera-detail-top", label: "top dials and body" }],
  15: [{ file: "kayak-detail-cockpit", label: "seat and cockpit" }],
  13: [{ file: "sleeping-detail-hood", label: "hood and lining" }],
  18: [{ file: "camera-detail-lens", label: "lens" }, { file: "camera-detail-top", label: "top dials and body" }],
  19: [{ file: "drone-detail-gimbal", label: "camera gimbal" }],
  21: [{ file: "tripod-detail-head", label: "fluid head and handle" }],
  22: [{ file: "projector-detail-lens", label: "lens" }, { file: "projector-detail-controls", label: "control panel" }],
  26: [{ file: "grill-detail-controls", label: "burner controls and gas tank" }],
  30: [{ file: "bike-detail-rear", label: "saddle, rack and rear wheel" }],
  32: [{ file: "mower-detail-engine", label: "engine and deck" }],
  37: [{ file: "audio-mixer-detail-faders", label: "channel faders" }],
  3: [{ file: "tent-detail-entrance", label: "door and roof" }], 12: [{ file: "tent-detail-entrance", label: "door and roof" }],
  8: [{ file: "saw-detail-blade", label: "blade guard and label" }], 10: [{ file: "mixer-detail-drum", label: "drum" }],
  29: [{ file: "mountainbike-detail-frame", label: "frame, saddle and gears" }],
  33: [{ file: "hedge-detail-battery", label: "battery and warning label" }],
  36: [{ file: "speaker-detail-drivers", label: "driver grille" }],
  38: [{ file: "microphone-detail-handheld", label: "handheld microphone" }],
  40: [{ file: "paddle-detail-deck", label: "deck pad and leash" }], 41: [{ file: "ski-detail-buckles", label: "boot buckles" }],
  42: [{ file: "racket-detail-face", label: "racket face" }],
};

/**
 * Extended fixtures (catalogue-hundred-v1, ids 5e0d0000-0c1e-4a57-9a6e-<12 digits>, row n = 1..100). Only titles that name the same kind of
 * item as a licensed photo are mapped (exact id -> base photo). Unmapped rows keep the neutral card. Detail crops are of that same photo.
 */
const hundredPhotos: Readonly<Record<number, DemoPhoto>> = {
  16: "drywall-sander",
  66: "kids-skis",
  68: "beach-volleyball-net",
  62: "football-goal",
  65: "yoga-mat",
  61: "nordic-skates",
  67: "punching-bag",
  60: "snowboard",
  63: "tennis-racket",
  64: "folding-treadmill",
  43: "touring-pulk",
  75: "plates",
  80: "ice-buckets",
  70: "party-table-benches",
  29: "pressure-washer",

  86: "rugged-camera",
  87: "telephoto-lens",
  89: "bluetooth-speaker",
  90: "dj-controller",
  91: "karaoke-machine",
  92: "electric-guitar-amp",
  93: "digital-piano",
  94: "electronic-drums",
  95: "subwoofer-speakers",
  97: "disco-lights",
  99: "turntable-speakers",
  100: "podcast-microphone",
  26: "dethatcher",

  5: "nail-gun-3",
  8: "scaffold-tower",
  9: "concrete-vibrator",
  11: "line-laser",
  27: "earth-auger",
  28: "hose-reel",
  30: "snow-blower",
  32: "garden-shredder",
  33: "raised-bed",
  34: "leaf-rake",
  35: "picnic-table",
  37: "hiking-backpack",
  17: "work-lights",
  53: "towbar-bike-carrier",
  77: "kids-tipi",

  84: "studio-flash-umbrella",
  3: "belt-sander",
  13: "multi-tool",
  14: "heat-gun",
  88: "led-video-light",
  20: "string-trimmer",
  18: "tool-set",
  23: "log-splitter",
  24: "wood-chipper",
  25: "wheelbarrow",
  41: "fishing-rod",
  39: "snowshoes-h39",
  44: "camping-stove-h44",
  45: "compass",
  46: "hammock-stand",
  47: "camping-table",
  48: "trekking-poles",
  49: "ebike-basket",
  50: "bike-trailer-child",
  51: "road-bike",
  54: "fat-bike",
  55: "folding-bike",
  7: "wet-dry-vac",
  15: "tile-cutter",
  69: "kettle-grill",
  71: "balloon-arch",
  72: "raclette",
  74: "patio-heater",
  76: "chocolate-fountain",
  78: "vacuum",
  82: "instax",
  59: "xc-skis",
  85: "gimbal",
  79: "string-lights",
  52: "kids-bike",
  57: "bike-tool",
  58: "tandem",
  19: "string-trimmer",

  1: "drill", 21: "mower", 31: "hedge", 36: "garden", 38: "sleeping", 40: "tent", 42: "kayak", 56: "mountainbike",
  73: "grill", 81: "camera", 83: "tripod", 96: "projector", 98: "microphone",
  2: "rotary-hammer", 4: "sander", 6: "mitre-saw", 10: "planer", 12: "jigsaw", 22: "chainsaw",
};
const hundredDetails: Readonly<Record<number, readonly { file: string; label: string }[]>> = {
  1: seedDetails[1]!, 21: seedDetails[32]!, 31: [{ file: "hedge-detail-battery", label: "battery and warning label" }],
  36: [{ file: "garden-detail-pruner", label: "pruning shears" }], 38: seedDetails[13]!,
  40: [{ file: "tent-detail-entrance", label: "door and roof" }], 42: seedDetails[15]!,
  56: [{ file: "mountainbike-detail-frame", label: "frame, saddle and gears" }], 73: seedDetails[26]!,
  81: seedDetails[6]!, 83: seedDetails[21]!, 96: seedDetails[22]!,
  98: [{ file: "microphone-detail-handheld", label: "handheld microphone" }],
};

export function isSeedListing(id: string): boolean {
  const match = /^7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a(\d{4})$/.exec(id);
  return Boolean(match && Number(match[1]) >= 1 && Number(match[1]) <= 42);
}
function hundredNumber(id: string): number | undefined {
  const match = /^5e0d0000-0c1e-4a57-9a6e-(\d{12})$/.exec(id);
  const n = match ? Number(match[1]) : 0;
  return n >= 1 && n <= 100 ? n : undefined;
}

/** Only the original fictional fixtures receive illustrative photography. Never invent upload angles. */
export function listingImages(listing: Pick<Listing, "id" | "title" | "category" | "hasPhoto"> & { photoCount?: number }): ListingImages {
  if (listing.hasPhoto) {
    const count = Number.isInteger(listing.photoCount) && listing.photoCount! > 0 ? Math.min(listing.photoCount!, 5) : 1;
    return { illustrative: false, images: Array.from({ length: count }, (_, index) => ({
      src: `/api/market/listings/${encodeURIComponent(listing.id)}/photos/${index}`,
      alt: `${listing.title} — uploaded photo ${index + 1}`,
    })) };
  }
  const n = hundredNumber(listing.id);
  if (n === undefined && !isSeedListing(listing.id)) return { illustrative: false, images: [] };
  // Exact-id photo only: no title/category guesses, fake angles or duplicate slides.
  const name = n === undefined ? seedPhotos[Number(listing.id.slice(-4))] : hundredPhotos[n];
  if (!name) return { illustrative: false, images: [] };
  const overview: ListingImage = { src: `/demo-images/${name}.jpg`, alt: `${descriptions[name]} — ${name === "drywall-sander" ? "original demo illustration" : "illustrative demo photo"}, not the listed item`, ...(name === "drywall-sander" ? { artwork: true } : {}), contain: ["drywall-sander", "drill", "camera", "mixer", "kayak", "sleeping", "tripod", "speaker"].includes(name) };
  const photos = (extraPhotos[name] ?? []).map(({ file, label }): ListingImage => ({
    src: `/demo-images/${file}.jpg`,
    alt: `Another photo of the same item: ${label} (${descriptions[name].toLowerCase()}) — illustrative demo photo, not the listed item`,
  }));
  const details = ((n === undefined ? seedDetails[Number(listing.id.slice(-4))] : hundredDetails[n]) ?? []).map(({ file, label }): ListingImage => ({
    src: `/demo-images/${file}.jpg`,
    alt: `Detail crop of the same photo: ${label} (${descriptions[name].toLowerCase()}) — illustrative demo photo, not the listed item`,
    detailOf: overview.src,
  }));
  return { illustrative: true, images: [overview, ...photos, ...details] };
}

export function galleryIndex(current: number, delta: number, count: number): number {
  return count > 0 ? ((current + delta) % count + count) % count : 0;
}

/** Horizontal, deliberate swipes only; preserve ordinary vertical page scrolling. */
export function swipeDirection(start: { x: number; y: number }, end: { x: number; y: number }): -1 | 0 | 1 {
  const dx = end.x - start.x, dy = end.y - start.y;
  return Math.abs(dx) >= 45 && Math.abs(dx) > Math.abs(dy) * 1.4 ? (dx < 0 ? 1 : -1) : 0;
}
