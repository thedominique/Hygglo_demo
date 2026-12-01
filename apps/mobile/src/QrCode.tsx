import { useMemo } from "react";
import { View } from "react-native";
import { qrRuns } from "./lib/qr";

/** Local, offline QR rendering (toqr, pure JS): crisp black on white with a 4-module quiet zone.
 * Colours are fixed regardless of theme so cameras can read it in dark mode too. */
export function QrCode({ value, target = 264, label }: { value: string; target?: number; label: string }) {
  const qr = useMemo(() => qrRuns(value), [value]);
  const quiet = 4; const cell = Math.max(4, Math.floor(target / (qr.size + quiet * 2))); const side = cell * (qr.size + quiet * 2);
  return <View accessible accessibilityRole="image" accessibilityLabel={label} testID="payment-qr" style={{ width: side, height: side, backgroundColor: "#ffffff", padding: cell * quiet, alignSelf: "center" }}>
    {qr.rows.map((runs, y) => <View key={y} style={{ height: cell, width: cell * qr.size, flexDirection: "row" }}>
      {runs.map(([x, w]) => <View key={x} style={{ position: "absolute", left: x * cell, width: w * cell, height: cell, backgroundColor: "#000000" }} />)}
    </View>)}
  </View>;
}
