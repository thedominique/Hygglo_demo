import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { PaymentPageBoundary } from "../components/payment-page-boundary";
import { Providers } from "../components/providers";
import { SessionProvider } from "../components/session-provider";
import { SiteHeader } from "../components/site-header";
import { DemoTour, DemoTourControls } from "../components/demo-tour";
import { CatalogueReturnTracker } from "../components/catalogue-return";
import "./design-system/tokens.css";
import "./design-system/components.css";
import "./globals.css";
import "../components/form-validation.css";

export const metadata: Metadata = {
  title: "Dominique Hygglo Demo | Independent rental catalogue",
  description: "Explore fictional rental listings, demo bookings and messages. An independent demo by Dominique, not affiliated with Hygglo. No real payments.",
  robots: { index: false, follow: false },
  icons: { icon: "/favicon.svg" },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-scroll-behavior="smooth">
      <body>
        <PaymentPageBoundary site={<Providers><SessionProvider>
          <a className="skip-link" href="#main-content">Skip to content</a>
            <SiteHeader />
          {children}
          <DemoTour />
          <CatalogueReturnTracker />
          <footer className="site-footer wrap">
            <div><strong>Dominique Hygglo Demo</strong><p>An independent rental marketplace demo.</p><Link className="hd-btn hd-btn--outline hd-btn--sm" href="/about">How this demo is built <span aria-hidden="true">↗</span></Link><DemoTourControls /></div>
            <p>Independent project. Not affiliated with Hygglo.<br />Shared demo accounts: do not enter personal information.<br />Demo bookings only. No real money moves.</p>
          </footer>
        </SessionProvider></Providers>}>{children}</PaymentPageBoundary>
      </body>
    </html>
  );
}
