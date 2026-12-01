import type { Metadata } from "next";
import { PhonePayment } from "../../components/phone-payment";
export const metadata: Metadata = { title: "Demo payment simulator", referrer: "no-referrer", robots: { index: false, follow: false } };
export default function PaymentPage() { return <PhonePayment />; }
