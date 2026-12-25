import React from "react";
import { render, screen, fireEvent, within } from "@testing-library/react";
import gsap from "gsap";
import { LandingPage } from "./LandingPage";
import { MatchCatalogProvider } from "./MatchCatalogProvider";

const pushMock = jest.fn();
jest.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push: pushMock }),
}));

describe("LandingPage", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
    ) as jest.Mock;
  });

  it("renders the persistent header and 3 alternating showcase sections with 4 ability bullets each", () => {
    render(
      <MatchCatalogProvider>
        <LandingPage />
      </MatchCatalogProvider>
    );

    expect(screen.getByRole("banner")).toBeInTheDocument();

    const s1 = screen.getByTestId("section-what-it-is");
    const s2 = screen.getByTestId("section-ai-helper");
    const s3 = screen.getByTestId("section-replay-vod");

    expect(s1.dataset.layout).toBe("text-left");
    expect(s2.dataset.layout).toBe("media-left");
    expect(s3.dataset.layout).toBe("text-left");

    for (const section of [s1, s2, s3]) {
      expect(within(section).getAllByRole("listitem")).toHaveLength(4);
      expect(within(section).getAllByTestId("ability-bullet-icon")).toHaveLength(4);
    }

    expect(screen.getByAltText(/cloud9 oracle tactical workspace/i)).toHaveAttribute(
      "src",
      "/screenshots/app-overview.png"
    );
    expect(screen.getByAltText(/wingman ai coach assistant/i)).toHaveAttribute(
      "src",
      "/screenshots/ai-helper.png"
    );
    expect(screen.getByAltText(/2d replay and vod review/i)).toHaveAttribute(
      "src",
      "/screenshots/replay-vod.png"
    );
  });

  it("omits eyebrow badges, hero subtext, and coach buttons from the home page", () => {
    render(
      <MatchCatalogProvider>
        <LandingPage />
      </MatchCatalogProvider>
    );

    expect(screen.queryByText(/cloud9 oracle \/\/ vct tactical coaching/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/interactive 2d replays, synchronized broadcast vod review/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /open workspace/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /open coach/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^workspace$/i })).not.toBeInTheDocument();

    const matchesLink = screen.getByRole("link", { name: /browse matches/i });
    const eventsLink = screen.getByRole("link", { name: /explore events/i });
    expect(matchesLink).toHaveAttribute("href", "/matches");
    expect(eventsLink).toHaveAttribute("href", "/events");
    expect(eventsLink).toHaveClass(
      "[&&]:hover:bg-sky-50",
      "[&&]:hover:border-[#008cd4]",
      "dark:[&&]:hover:bg-sky-50",
      "dark:[&&]:hover:border-[#008cd4]"
    );
  });

  it("renders a clean dark HUD fallback frame if a screenshot fails to load", () => {
    render(
      <MatchCatalogProvider>
        <LandingPage />
      </MatchCatalogProvider>
    );

    const overviewImg = screen.getByAltText(/cloud9 oracle tactical workspace/i);
    fireEvent.error(overviewImg);

    expect(screen.queryByAltText(/cloud9 oracle tactical workspace/i)).not.toBeInTheDocument();
    expect(screen.getByTestId("screenshot-fallback-what-it-is")).toBeInTheDocument();
    expect(screen.getByText(/\/screenshots\/app-overview\.png/i)).toBeInTheDocument();
  });

  it("switches to dark HUD fallback if an image already failed before hydration", () => {
    const completeDescriptor = Object.getOwnPropertyDescriptor(
      HTMLImageElement.prototype,
      "complete"
    );
    const naturalWidthDescriptor = Object.getOwnPropertyDescriptor(
      HTMLImageElement.prototype,
      "naturalWidth"
    );

    Object.defineProperty(HTMLImageElement.prototype, "complete", {
      configurable: true,
      get() {
        return (this as HTMLImageElement).getAttribute("src") === "/screenshots/ai-helper.png";
      },
    });
    Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", {
      configurable: true,
      get() {
        return 0;
      },
    });

    try {
      render(
        <MatchCatalogProvider>
          <LandingPage />
        </MatchCatalogProvider>
      );

      expect(screen.queryByAltText(/wingman ai coach assistant/i)).not.toBeInTheDocument();
      expect(screen.getByTestId("screenshot-fallback-ai-helper")).toBeInTheDocument();
      expect(screen.getByText(/\/screenshots\/ai-helper\.png/i)).toBeInTheDocument();
      expect(screen.getByAltText(/cloud9 oracle tactical workspace/i)).toBeInTheDocument();
    } finally {
      if (completeDescriptor) {
        Object.defineProperty(HTMLImageElement.prototype, "complete", completeDescriptor);
      } else {
        delete (HTMLImageElement.prototype as { complete?: boolean }).complete;
      }
      if (naturalWidthDescriptor) {
        Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", naturalWidthDescriptor);
      } else {
        delete (HTMLImageElement.prototype as { naturalWidth?: number }).naturalWidth;
      }
    }
  });

  it("skips GSAP animations and uses auto scroll on Back to top when prefers-reduced-motion is enabled", () => {
    const originalMatchMedia = window.matchMedia;
    const originalScrollTo = window.scrollTo;
    window.scrollTo = jest.fn();
    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
    const fromSpy = jest.spyOn(gsap, "from");
    const contextSpy = jest.spyOn(gsap, "context");

    try {
      render(
        <MatchCatalogProvider>
          <LandingPage />
        </MatchCatalogProvider>
      );

      expect(contextSpy).not.toHaveBeenCalled();
      expect(fromSpy).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("link", { name: /back to top/i }));
      expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "auto" });
    } finally {
      fromSpy.mockRestore();
      contextSpy.mockRestore();
      window.matchMedia = originalMatchMedia;
      window.scrollTo = originalScrollTo;
    }
  });
});
