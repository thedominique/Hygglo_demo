"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, type RefObject } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useSession } from "./session-provider";
import { usePendingApprovals } from "./pending-approvals-provider";
import { approvalAccountLabel } from "./pending-approvals";
import { loginHref } from "../lib/market-client";
import { ProfileAvatar } from "./profile-avatar";
import { DemoTourMenuItem, resetDemoTour } from "./demo-tour";
import styles from "./session-nav.module.css";

export const accountLinks = [
  { href: "/account", label: "My account & balance" },
  { href: "/create", label: "Create a listing" },
  { href: "/requests", label: "Rental requests" },
] as const;


const MENU_MS = 180;
const reducedMotion = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const setInert = (menu: HTMLDetailsElement, on: boolean) => { const panel = menu.querySelector<HTMLElement>(":scope > div"); if (panel) panel.inert = on; };

/** A native <details> menu that eases open and closed. The summary toggle is handled here so closing can play
    before `open` is removed; reduced motion closes at once. Outside pointer, Escape (focus back to the trigger)
    and route/user changes close it. */
function useAnimatedMenu(menu: RefObject<HTMLDetailsElement | null>, resetKey: string) {
  const timer = useRef(0);
  const finish = useCallback(() => { const el = menu.current; window.clearTimeout(timer.current); timer.current = 0; if (el) { el.open = false; delete el.dataset.state; setInert(el, false); } }, [menu]);
  const close = useCallback(() => {
    const el = menu.current;
    if (!el?.open || el.dataset.state === "closing") return;
    if (reducedMotion()) return finish();
    el.dataset.state = "closing";
    setInert(el, true); // links stop taking focus or clicks while the exit plays
    timer.current = window.setTimeout(finish, MENU_MS);
  }, [menu, finish]);
  const open = useCallback(() => { const el = menu.current; if (!el) return; window.clearTimeout(timer.current); timer.current = 0; setInert(el, false); el.open = true; el.dataset.state = "open"; }, [menu]);
  useEffect(() => { finish(); }, [resetKey, finish]);
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !menu.current?.contains(event.target)) close(); };
    document.addEventListener("pointerdown", outside);
    return () => { document.removeEventListener("pointerdown", outside); window.clearTimeout(timer.current); };
  }, [menu, close]);
  const summaryProps = { onClick: (event: { preventDefault(): void }) => { event.preventDefault(); const el = menu.current; if (el?.open && el.dataset.state !== "closing") close(); else open(); } };
  const onKeyDown = (event: { key: string }) => { if (event.key === "Escape" && menu.current?.open) { close(); menu.current.querySelector("summary")?.focus(); } };
  return { close, summaryProps, onKeyDown };
}

const Chevron = () => <svg className={styles.arrow} viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m5 7.5 5 5 5-5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" /></svg>;

/** Desktop auth control: log in, or avatar (to the account) plus a separate arrow that opens the account menu.
    Both carry the Test steps item; the guide never opens itself. */
export function SessionNav() {
  const { user, loading, error, logout } = useSession();
  const approvals = usePendingApprovals(user?.id);
  const pathname = usePathname();
  const router = useRouter();
  const menu = useRef<HTMLDetailsElement>(null);
  const { close, summaryProps, onKeyDown } = useAnimatedMenu(menu, `${pathname}|${user?.id ?? ""}`);
  if (!user) return <span className={styles.group}>
    <details ref={menu} className={styles.menu} onKeyDown={onKeyDown}>
      <summary className={styles.trigger} data-tour-menu-trigger aria-label="Menu, test steps" title="Menu" {...summaryProps}><Chevron /></summary>
      <div className={styles.dropdown}>
        <DemoTourMenuItem className={styles.logout} onDone={close} />
      </div>
    </details>
    <Link className="hd-btn hd-btn--secondary hd-btn--sm" href={loginHref(pathname)}>Log in</Link>{error && <span className={styles.notice} title={error}>Login unavailable</span>}
  </span>;
  return <div className={styles.group}>
    <Link className={styles.accountLink} data-toast-anchor="profile" href="/account" onClick={close} aria-label={approvalAccountLabel(user.name, approvals)} title={approvalAccountLabel(user.name, approvals)}>
      <ProfileAvatar id={user.id} name={user.name} />
      {approvals > 0 ? <span className={styles.unreadDot} aria-hidden="true" data-testid="approval-dot" /> : null}
    </Link>
    <details ref={menu} className={styles.menu} onKeyDown={onKeyDown}>
      <summary className={styles.trigger} data-tour-menu-trigger aria-label={`Account menu for ${user.name}`} {...summaryProps}><Chevron /></summary>
      <div className={styles.dropdown}>
        <p className={styles.identity}>{user.name}<small>Fictional demo account</small></p>
        {accountLinks.map((link) => <Link key={link.href} href={link.href} onClick={close}>{link.label}</Link>)}
        <DemoTourMenuItem className={styles.logout} onDone={close} />
        <button className={styles.logout} type="button" onClick={() => { resetDemoTour(); close(); }} title="Clears only the Test steps progress">Reset test steps</button>
        <button className={styles.logout} type="button" disabled={loading} onClick={() => { void logout().then(() => { close(); router.refresh(); }).catch(() => {}); }}>{loading ? "Logging out…" : "Log out"}</button>
        {error && <p className={styles.notice} role="alert">{error}</p>}
      </div>
    </details>
  </div>;
}

/** The same account navigation as full-width rows, for the mobile menu sheet. */
export function SessionSheetAccount({ onNavigate }: { onNavigate: () => void }) {
  const { user, loading, error, logout } = useSession();
  const approvals = usePendingApprovals(user?.id);
  const pathname = usePathname();
  const router = useRouter();
  if (!user) return <div className={styles.sheetAccount}><DemoTourMenuItem className={styles.sheetRow} onDone={onNavigate} /><Link className="hd-btn hd-btn--primary hd-btn--block" href={loginHref(pathname)} onClick={onNavigate}>Log in</Link>{error && <p className={styles.notice} role="alert">{error}</p>}</div>;
  return <div className={styles.sheetAccount}>
    <p className={styles.identity}><ProfileAvatar id={user.id} name={user.name} />{user.name}<small>Fictional demo account</small></p>
    {accountLinks.map((link) => <Link key={link.href} className={styles.sheetRow} href={link.href} onClick={onNavigate}>
      {link.label}{link.href === "/account" && approvals > 0 ? <span className={styles.sheetBadge}>{approvals} to approve</span> : null}
    </Link>)}
    <DemoTourMenuItem className={styles.sheetRow} onDone={onNavigate} />
    <button className={styles.sheetRow} type="button" onClick={() => { resetDemoTour(); onNavigate(); }}>Reset test steps</button>
    <button className={styles.sheetRow} type="button" disabled={loading} onClick={() => { void logout().then(() => { onNavigate(); router.refresh(); }).catch(() => {}); }}>{loading ? "Logging out…" : "Log out"}</button>
    {error && <p className={styles.notice} role="alert">{error}</p>}
  </div>;
}
