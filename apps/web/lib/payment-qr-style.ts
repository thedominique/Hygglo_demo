/** Plain scannable QR: black square modules and square finders on white, official Swish mark in a white circle at the centre. Matrix comes from `qrcode`; no data is altered. */
export const QUIET_MODULES = 4;
export const PANEL_MODULES = 0;
/** Logo circle diameter as a share of the active QR (matrix) width. */
export const LOGO_SHARE = 0.25;
export const SWISH_MARK = { src: "/integrations/swish-primary-light.svg", width: 420, height: 566 } as const;
export type QrLayout = { modules: number; cell: number; size: number; panel: number; card: number; cardRadius: number; origin: number };
/** Integer cell size keeps modules crisp. White card = matrix + quiet zone on every side. */
export function paymentQrLayout(modules: number, targetPx: number): QrLayout {
  const total = modules + 2 * QUIET_MODULES + 2 * PANEL_MODULES;
  const cell = Math.max(4, Math.floor(targetPx / total));
  return { modules, cell, size: cell * total, panel: PANEL_MODULES * cell, card: (modules + 2 * QUIET_MODULES) * cell, cardRadius: 0, origin: (PANEL_MODULES + QUIET_MODULES) * cell };
}
export function inFinder(x: number, y: number, n: number): boolean {
  return (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);
}
/** Centre circle and the mark box inside it (mark keeps its aspect and its corners stay inside the circle). */
export function logoGeometry(l: QrLayout) {
  const d = LOGO_SHARE * l.modules * l.cell, cx = l.size / 2, cy = l.size / 2;
  const h = d * 0.72, w = h * SWISH_MARK.width / SWISH_MARK.height;
  return { cx, cy, d, r: d / 2, markX: cx - w / 2, markY: cy - h / 2, markW: w, markH: h };
}
type Ctx = Pick<CanvasRenderingContext2D, "fillRect" | "beginPath" | "arc" | "fill" | "fillStyle" | "drawImage">;
export function paintPaymentQr(ctx: Ctx, isDark: (x: number, y: number) => boolean, l: QrLayout, logo?: CanvasImageSource) {
  const { modules: n, cell: c, size, origin } = l;
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = "#000000";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (isDark(x, y)) ctx.fillRect(origin + x * c, origin + y * c, c, c);
  const g = logoGeometry(l);
  ctx.fillStyle = "#ffffff"; ctx.beginPath(); ctx.arc(g.cx, g.cy, g.r, 0, Math.PI * 2); ctx.fill();
  if (logo) ctx.drawImage(logo, g.markX, g.markY, g.markW, g.markH);
}
function loadMark(): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = () => reject(new Error("Swish mark unavailable")); img.src = SWISH_MARK.src; });
}
/** Returns a PNG data URL, or throws so the caller shows its normal error recovery. */
export async function renderPaymentQrPng(QRCode: Pick<typeof import("qrcode"), "create">, link: string, targetPx = 640): Promise<string> {
  const qr = QRCode.create(link, { errorCorrectionLevel: "H" });
  const l = paymentQrLayout(qr.modules.size, targetPx);
  const canvas = document.createElement("canvas"); canvas.width = canvas.height = l.size;
  const ctx = canvas.getContext("2d"); if (!ctx) throw new Error("Canvas unavailable");
  const logo = await loadMark();
  paintPaymentQr(ctx, (x, y) => qr.modules.get(y, x) === 1, l, logo);
  return canvas.toDataURL("image/png");
}
