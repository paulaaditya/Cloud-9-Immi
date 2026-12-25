import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { SiteHeader } from "./SiteHeader";
import { MatchCatalogProvider } from "./MatchCatalogProvider";
import { useCoachStore } from "../store/coachStore";
import { FeaturedSeries } from "../types/api";

const pushMock = jest.fn();
let pathnameMock = "/";

jest.mock("next/navigation", () => ({
  usePathname: () => pathnameMock,
  useRouter: () => ({ push: pushMock }),
}));

const MOCK_SERIES: FeaturedSeries[] = [
  {
    series_id: "530911",
    teams: "NRG vs Cloud9",
    team1_name: "NRG",
    team2_name: "Cloud9",
    team1_score: 2,
    team2_score: 1,
    score: "2 - 1",
    winner: "NRG",
    event: "VCT 2025: Americas Stage 2",
    year: 2025,
    region: "Americas",
    stage: "Stage 2",
    date: "2025-08-30",
    is_cloud9: true,
  },
];

describe("SiteHeader", () => {
  let originalScrollTo: typeof window.scrollTo;
  let originalDocScrollTo: typeof Element.prototype.scrollTo | undefined;
  let originalBodyScrollTo: typeof Element.prototype.scrollTo | undefined;

  beforeEach(() => {
    jest.clearAllMocks();
    pathnameMock = "/";
    originalScrollTo = window.scrollTo;
    originalDocScrollTo = Object.getOwnPropertyDescriptor(document.documentElement, "scrollTo")
      ?.value as typeof Element.prototype.scrollTo | undefined;
    originalBodyScrollTo = Object.getOwnPropertyDescriptor(document.body, "scrollTo")?.value as
      | typeof Element.prototype.scrollTo
      | undefined;
    useCoachStore.setState({ selectedSeriesId: "530911", currentGameIndex: 0 });
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
    ) as jest.Mock;
  });

  afterEach(() => {
    window.scrollTo = originalScrollTo;
    if (originalDocScrollTo !== undefined) {
      document.documentElement.scrollTo = originalDocScrollTo;
    } else {
      delete (document.documentElement as { scrollTo?: unknown }).scrollTo;
    }
    if (originalBodyScrollTo !== undefined) {
      document.body.scrollTo = originalBodyScrollTo;
    } else {
      delete (document.body as { scrollTo?: unknown }).scrollTo;
    }
  });

  it("renders frosted header with Home, Matches, Events, and Stats navigation tabs and no Open Coach button", () => {
    render(
      <MatchCatalogProvider>
        <SiteHeader />
      </MatchCatalogProvider>
    );
    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Home" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Matches" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Events" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Stats" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /open coach/i })).not.toBeInTheDocument();
  });

  it("scrolls to top when Home is clicked on the landing page and routes home from subpages", () => {
    const windowScrollTo = jest.fn();
    const docScrollTo = jest.fn();
    const bodyScrollTo = jest.fn();
    window.scrollTo = windowScrollTo;
    document.documentElement.scrollTo = docScrollTo;
    document.body.scrollTo = bodyScrollTo;

    const { rerender } = render(
      <MatchCatalogProvider>
        <SiteHeader />
      </MatchCatalogProvider>
    );
    fireEvent.click(screen.getByRole("radio", { name: "Home" }));
    expect(windowScrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
    expect(docScrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
    expect(bodyScrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });

    pathnameMock = "/stats";
    rerender(
      <MatchCatalogProvider>
        <SiteHeader />
      </MatchCatalogProvider>
    );
    fireEvent.click(screen.getByRole("radio", { name: "Home" }));
    expect(pushMock).toHaveBeenCalledWith("/");
  });

  it("scrolls to top via capture listener even if an inner click handler stops propagation", () => {
    const windowScrollTo = jest.fn();
    const docScrollTo = jest.fn();
    const bodyScrollTo = jest.fn();
    window.scrollTo = windowScrollTo;
    document.documentElement.scrollTo = docScrollTo;
    document.body.scrollTo = bodyScrollTo;

    render(
      <MatchCatalogProvider>
        <SiteHeader />
      </MatchCatalogProvider>
    );

    const homeRadio = screen.getByRole("radio", { name: "Home" });
    const innerLabel = homeRadio.querySelector("span:last-child") ?? homeRadio;
    innerLabel.addEventListener("click", (e) => e.stopPropagation());

    fireEvent.click(innerLabel);
    expect(windowScrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
    expect(docScrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
    expect(bodyScrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
  });

  it("uses auto scroll behavior when Home is clicked with prefers-reduced-motion enabled", () => {
    const windowScrollTo = jest.fn();
    const docScrollTo = jest.fn();
    const bodyScrollTo = jest.fn();
    window.scrollTo = windowScrollTo;
    document.documentElement.scrollTo = docScrollTo;
    document.body.scrollTo = bodyScrollTo;
    const originalMatchMedia = window.matchMedia;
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
    try {
      render(
        <MatchCatalogProvider>
          <SiteHeader />
        </MatchCatalogProvider>
      );
      fireEvent.click(screen.getByRole("radio", { name: "Home" }));
      expect(windowScrollTo).toHaveBeenCalledWith({ top: 0, behavior: "auto" });
      expect(docScrollTo).toHaveBeenCalledWith({ top: 0, behavior: "auto" });
      expect(bodyScrollTo).toHaveBeenCalledWith({ top: 0, behavior: "auto" });
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("routes to /matches, /events, and /stats when tabs are clicked", () => {
    render(
      <MatchCatalogProvider>
        <SiteHeader />
      </MatchCatalogProvider>
    );
    fireEvent.click(screen.getByRole("radio", { name: "Matches" }));
    expect(pushMock).toHaveBeenCalledWith("/matches");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "Events" }));
    expect(pushMock).toHaveBeenCalledWith("/events");

    fireEvent.click(screen.getByRole("radio", { name: "Stats" }));
    expect(pushMock).toHaveBeenCalledWith("/stats");
  });

  it("routes to /matches when Matches tab is clicked while already on /coach", () => {
    pathnameMock = "/coach";
    render(
      <MatchCatalogProvider>
        <SiteHeader showMatchControls />
      </MatchCatalogProvider>
    );
    expect(screen.getByRole("radio", { name: "Matches" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: "Matches" }));
    expect(pushMock).toHaveBeenCalledWith("/matches");
    expect(screen.queryByRole("button", { name: "Change Match" })).not.toBeInTheDocument();
  });

  it("renders series score badge without match swap dropdown when showMatchControls is true", () => {
    pathnameMock = "/coach";
    render(
      <SiteHeader
        showMatchControls
        seriesScore={{ team1: "NRG", team2: "Cloud9", team1Maps: 2, team2Maps: 1 }}
      />
    );

    expect(screen.queryByRole("button", { name: "Change Match" })).not.toBeInTheDocument();
    expect(screen.getByTestId("series-score")).toHaveTextContent(/NRG\s*2\s*[–-]\s*1\s*Cloud9/);
  });

  it("renders only one header when a global header is mounted in MatchCatalogProvider", () => {
    render(
      <MatchCatalogProvider hasGlobalHeader>
        <SiteHeader isGlobal />
        <SiteHeader />
      </MatchCatalogProvider>
    );
    expect(screen.getAllByRole("banner")).toHaveLength(1);
  });

  it("selects the newest Cloud9 match automatically when selectedSeriesId is empty", async () => {
    useCoachStore.setState({ selectedSeriesId: "" });
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve(MOCK_SERIES) } as Response)
    ) as jest.Mock;

    render(
      <MatchCatalogProvider>
        <SiteHeader />
      </MatchCatalogProvider>
    );

    await waitFor(() => {
      expect(useCoachStore.getState().selectedSeriesId).toBe("530911");
    });
  });
});
