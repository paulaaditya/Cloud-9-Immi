"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { Cloud9Logo } from "./Cloud9Logo";
import { EnsureMatchCatalog, useMatchCatalog } from "./MatchCatalogProvider";
import { SiteHeader } from "./SiteHeader";
import { GlassButton } from "./liquid-glass";

interface ShowcaseSection {
  id: string;
  testId: string;
  layout: "text-left" | "media-left";
  eyebrow: string;
  title: string;
  summary: string;
  bullets: readonly [string, string, string];
  screenshotSrc: string;
  screenshotAlt: string;
  windowLabel: string;
  caption: string;
}

const SHOWCASE_SECTIONS: readonly ShowcaseSection[] = [
  {
    id: "what-it-is",
    testId: "section-what-it-is",
    layout: "text-left",
    eyebrow: "Tactical Intelligence Hub",
    title: "What C9 Oracle Is",
    summary:
      "A unified VALORANT coaching workspace built on real VCT match telemetry. Move seamlessly from tournament schedules and team stats to round-by-round breakdowns.",
    bullets: [
      "Curated VCT match catalog with Cloud9 series front and center",
      "Real-time scoreboards, map pools, and tournament event hubs",
      "Built for fast pre-match scouting and post-match debriefs",
    ],
    screenshotSrc: "/screenshots/app-overview.png",
    screenshotAlt: "Cloud9 Oracle tactical workspace showing a Cloud9 winning match",
    windowLabel: "CLOUD9 WIN // MATCH WORKSPACE",
    caption: "Full tactical workspace view featuring live series context and coaching telemetry.",
  },
  {
    id: "ai-helper",
    testId: "section-ai-helper",
    layout: "media-left",
    eyebrow: "AI Coaching Assistant",
    title: "The AI Helper (Wingman)",
    summary:
      "Wingman sits beside your match review and translates raw round events into concise, actionable coaching takeaways grounded in the current map and round.",
    bullets: [
      "Context-aware answers tied directly to the selected round and callouts",
      "Highlights key momentum swings, first deaths, and utility trades",
      "Collapsible sidebar built to stay out of the way until you ask",
    ],
    screenshotSrc: "/screenshots/ai-helper.png",
    screenshotAlt: "Wingman AI Coach assistant analyzing a Cloud9 victory",
    windowLabel: "CLOUD9 WIN // WINGMAN AI COACH",
    caption: "Wingman breaking down round impact and tactical adjustments during a Cloud9 victory.",
  },
  {
    id: "replay-vod",
    testId: "section-replay-vod",
    layout: "text-left",
    eyebrow: "Frame-Accurate Review",
    title: "2D Replay with VOD Review",
    summary:
      "Step through every engagement on a crisp 2D tactical minimap while staying locked in sync with the official broadcast VOD.",
    bullets: [
      "Synchronized round scrubbing between the 2D minimap and broadcast video",
      "Live kill feed, spike state, and callout overlays on every tick",
      "Built-in telestration tools for sketching setups and mid-round reads",
    ],
    screenshotSrc: "/screenshots/replay-vod.png",
    screenshotAlt: "2D Replay and VOD Review synchronized on a Cloud9 win",
    windowLabel: "CLOUD9 WIN // 2D REPLAY + VOD SYNC",
    caption: "Side-by-side 2D replay canvas and synchronized broadcast VOD on a decisive Cloud9 map.",
  },
];

interface ScreenshotFrameProps {
  section: ShowcaseSection;
}

function ScreenshotFrame({ section }: ScreenshotFrameProps) {
  const [failed, setFailed] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    setFailed(false);
    if (imgRef.current && imgRef.current.complete && imgRef.current.naturalWidth === 0) {
      setFailed(true);
    }
  }, [section.screenshotSrc]);

  const handleError = useCallback(() => {
    setFailed(true);
  }, []);

  return (
    <div className="rounded-2xl bg-[#06142b] border border-sky-400/50 shadow-[0_24px_60px_-12px_rgba(0,140,212,0.35)] overflow-hidden transition-transform duration-300 ease-out hover:-translate-y-1 motion-reduce:transition-none motion-reduce:hover:translate-y-0">
      <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-[#040d1e]/90 border-b border-sky-400/25">
        <div className="flex items-center gap-1.5" aria-hidden="true">
          <span className="h-2.5 w-2.5 rounded-full bg-sky-400/80" />
          <span className="h-2.5 w-2.5 rounded-full bg-sky-200/35" />
          <span className="h-2.5 w-2.5 rounded-full bg-sky-200/20" />
        </div>
        <span className="text-[11px] font-bold tracking-[0.14em] text-sky-300 uppercase truncate">
          {section.windowLabel}
        </span>
        <span className="h-2 w-2 rounded-full bg-[#00aeef] shrink-0" aria-hidden="true" />
      </div>

      <div className="relative bg-[#06142b] aspect-[16/10] w-full overflow-hidden">
        {failed ? (
          <div
            data-testid={`screenshot-fallback-${section.id}`}
            className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-[radial-gradient(ellipse_at_center,_rgba(0,174,239,0.18)_0%,_rgba(6,20,43,0.98)_72%)]"
          >
            <div className="mb-4 rounded-xl border border-sky-400/40 bg-sky-950/60 px-4 py-2">
              <Cloud9Logo size={38} glow={false} showWatermark={false} />
            </div>
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-sky-300">
              Screenshot Slot Ready
            </p>
            <p className="mt-2 max-w-sm text-sm text-slate-300">
              {section.caption}
            </p>
            <code className="mt-3 rounded-md border border-sky-400/30 bg-slate-950/70 px-2.5 py-1 text-xs font-mono text-sky-200">
              {section.screenshotSrc}
            </code>
          </div>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            ref={imgRef}
            src={section.screenshotSrc}
            alt={section.screenshotAlt}
            onError={handleError}
            className="block h-full w-full object-cover object-top"
          />
        )}
      </div>

      <div className="flex items-center justify-between gap-2 px-4 py-2 bg-[#040d1e]/80 border-t border-sky-400/20">
        <p className="text-xs text-slate-300 truncate">{section.caption}</p>
        <span className="text-[10px] font-semibold uppercase tracking-widest text-sky-400/90 shrink-0">
          VCT Telemetry
        </span>
      </div>
    </div>
  );
}

function LandingPageInner() {
  const { openPicker } = useMatchCatalog();
  const containerRef = useRef<HTMLDivElement | null>(null);

  const handleBackToTop = useCallback((e: React.MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion || !containerRef.current) {
      return;
    }

    gsap.registerPlugin(ScrollTrigger);
    const ctx = gsap.context(() => {
      gsap.from("[data-hero]", {
        y: 24,
        opacity: 0,
        duration: 0.6,
        ease: "power3.out",
        clearProps: "transform,opacity",
      });

      const cards = gsap.utils.toArray<HTMLElement>("[data-showcase-card]");
      cards.forEach((card) => {
        gsap.from(card, {
          y: 24,
          opacity: 0,
          duration: 0.6,
          ease: "power3.out",
          clearProps: "transform,opacity",
          scrollTrigger: {
            trigger: card,
            start: "top 85%",
            once: true,
          },
        });
      });
    }, containerRef);

    return () => ctx.revert();
  }, []);

  return (
    <div
      id="top"
      ref={containerRef}
      className="min-h-screen flex flex-col c9-bg-ethereal text-slate-900"
    >
      <SiteHeader />

      <main className="flex-1">
        {/* Hero Band */}
        <section className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pt-10 pb-14 sm:pt-14 sm:pb-16">
          <div
            data-hero=""
            className="glass-panel-accent rounded-3xl p-8 sm:p-12 text-center relative overflow-hidden"
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-transparent via-[#00aeef] to-transparent"
            />

            <div className="flex justify-center mb-5">
              <Cloud9Logo size={54} />
            </div>

            <p className="inline-flex items-center rounded-full border border-sky-300/80 bg-sky-100/80 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.16em] text-[#006296]">
              Cloud9 Oracle // VCT Tactical Coaching
            </p>

            <h1 className="mt-4 text-3xl sm:text-5xl font-black tracking-tight text-slate-900 max-w-3xl mx-auto leading-[1.1]">
              Turn Every VCT Round Into{" "}
              <span className="text-[#008cd4]">Coaching Clarity</span>
            </h1>

            <p className="mt-4 text-base sm:text-lg text-slate-600 max-w-2xl mx-auto leading-relaxed">
              Interactive 2D replays, synchronized broadcast VOD review, and Wingman AI tactical insights built on real VCT match telemetry.
            </p>

            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <GlassButton
                material="tinted"
                className="bg-[#008cd4] hover:bg-[#0077b6] text-white shadow-sm shadow-sky-500/30"
                onClick={openPicker}
              >
                Browse Matches
              </GlassButton>
              <GlassButton
                asChild
                className="[&&]:bg-white/80 [&&]:border-sky-300/90 [&&]:text-[#006296] data-[glass-tone=light]:text-[#006296] [&&]:hover:bg-sky-50 [&&]:hover:border-[#008cd4] dark:[&&]:bg-white/80 dark:[&&]:border-sky-300/90 dark:[&&]:text-[#006296] dark:[&&]:hover:bg-sky-50 dark:[&&]:hover:border-[#008cd4]"
              >
                <Link href="/events">Explore Events</Link>
              </GlassButton>
              <GlassButton
                asChild
                className="[&&]:bg-white/80 [&&]:border-sky-300/90 [&&]:text-[#006296] data-[glass-tone=light]:text-[#006296] [&&]:hover:bg-sky-50 [&&]:hover:border-[#008cd4] dark:[&&]:bg-white/80 dark:[&&]:border-sky-300/90 dark:[&&]:text-[#006296] dark:[&&]:hover:bg-sky-50 dark:[&&]:hover:border-[#008cd4]"
              >
                <Link href="/coach">Open Workspace</Link>
              </GlassButton>
            </div>
          </div>
        </section>

        {/* 3 Alternating Side-by-Side Showcase Sections */}
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 space-y-16 pb-20">
          {SHOWCASE_SECTIONS.map((section) => {
            const isMediaLeft = section.layout === "media-left";
            return (
              <section
                key={section.id}
                data-testid={section.testId}
                data-layout={section.layout}
                data-showcase-card=""
                className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center"
              >
                <div
                  className={`lg:col-span-5 ${isMediaLeft ? "lg:order-2" : "lg:order-1"}`}
                >
                  <div className="glass-panel rounded-2xl p-7 sm:p-8">
                    <span className="inline-flex items-center rounded-full border border-sky-300/80 bg-sky-100/80 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-[0.14em] text-[#006296]">
                      {section.eyebrow}
                    </span>

                    <h2 className="mt-3 text-2xl sm:text-3xl font-black tracking-tight text-slate-900">
                      {section.title}
                    </h2>

                    <p className="mt-3 text-sm sm:text-base text-slate-600 leading-relaxed">
                      {section.summary}
                    </p>

                    <ul className="mt-5 space-y-2.5">
                      {section.bullets.map((bullet) => (
                        <li
                          key={bullet}
                          className="flex items-start gap-2.5 text-sm text-slate-700"
                        >
                          <span
                            aria-hidden="true"
                            className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#00aeef] shadow-[0_0_8px_rgba(0,174,239,0.7)]"
                          />
                          <span>{bullet}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>

                <div
                  className={`lg:col-span-7 ${isMediaLeft ? "lg:order-1" : "lg:order-2"}`}
                >
                  <ScreenshotFrame section={section} />
                </div>
              </section>
            );
          })}
        </div>
      </main>

      <footer className="border-t border-sky-200/80 bg-white/60 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-5 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
          <span className="font-semibold text-slate-700">
            CLOUD9 <span className="text-[#008cd4]">ORACLE</span>
          </span>
          <div className="flex items-center gap-4">
            <Link href="/events" className="hover:text-[#006296] transition-colors">
              Events
            </Link>
            <Link href="/stats" className="hover:text-[#006296] transition-colors">
              Stats
            </Link>
            <Link href="/coach" className="hover:text-[#006296] transition-colors">
              Workspace
            </Link>
            <a
              href="#top"
              onClick={handleBackToTop}
              className="hover:text-[#006296] transition-colors"
            >
              Back to top
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}

export function LandingPage() {
  return (
    <EnsureMatchCatalog>
      <LandingPageInner />
    </EnsureMatchCatalog>
  );
}
