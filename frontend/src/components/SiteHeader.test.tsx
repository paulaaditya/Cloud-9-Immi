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
  beforeEach(() => {
    jest.clearAllMocks();
    pathnameMock = "/";
    useCoachStore.setState({ selectedSeriesId: "530911", currentGameIndex: 0 });
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
    ) as jest.Mock;
  });

  it("renders frosted header with Home, Matches, Events, and Stats navigation tabs", () => {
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
  });

  it("scrolls to top when Home is clicked on the landing page and routes home from subpages", () => {
    window.scrollTo = jest.fn();
    const { rerender } = render(
      <MatchCatalogProvider>
        <SiteHeader />
      </MatchCatalogProvider>
    );
    fireEvent.click(screen.getByRole("radio", { name: "Home" }));
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });

    pathnameMock = "/stats";
    rerender(
      <MatchCatalogProvider>
        <SiteHeader />
      </MatchCatalogProvider>
    );
    fireEvent.click(screen.getByRole("radio", { name: "Home" }));
    expect(pushMock).toHaveBeenCalledWith("/");
  });

  it("uses auto scroll behavior when Home is clicked with prefers-reduced-motion enabled", () => {
    window.scrollTo = jest.fn();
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
      expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "auto" });
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("opens GameSelectionTool when Matches is clicked and routes to /events and /stats", () => {
    render(
      <MatchCatalogProvider>
        <SiteHeader />
      </MatchCatalogProvider>
    );
    fireEvent.click(screen.getByRole("radio", { name: "Matches" }));
    expect(screen.getByRole("dialog", { name: /vct matches/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "Events" }));
    expect(pushMock).toHaveBeenCalledWith("/events");

    fireEvent.click(screen.getByRole("radio", { name: "Stats" }));
    expect(pushMock).toHaveBeenCalledWith("/stats");
  });

  it("re-opens GameSelectionTool when Matches tab is clicked while already on /coach", () => {
    pathnameMock = "/coach";
    render(
      <MatchCatalogProvider>
        <SiteHeader showMatchControls />
      </MatchCatalogProvider>
    );
    expect(screen.getByRole("radio", { name: "Matches" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: "Matches" }));
    expect(screen.getByRole("dialog", { name: /vct matches/i })).toBeInTheDocument();
  });

  it("renders optional match selector and series score badge when showMatchControls is true", async () => {
    pathnameMock = "/coach";
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve(MOCK_SERIES) } as Response)
    ) as jest.Mock;

    render(
      <SiteHeader
        showMatchControls
        seriesScore={{ team1: "NRG", team2: "Cloud9", team1Maps: 2, team2Maps: 1 }}
      />
    );

    expect(screen.getByRole("button", { name: "Change Match" })).toBeInTheDocument();
    expect(screen.getByTestId("series-score")).toHaveTextContent(/NRG\s*2\s*[–-]\s*1\s*Cloud9/);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Change Match" })).toHaveTextContent("NRG vs Cloud9");
    });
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
