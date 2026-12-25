import type { Metadata } from "next";
import "./globals.css";
import { MatchCatalogProvider } from "../components/MatchCatalogProvider";
import { SiteHeader } from "../components/SiteHeader";

export const metadata: Metadata = {
  title: "C9 Oracle | Tactical Coaching & xRW Telemetry HUD",
  description: "Cloud9 Tactical Intelligence and Micro-Mistake Analysis System",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="bg-slate-50 text-slate-900 antialiased selection:bg-cyan-500 selection:text-white">
        <MatchCatalogProvider hasGlobalHeader>
          <SiteHeader isGlobal />
          {children}
        </MatchCatalogProvider>
      </body>
    </html>
  );
}
