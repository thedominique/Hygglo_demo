/* Data for the About page Swish flow map. The numbered steps follow the 16-step sequence in Swish's public guide
   "QR codes for your terminal" (see SWISH_FLOW_SOURCE); this demo is not affiliated with Swish or Getswish AB.
   Each step states, in text, how much of it exists in this demo. Our actual order differs: see SWISH_DEMO_ORDER. */

export type SwishFlowRole = "consumer" | "merchantUi" | "merchantBackend" | "swishServer" | "swishApp" | "bankid";
export type SwishFlowStatus = "implemented" | "simulated" | "different" | "notBuilt";

export const SWISH_FLOW_SOURCE = {
  title: "Swish developer guide: QR codes for your terminal",
  href: "https://developer.swish.nu/documentation/guides/qr-codes-for-your-terminal",
} as const;

/* Left-to-right lane order of the desktop map. */
export const SWISH_FLOW_ROLES: readonly { id: SwishFlowRole; name: string; note: string }[] = [
  { id: "consumer", name: "Consumer", note: "The renter" },
  { id: "merchantUi", name: "Merchant UI", note: "Laptop checkout" },
  { id: "merchantBackend", name: "Merchant backend", note: "Our API server" },
  { id: "swishServer", name: "Swish server", note: "MSS in this demo" },
  { id: "swishApp", name: "Swish app", note: "On the phone" },
  { id: "bankid", name: "BankID", note: "App and server" },
];

export const SWISH_FLOW_STATUS: Record<SwishFlowStatus, { label: string; meaning: string }> = {
  implemented: { label: "Implemented in test", meaning: "Built and running against the official Merchant Swish Simulator (MSS) only. No real money." },
  simulated: { label: "Simulated", meaning: "Our own clearly labelled demo screen stands in for the real step. It proves nothing." },
  different: { label: "Different", meaning: "Something with a similar purpose exists, but it works differently from the guide." },
  notBuilt: { label: "Not built", meaning: "Nothing in this demo does this step. Future work only." },
};

export type SwishFlowStep = {
  n: number;
  label: string;
  from: SwishFlowRole;
  to: SwishFlowRole;
  status: SwishFlowStatus;
  short: string;
  detail: string;
};

export const SWISH_FLOW_STEPS: readonly SwishFlowStep[] = [
  { n: 1, label: "Choose Swish payment", from: "consumer", to: "merchantUi", status: "implemented",
    short: "Choose Swish in Choose payment.",
    detail: "In the Choose payment dialog the renter chooses Swish (or the demo wallet) and presses Pay with Swish." },
  { n: 2, label: "Start payment", from: "merchantUi", to: "merchantBackend", status: "different",
    short: "Creates a local booking challenge, not a Swish payment.",
    detail: "Our backend records the request and a short-lived local payment capability. No Swish call is made at this point." },
  { n: 3, label: "Create payment request", from: "merchantBackend", to: "swishServer", status: "implemented",
    short: "MSS request, deferred until the phone confirms.",
    detail: "Our backend creates the MSS test payment request over mutual TLS, but only after the phone has chosen an outcome and pressed Simulate verification. The guide sends it before the QR code exists." },
  { n: 4, label: "Receive request token", from: "swishServer", to: "merchantBackend", status: "notBuilt",
    short: "No Swish request token.",
    detail: "No Swish payment request token is requested or stored. The random token in our QR link is our own capability, not a Swish token." },
  { n: 5, label: "Generate QR code", from: "merchantBackend", to: "swishServer", status: "different",
    short: "Our own HTTPS QR, made before any MSS call.",
    detail: "The laptop shows our own QR code for a local HTTPS link (/pay with a short capability in the URL fragment), valid for at most 10 minutes. It is not an official Swish QR code and Swish's QR service is not called." },
  { n: 6, label: "Scan QR code", from: "swishApp", to: "merchantBackend", status: "different",
    short: "Any phone camera opens our web page.",
    detail: "An ordinary phone camera opens the link in the browser. The Swish app is never opened." },
  { n: 7, label: "Retrieve payment request", from: "swishApp", to: "swishServer", status: "different",
    short: "The phone page reads our local challenge.",
    detail: "The phone page loads the server-provided amount from our backend, not from Swish." },
  { n: 8, label: "Accept payment request", from: "swishApp", to: "swishServer", status: "simulated",
    short: "Successful or Failed, side by side.",
    detail: "On our Swish-inspired demo sheet the tester chooses Successful payment or Failed payment. That selects which MSS test outcome is requested later; it approves nothing." },
  { n: 9, label: "Request signing", from: "swishServer", to: "bankid", status: "notBuilt",
    short: "No Swish-to-BankID call.",
    detail: "Swish asks BankID to sign. Nothing in this demo talks between Swish and BankID." },
  { n: 10, label: "Poll until signing is OK", from: "swishServer", to: "bankid", status: "notBuilt",
    short: "No signing poll.",
    detail: "There is no signing order, so nothing polls for one." },
  { n: 11, label: "Accept payment request response", from: "swishServer", to: "swishApp", status: "notBuilt",
    short: "No Swish app response.",
    detail: "There is no Swish app, so no response is returned to it." },
  { n: 12, label: "Switch to BankID app", from: "swishApp", to: "bankid", status: "simulated",
    short: "Our labelled BankID simulator screen.",
    detail: "The phone page switches to our own clearly labelled BankID simulator web screen. No BankID app is opened in the ordinary flow." },
  { n: 13, label: "Consumer signs", from: "bankid", to: "bankid", status: "simulated",
    short: "Simulate verification: no identity proof.",
    detail: "The tester presses Simulate verification. There is no PIN, personal number, signature or BankID API call. Cancel starts no payment." },
  { n: 14, label: "Sign OK", from: "bankid", to: "swishServer", status: "notBuilt",
    short: "No BankID result reaches Swish.",
    detail: "No signature exists, so nothing reports one to Swish." },
  { n: 15, label: "Payment confirmation callback", from: "swishServer", to: "merchantBackend", status: "implemented",
    short: "MSS callback, then a status read over mTLS.",
    detail: "MSS calls our callback URL. The callback body is only a notification; our backend reads the final status from MSS over mutual TLS before trusting it." },
  { n: 16, label: "Inform consumer that payment was successful", from: "merchantUi", to: "consumer", status: "implemented",
    short: "Only a server-verified PAID shows success.",
    detail: "Laptop and phone show the result only after the backend has verified PAID (or a confirmed failure). Created or pending payments are never shown as paid; unknown results stay unknown." },
];

/* What actually happens in this demo, in order. */
export const SWISH_DEMO_ORDER: readonly { text: string; steps: number[] }[] = [
  { text: "The renter chooses Swish and presses Pay with Swish on the laptop.", steps: [1] },
  { text: "Our backend creates a local payment capability, and the laptop shows our own HTTPS QR code (not an official Swish QR, no Swish request token).", steps: [2, 4, 5] },
  { text: "An ordinary phone camera opens the /pay link in the browser.", steps: [6, 7] },
  { text: "The phone shows Successful payment and Failed payment side by side; the tester picks one.", steps: [8] },
  { text: "Our clearly labelled BankID simulator appears. It proves no identity.", steps: [12] },
  { text: "The tester presses Simulate verification.", steps: [13] },
  { text: "Only now does the existing backend operation submit the MSS test payment request and resolve its status over mutual TLS.", steps: [3, 15] },
  { text: "Laptop and phone show the verified result.", steps: [16] },
];

export function swishFlowCounts(steps: readonly SwishFlowStep[] = SWISH_FLOW_STEPS): Record<SwishFlowStatus, number> {
  const counts: Record<SwishFlowStatus, number> = { implemented: 0, simulated: 0, different: 0, notBuilt: 0 };
  for (const s of steps) counts[s.status] += 1;
  return counts;
}
