"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useAgentAbilityIcons } from "../lib/agentIcons";
import { Cloud9Logo } from "./Cloud9Logo";
import { EnsureMatchCatalog } from "./MatchCatalogProvider";
import { SiteHeader } from "./SiteHeader";
import { GlassButton } from "./liquid-glass";

interface AbilityBullet {
  text: string;
  agent: string;
  slot: "Ability1" | "Ability2" | "Grenade" | "Ultimate";
  abilityName: string;
}

interface ShowcaseSection {
  id: string;
  testId: string;
  layout: "text-left" | "media-left";
  mediaKind: "overview" | "sidebar" | "replay";
  title: string;
  bullets: readonly [AbilityBullet, AbilityBullet, AbilityBullet, AbilityBullet];
  screenshotSrc: string;
  screenshotAlt: string;
}

const SHOWCASE_SECTIONS: readonly ShowcaseSection[] = [
  {
    id: "what-it-is",
    testId: "section-what-it-is",
    layout: "text-left",
    mediaKind: "overview",
    title: "What C9 Oracle Is",
    bullets: [
      {
        text: "Curated VCT match catalog with Cloud9 series front and center",
        agent: "sova",
        slot: "Ability2",
        abilityName: "Recon Bolt",
      },
      {
        text: "Real-time scoreboards, map pools, and tournament event hubs",
        agent: "cypher",
        slot: "Ability2",
        abilityName: "Spycam",
      },
      {
        text: "Built for fast pre-match scouting and post-match debriefs",
        agent: "viper",
        slot: "Ability2",
        abilityName: "Toxic Screen",
      },
      {
        text: "Unified workspace linking schedules, stats, and round replays",
        agent: "omen",
        slot: "Ability2",
        abilityName: "Dark Cover",
      },
    ],
    screenshotSrc: "/screenshots/app-overview.png",
    screenshotAlt: "Cloud9 Oracle tactical workspace showing a Cloud9 winning match",
  },
  {
    id: "ai-helper",
    testId: "section-ai-helper",
    layout: "media-left",
    mediaKind: "sidebar",
    title: "The AI Helper (Wingman)",
    bullets: [
      {
        text: "Context-aware answers tied directly to the selected round and callouts",
        agent: "gekko",
        slot: "Ability1",
        abilityName: "Wingman",
      },
      {
        text: "Highlights key momentum swings, first deaths, and utility trades",
        agent: "gekko",
        slot: "Ability2",
        abilityName: "Dizzy",
      },
      {
        text: "Multi-turn coaching chat with saved conversation history",
        agent: "gekko",
        slot: "Grenade",
        abilityName: "Mosh Pit",
      },
      {
        text: "Collapsible sidebar built to stay out of the way until you ask",
        agent: "gekko",
        slot: "Ultimate",
        abilityName: "Thrash",
      },
    ],
    screenshotSrc: "/screenshots/ai-helper.png",
    screenshotAlt: "Wingman AI Coach assistant analyzing a Cloud9 victory",
  },
  {
    id: "replay-vod",
    testId: "section-replay-vod",
    layout: "text-left",
    mediaKind: "replay",
    title: "2D Replay with VOD Review",
    bullets: [
      {
        text: "Synchronized round scrubbing between the 2D minimap and broadcast video",
        agent: "jett",
        slot: "Ability2",
        abilityName: "Tailwind",
      },
      {
        text: "Live kill feed, spike state, and callout overlays on every tick",
        agent: "raze",
        slot: "Ability1",
        abilityName: "Blast Pack",
      },
      {
        text: "Built-in telestration tools for sketching setups and mid-round reads",
        agent: "killjoy",
        slot: "Grenade",
        abilityName: "Nanoswarm",
      },
      {
        text: "Ability cast tracking with instant jump-to-timestamp scrubbing",
        agent: "breach",
        slot: "Ultimate",
        abilityName: "Rolling Thunder",
      },
    ],
    screenshotSrc: "/screenshots/replay-vod.png",
    screenshotAlt: "2D Replay and VOD Review synchronized on a Cloud9 win",
  },
];

function AbilityBulletIcon({
  iconUrl,
  abilityName,
}: {
  iconUrl?: string;
  abilityName: string;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [iconUrl]);

  return (
    <span
      data-testid="ability-bullet-icon"
      title={abilityName}
      className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-sky-400/50 bg-[#0b1426] p-1 shadow-sm"
    >
      {iconUrl && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={iconUrl}
          alt={abilityName}
          onError={() => setFailed(true)}
          className="h-full w-full object-contain"
        />
      ) : (
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          className="h-3.5 w-3.5 text-[#38bdf8]"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
        >
          <polygon points="12 2 21 12 12 22 3 12 12 2" />
        </svg>
      )}
    </span>
  );
}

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

  const isSidebar = section.mediaKind === "sidebar";
  const isReplay = section.mediaKind === "replay";

  return (
    <div
      className={`rounded-2xl border overflow-hidden transition-transform duration-300 ease-out hover:-translate-y-1 motion-reduce:transition-none motion-reduce:hover:translate-y-0 ${
        isSidebar
          ? "mx-auto max-w-[330px] border-sky-300/80 bg-[#cdebf9] shadow-[0_24px_55px_-14px_rgba(0,140,212,0.32)]"
          : isReplay
            ? "border-slate-800 bg-[#0b1426] shadow-[0_24px_55px_-14px_rgba(2,6,23,0.65)]"
            : "border-sky-400/50 bg-[#0b1426] shadow-[0_24px_60px_-12px_rgba(0,140,212,0.32)]"
      }`}
    >
      <div
        className={`relative w-full overflow-hidden ${
          isSidebar
            ? "aspect-[287/542] bg-[#cdebf9]"
            : isReplay
              ? "aspect-[958/490] bg-[#0b1426]"
              : "aspect-[16/10] bg-[#0b1426]"
        }`}
      >
        {failed ? (
          <div
            data-testid={`screenshot-fallback-${section.id}`}
            className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-[radial-gradient(ellipse_at_center,_rgba(0,174,239,0.16)_0%,_rgba(11,20,38,0.98)_72%)]"
          >
            <div className="mb-4 rounded-xl border border-sky-400/40 bg-sky-950/60 px-4 py-2">
              <Cloud9Logo size={38} glow={false} showWatermark={false} />
            </div>
            <code className="rounded-md border border-sky-400/30 bg-slate-950/70 px-2.5 py-1 text-xs font-mono text-sky-200">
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
            className="block h-full w-full object-contain"
          />
        )}
      </div>
    </div>
  );
}

function LandingPageInner() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const abilityIcons = useAgentAbilityIcons();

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

      <main className="page-enter flex-1">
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

            <h1 className="text-3xl sm:text-5xl font-black tracking-tight text-slate-900 max-w-3xl mx-auto leading-[1.1]">
              Turn Every VCT Round Into{" "}
              <span className="text-[#008cd4]">Coaching Clarity</span>
            </h1>

            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <GlassButton
                asChild
                material="tinted"
                className="bg-[#008cd4] hover:bg-[#0077b6] text-white shadow-sm shadow-sky-500/30"
              >
                <Link href="/matches">Browse Matches</Link>
              </GlassButton>
              <GlassButton
                asChild
                className="[&&]:bg-white/80 [&&]:border-sky-300/90 [&&]:text-[#006296] data-[glass-tone=light]:text-[#006296] [&&]:hover:bg-sky-50 [&&]:hover:border-[#008cd4] dark:[&&]:bg-white/80 dark:[&&]:border-sky-300/90 dark:[&&]:text-[#006296] dark:[&&]:hover:bg-sky-50 dark:[&&]:hover:border-[#008cd4]"
              >
                <Link href="/events">Explore Events</Link>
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
                    <h2 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900">
                      {section.title}
                    </h2>

                    <ul className="mt-5 space-y-3">
                      {section.bullets.map((bullet) => (
                        <li
                          key={bullet.text}
                          className="flex items-start gap-3 text-sm text-slate-700"
                        >
                          <AbilityBulletIcon
                            iconUrl={abilityIcons[`${bullet.agent}:${bullet.slot}`]}
                            abilityName={bullet.abilityName}
                          />
                          <span className="leading-snug">{bullet.text}</span>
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
            <Link href="/matches" className="hover:text-[#006296] transition-colors">
              Matches
            </Link>
            <Link href="/events" className="hover:text-[#006296] transition-colors">
              Events
            </Link>
            <Link href="/stats" className="hover:text-[#006296] transition-colors">
              Stats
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
