"use client";
import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useRef, type MouseEvent } from "react";
import { isCurrentPageNavigation, isRouteChangeNavigation, navigationScrollBehavior, routeEnterDuration } from "../lib/header-navigation";
import { usePathname } from "next/navigation";
import { SessionNav, SessionSheetAccount } from "./session-nav";
import { usePendingApprovals } from "./pending-approvals-provider";
import { useSession } from "./session-provider";
import styles from "./site-header.module.css";

const links = [
  { href: "/", label: "Rent", current: (path: string) => path === "/" || path.startsWith("/listings") },
  { href: "/create", label: "Create listing", current: (path: string) => path.startsWith("/create") },
  { href: "/about", label: "About the demo", current: (path: string) => path.startsWith("/about") },
];

export function SiteHeader() {
  const pathname = usePathname();
  const { user } = useSession();
  const approvals = usePendingApprovals(user?.id);
  const sheet = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const root = useRef<HTMLElement>(null);
  const entering = useRef(false);
  // The sheet slides out before the native close; reduced motion (or no Web Animations) closes at once.
  const closing = useRef<Animation | null>(null);
  const close = useCallback(() => {
    const el = sheet.current;
    if (!el?.open || closing.current) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || typeof el.animate !== "function") { el.close(); return; }
    const anim = el.animate([{ transform: "none", opacity: 1 }, { transform: "translateY(24px)", opacity: 0 }], { duration: 180, easing: "ease-in", fill: "forwards" });
    closing.current = anim;
    el.dataset.closing = "true";
    const done = () => { if (closing.current !== anim) return; closing.current = null; delete el.dataset.closing; if (el.open) el.close(); anim.cancel(); };
    anim.finished.then(done, done);
  }, []);
  const open = () => { const el = sheet.current; if (!el) return; if (closing.current) { const a = closing.current; closing.current = null; delete el.dataset.closing; a.cancel(); } if (!el.open) { wasOpen.current = true; el.showModal(); } };
  const navigate = (event: MouseEvent<HTMLAnchorElement>) => {
    const link = event.currentTarget;
    if (!isCurrentPageNavigation(event, link.href, window.location.href, link.target)) { entering.current = isRouteChangeNavigation(event, link.href, window.location.href, link.target); return; }
    event.preventDefault();
    close();
    window.scrollTo({ top: 0, behavior: navigationScrollBehavior(window.matchMedia("(prefers-reduced-motion: reduce)").matches) });
  };

  useEffect(close, [pathname, close]);
  // Header-link route changes fade the incoming <main> in. It runs in the commit that shows the new route, before
  // paint, so the old page never animates. A <main> that replaces it during the fade (Suspense fallback -> content)
  // continues at the same progress instead of restarting. Opacity only: no geometry change, nothing stays hidden.
  useLayoutEffect(() => {
    if (!entering.current) return;
    entering.current = false;
    const duration = routeEnterDuration(window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    if (!duration || typeof Element.prototype.animate !== "function") return;
    const start = performance.now();
    const fade = (main: Element) => {
      const elapsed = performance.now() - start;
      if (elapsed >= duration) return;
      const animation = main.animate([{ opacity: 0.45 }, { opacity: 1 }], { duration, easing: "cubic-bezier(.2, .7, .2, 1)" });
      animation.currentTime = elapsed;
    };
    const first = document.querySelector("main");
    if (first) fade(first);
    const observer = new MutationObserver((records) => {
      for (const record of records) for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        const main = node.matches("main") ? node : node.querySelector("main");
        if (main) fade(main);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const timer = window.setTimeout(() => observer.disconnect(), duration);
    return () => { window.clearTimeout(timer); observer.disconnect(); };
  }, [pathname]);
  useEffect(() => {
    const wide = window.matchMedia("(min-width: 1024px)");
    const onChange = () => { if (wide.matches) close(); };
    wide.addEventListener("change", onChange);
    return () => wide.removeEventListener("change", onChange);
  }, [close]);

  useEffect(() => {
    // One rAF-coalesced passive listener writes a data attribute; no React state, so scrolling never re-renders.
    let frame = 0;
    const apply = () => { frame = 0; const el = root.current; if (!el) return; const was = el.dataset.scrolled === "true"; const next = window.scrollY > (was ? 4 : 24); if (next !== was) el.dataset.scrolled = String(next); };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(apply); };
    apply();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => { window.removeEventListener("scroll", onScroll); if (frame) cancelAnimationFrame(frame); };
  }, []);

  return <header ref={root} className={styles.sticky} data-site-header data-scrolled="false">
    <div className={`hd-header wrap ${styles.header}`}>
    <Link prefetch={true} className={`hd-logo ${styles.logo}`} href="/" onClick={navigate} aria-label="Dominique Hygglo Demo home">
      <span className="hd-logo__mark" aria-hidden="true">d.</span>
      <span className="hd-logo__name">Dominique<small>Hygglo Demo</small></span>
    </Link>
    {pathname === "/" && <span className={styles.aiSlot} data-ai-nav-slot />}
    <div className={`hd-nav ${styles.nav}`}>
      <nav className={styles.links} aria-label="Main">
        {links.map((link) => <Link key={link.href} prefetch={link.href !== "/about"} href={link.href} onClick={navigate} aria-current={link.current(pathname) ? "page" : undefined}>{link.label}</Link>)}
      </nav>
      <SessionNav />
    </div>
    <button ref={opener} type="button" data-toast-anchor="profile" className={`hd-btn hd-btn--outline hd-btn--icon hd-header__menu ${styles.menuButton}`} aria-label={approvals > 0 ? `Menu, ${approvals} ${approvals === 1 ? "request needs" : "requests need"} your approval` : "Menu"} aria-haspopup="dialog" onClick={open}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true"><path d="M4 8h16M4 16h16" /></svg>
      {approvals > 0 ? <span className={styles.menuDot} aria-hidden="true" /> : null}
    </button>
    <dialog
      ref={sheet}
      className={`hd-sheet ${styles.sheet}`}
      aria-label="Menu"
      onClick={(event) => { if (event.target === event.currentTarget) close(); }}
      onCancel={(event) => { event.preventDefault(); close(); }}
      onClose={() => { if (wasOpen.current) { wasOpen.current = false; opener.current?.focus(); } }}
    >
      <div className="hd-sheet__grab" aria-hidden="true" />
      <div className={styles.sheetHead}>
        <span className={styles.sheetTitle}>Menu</span>
        <button type="button" className="hd-btn hd-btn--outline hd-btn--icon hd-btn--sm" aria-label="Close menu" onClick={close}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </div>
      <nav className={styles.sheetNav} aria-label="Main">
        {links.map((link) => <Link key={link.href} className={styles.sheetLink} href={link.href} aria-current={link.current(pathname) ? "page" : undefined} onClick={(event) => { navigate(event); close(); }}>{link.label}</Link>)}
      </nav>
      <SessionSheetAccount onNavigate={close} />
    </dialog>
    </div>
  </header>;
}
