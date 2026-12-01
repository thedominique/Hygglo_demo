import type { CSSProperties } from "react";
import styles from "./architecture-flow.module.css";

/* Original numbered flow of THIS demo's architecture (Browser, Next.js, Express, PostgreSQL, external test services).
   Drawn as real lists: wide containers show lifelines and horizontal arrows, narrow ones stack the same steps as cards
   with "From → To" written out. Facts checked against apps/api/src/{bookingPaymentChallenges,bookingPayments,swish,swishProvider}.ts. */

export const ARCH_LANES = [
  { id: "client", name: "Clients", sub: "Laptop browser · phone /pay · Expo app" },
  { id: "web", name: "Next.js", sub: "Pages and same-origin proxy" },
  { id: "api", name: "Express API", sub: "Rules, sessions, provider calls" },
  { id: "db", name: "PostgreSQL", sub: "Bookings and transactions" },
  { id: "ext", name: "External services", sub: "Swish Merchant Simulator (test) · OpenAI (real, optional)" },
] as const;

export type ArchStep = {
  n: string; from: number; to: number; actor: string; target: string;
  label: string; detail: string; optional?: boolean;
};

/* Main path: a renter pays a pending booking by QR, with a laptop and a phone. */
export const ARCH_MAIN: ArchStep[] = [
  { n: "1", from: 0, to: 1, actor: "Laptop browser", target: "Next.js", label: "Create pending booking; choose Swish QR",
    detail: "The booking is created as pending_payment first. The browser only ever calls the web origin. DEMO_API_KEY and certificates never reach it." },
  { n: "2", from: 1, to: 2, actor: "Next.js", target: "Express API", label: "Mint a pay link for that booking",
    detail: "POST /v1/bookings/:id/payment-challenge. Only the renter, signed in, with a booking awaiting payment. The link is valid for at most 10 minutes." },
  { n: "3", from: 2, to: 3, actor: "Express API", target: "PostgreSQL", label: "Save the link hash",
    detail: "Only a hash of the short-lived capability token is stored. It is not one-use: the phone can inspect and retry with it until it expires. The laptop shows the QR." },
  { n: "4", from: 0, to: 1, actor: "Phone /pay", target: "Next.js", label: "Scan: opens our own /pay page",
    detail: "The QR holds a link to this demo site, not to the Swish app. The phone is a second web client with no sign-in; the token in the link is its capability. No real Swish app, signature or money is involved." },
  { n: "5", from: 0, to: 2, actor: "Phone /pay", target: "Express API via Next.js", label: "Choose outcome; simulate verification",
    detail: "Sent through the Next.js proxy: inspect the link (repeatable), then resolve with one demo outcome. The choice is saved once and cannot change. The web verification step is a BankID UI simulator with no API call; genuine BankID TEST is optional, off by default and needs server setup." },
  { n: "6", from: 2, to: 4, actor: "Express API", target: "Swish Simulator", label: "Create a test payment request",
    detail: "Server-side, mutual TLS, 10-second deadline. The request is stored before the call and is idempotent by requestId. An unclear network result stays UNKNOWN and is never re-sent." },
  { n: "7", from: 4, to: 2, actor: "Swish Simulator", target: "Express API", label: "Callback: a hint only",
    detail: "POST /v1/swish/callbacks/:id/:token with an HMAC token. It only prompts a look; it never marks anything paid." },
  { n: "8", from: 2, to: 4, actor: "Express API", target: "Swish Simulator", label: "Retrieve the status",
    detail: "The backend asks the simulator for the final status over mutual TLS (GET /api/v1/paymentrequests/:id). A background pass runs every 8 seconds, with a 12-second lease per booking." },
  { n: "9", from: 2, to: 3, actor: "Express API", target: "PostgreSQL", label: "Save PAID, FAILED or UNKNOWN",
    detail: "Only a retrieved PAID funds and sends the pending request. Owner approval is a separate, later step, and a confirmed reservation is never treated as paid on its own." },
  { n: "10", from: 2, to: 0, actor: "Express API", target: "Laptop and phone", label: "Both screens poll and update",
    detail: "Both screens use bounded fast polling while waiting. No real money moves and nothing is faked locally." },
];

/* Separate paths that do not belong to the payment sequence. */
export const ARCH_BRANCHES: ArchStep[] = [
  { n: "A", from: 2, to: 4, actor: "Express API", target: "OpenAI", label: "Title and cover suggestions",
    detail: "Create listing only, called by the API, never by the browser. OpenAI is a real external service, not a test one, and receives the title and cover photo and nothing else. It is separate from payment.", optional: true },
  { n: "B", from: 0, to: 2, actor: "Expo native app", target: "Express API", label: "Native app calls the API directly",
    detail: "Expo screens use the same REST API and shared Zod contracts without going through Next.js." },
];

function Lanes({ idPrefix }: { idPrefix: string }) {
  return (
    <ul className={styles.lanes} aria-label="Actors, left to right">
      {ARCH_LANES.map((l, i) => (
        <li key={l.id} className={styles.lane} data-lane={l.id} id={`${idPrefix}-lane-${l.id}`} style={{ "--i": i } as CSSProperties}>
          {l.id === "ext" && (
            <span className={`${styles.logo} ${styles.logoSwish}`} aria-hidden="true">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className={styles.logoLight} src="/integrations/swish-secondary-light.svg" width={58} height={18} alt="" />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className={styles.logoDark} src="/integrations/swish-secondary-dark.png" width={59} height={18} alt="" />
            </span>
          )}
          <strong>{l.name}</strong>
          <span>{l.sub}</span>
        </li>
      ))}
    </ul>
  );
}

function Steps({ steps, label }: { steps: ArchStep[]; label: string }) {
  return (
    <ol className={styles.steps} aria-label={label}>
      {steps.map((s) => {
        const left = Math.min(s.from, s.to), width = Math.abs(s.to - s.from) + 1;
        const dir = s.to > s.from ? "right" : "left";
        return (
          <li key={s.n} className={styles.step} data-step={s.n} data-dir={dir} data-optional={s.optional ? "true" : undefined}
            style={{ "--a": left + 1, "--w": width } as CSSProperties}>
            <span className={styles.route}>{s.actor} → {s.target}</span>
            <span className={styles.arrow}>
              <span className={styles.badge} aria-hidden="true">{s.n}</span>
              <span className={styles.label}>
                <span className="sr-only">Step {s.n}: </span>{s.label}
                {s.optional && <em> · optional</em>}
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function ArchitectureFlow({ idPrefix = "arch" }: { idPrefix?: string }) {
  const titleId = `${idPrefix}-title`, descId = `${idPrefix}-desc`;
  return (
    <figure className={styles.figure} aria-labelledby={titleId} aria-describedby={descId} data-architecture-flow>
      <h3 id={titleId} className={styles.title}>Paying a booking by QR: who talks to whom</h3>
      <p id={descId} className={styles.desc}>
        Read top to bottom. Each arrow is one request or response, numbered in order. Only servers reach the database and outside services.
      </p>
      <div className={styles.viewport} role="group" aria-label="Architecture diagram, scrolls sideways on narrow screens" tabIndex={0}>
        <div className={styles.canvas}>
          <Lanes idPrefix={idPrefix} />
          <Steps steps={ARCH_MAIN} label="Payment sequence, steps 1 to 10" />
          <p className={styles.sub}>Separate paths</p>
          <Steps steps={ARCH_BRANCHES} label="Separate paths A and B" />
        </div>
      </div>
      <p className={styles.note}>
        Simulator only: the Merchant Swish Simulator is a test service. The QR opens this site, there is no real money, no real signature and no production Swish endpoint.
      </p>
      <details className={styles.details}>
        <summary>Step details</summary>
        <ol className={styles.legend} aria-label="Step details">
          {[...ARCH_MAIN, ...ARCH_BRANCHES].map((s) => (
            <li key={s.n} data-legend={s.n}>
              <span className={styles.badge} aria-hidden="true">{s.n}</span>
              <span><strong>{s.label}.</strong> {s.detail}</span>
            </li>
          ))}
        </ol>
      </details>
    </figure>
  );
}
