import type { Metadata } from "next";
import { SwishLab } from "../../components/swish-lab";

export const metadata: Metadata = {
  title: "Swish test lab | Dominique Hygglo Demo",
  description: "Test-only Swish payment and payout demo against the Merchant Swish Simulator. No real money.",
};

export default function SwishPage() {
  return <SwishLab />;
}
