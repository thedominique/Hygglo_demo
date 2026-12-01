import { toQR } from "toqr";

/** Row-major run-length segments of dark modules, so a 41×41 code renders as a few hundred Views. */
export function qrRuns(value: string): { size: number; rows: [number, number][][] } {
  const bits = toQR(value); const size = Math.round(Math.sqrt(bits.length));
  if (size * size !== bits.length || size < 21) throw new Error("QR generation failed.");
  const rows: [number, number][][] = [];
  for (let y = 0; y < size; y++) {
    const runs: [number, number][] = [];
    for (let x = 0; x < size; x++) {
      if (!bits[y * size + x]) continue;
      const last = runs[runs.length - 1];
      if (last && last[0] + last[1] === x) last[1]++; else runs.push([x, 1]);
    }
    rows.push(runs);
  }
  return { size, rows };
}
