import type { CSSProperties } from "react";
import styles from "./swish-flow-map.module.css";
import {
  SWISH_DEMO_ORDER, SWISH_FLOW_ROLES, SWISH_FLOW_SOURCE, SWISH_FLOW_STATUS, SWISH_FLOW_STEPS, swishFlowCounts,
  type SwishFlowRole, type SwishFlowStatus,
} from "./swish-flow-map-data";

/* Our own redrawn map of the 16 numbered steps in Swish's public QR guide, marking what this demo has.
   Not the original image and not affiliated with Swish. Rendered as real lists: on a wide container the steps
   sit on role lanes with thin arrows; on a narrow one every step stacks as a card with "From → To" written out.
   overview: legend, counts and the demo's actual order (Booking and payments).
   detail: the full 16-step map, legend and actual order (Integrations: Swish).
   idPrefix keeps ids unique when both variants are on one page. */

const STATUS_ORDER: SwishFlowStatus[] = ["implemented", "simulated", "different", "notBuilt"];
const roleIndex = (r: SwishFlowRole) => SWISH_FLOW_ROLES.findIndex((x) => x.id === r);
const roleName = (r: SwishFlowRole) => SWISH_FLOW_ROLES[roleIndex(r)].name;

export function SwishStatusBadge({ status }: { status: SwishFlowStatus }) {
  return <span className={`${styles.badge} ${styles[status]}`} data-status={status}>{SWISH_FLOW_STATUS[status].label}</span>;
}

function Legend({ id }: { id: string }) {
  const counts = swishFlowCounts();
  return (
    <div className={styles.legendBox}>
      <h4 id={id} className={styles.subhead}>Status legend</h4>
      <ul className={styles.legend} aria-labelledby={id}>
        {STATUS_ORDER.map((s) => (
          <li key={s}>
            <span className={styles.legendKey}>
              <span className={`${styles.sample} ${styles[`line_${s}`]}`} aria-hidden="true" />
              <SwishStatusBadge status={s} />
              <span className={styles.count}>{counts[s]} of {SWISH_FLOW_STEPS.length} steps</span>
            </span>
            <span className={styles.meaning}>{SWISH_FLOW_STATUS[s].meaning}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function DemoOrder({ id }: { id: string }) {
  return (
    <div className={styles.orderBox}>
      <h4 id={id} className={styles.subhead}>What this demo actually does, in order</h4>
      <ol className={styles.order} aria-labelledby={id}>
        {SWISH_DEMO_ORDER.map((o) => (
          <li key={o.text}>
            <span>{o.text}</span>{" "}
            <span className={styles.refs}>Guide step{o.steps.length > 1 ? "s" : ""} {o.steps.join(", ")}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Attribution() {
  return (
    <p className={styles.attribution}>
      Step numbers and labels follow <a href={SWISH_FLOW_SOURCE.href} rel="noreferrer">{SWISH_FLOW_SOURCE.title}</a>. This map is our own
      drawing for an independent demo; it is not the original diagram and implies no affiliation with Swish.
    </p>
  );
}

function FullMap({ id, detail }: { id: string; detail: boolean }) {
  const lanes = SWISH_FLOW_ROLES.length;
  return (
    <div className={styles.mapBox}>
      <h4 id={id} className={styles.subhead}>The 16 guide steps, marked for this demo</h4>
      <div className={styles.map}>
        <div className={styles.lanesHead} aria-hidden="true">
          <span />
          {SWISH_FLOW_ROLES.map((r) => <span key={r.id} className={styles.role}><strong>{r.name}</strong><small>{r.note}</small></span>)}
        </div>
        <ol className={styles.steps} aria-labelledby={id}>
          {SWISH_FLOW_STEPS.map((s) => {
            const a = roleIndex(s.from), b = roleIndex(s.to);
            const lo = Math.min(a, b), span = Math.abs(a - b) + 1;
            const dir = a === b ? "self" : a < b ? "right" : "left";
            const arrow = { gridColumn: `${lo + 1} / span ${span}`, gridRow: 1, "--span": span } as CSSProperties;
            return (
              <li key={s.n} className={`${styles.step} ${styles[s.status]}`} data-step={s.n} data-status={s.status}>
                <div className={styles.stepText}>
                  <p className={styles.stepTitle}><span className={styles.num}>{s.n}.</span> {s.label}</p>
                  <SwishStatusBadge status={s.status} />
                  <p className={styles.route}>{roleName(s.from)} → {roleName(s.to)}</p>
                  <p className={styles.note}>{detail ? s.detail : s.short}</p>
                </div>
                <div className={styles.lanes} style={{ "--lanes": lanes } as CSSProperties} aria-hidden="true">
                  {SWISH_FLOW_ROLES.map((r, i) => <span key={r.id} className={styles.life} style={{ gridColumn: i + 1, gridRow: 1 }} />)}
                  <span className={`${styles.arrow} ${styles[`dir_${dir}`]} ${styles[`line_${s.status}`]}`} style={arrow}>
                    <span className={styles.arrowNum}>{s.n}</span>
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}

export function SwishFlowMap({ variant, idPrefix }: { variant: "overview" | "detail"; idPrefix: string }) {
  const id = (part: string) => `${idPrefix}-${part}`;
  return (
    <section className={styles.root} data-variant={variant} aria-labelledby={id("title")}>
      <h3 id={id("title")} className={styles.title}>
        {variant === "overview" ? "Swish payment: how this demo compares with the guide" : "Swish QR guide, step by step"}
      </h3>
      <p className={styles.warn}>
        <strong>Order differs:</strong> our QR code is a local HTTPS link made before any Swish call, and the MSS test payment request
        is sent only after the phone confirms. It is not an official Swish QR code and carries no Swish payment request token.
      </p>
      <Legend id={id("legend")} />
      {variant === "detail" ? <FullMap id={id("steps")} detail /> : null}
      <DemoOrder id={id("order")} />
      {variant === "overview" ? (
        <p className={styles.more}>The full 16-step map is under <a href="#integration-swish">Integrations: Swish</a>.</p>
      ) : (
        <p className={styles.note}>
          The optional genuine BankID <em>test</em> sign-in is a separate, off-by-default identity check. It is not Swish signing and does not
          implement steps 9 to 14.
        </p>
      )}
      <Attribution />
    </section>
  );
}
