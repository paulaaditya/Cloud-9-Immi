import React from "react";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MatchesExplorer } from "./MatchesExplorer";
import { MatchCatalogProvider } from "./MatchCatalogProvider";
import { useCoachStore } from "../store/coachStore";
import { FeaturedSeries } from "../types/api";

const pushMock = jest.fn();
jest.mock("next/navigation", () => ({
  usePathname: () => "/matches",
  useRouter: () => ({ push: pushMock }),
}));

const MATCHES: FeaturedSeries[] = [
  {
    series_id: "754737",
    teams: "LOUD vs Team Vitality",
    team1_name: "LOUD",
    team2_name: "Team Vitality",
    team1_score: 3,
    team2_score: 1,
    score: "3 - 1",
    winner: "LOUD",
    event: "Valorant Champions 2026",
    event_name: "Valorant Champions 2026",
    event_id: "2766",
    year: 2026,
    region: "International",
    stage: "Champions",
    round: "Playoffs - Grand Final",
    date: "2026-10-18",
    is_cloud9: false,
  },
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
    event_name: "VCT 2025: Americas Stage 2",
    event_id: "2501",
    year: 2025,
    region: "Americas",
    stage: "Stage 2",
    round: "Playoffs - Lower Round 3",
    date: "2025-08-30",
    is_cloud9: true,
  },
  {
    series_id: "475898",
    teams: "Sentinels vs Cloud9",
    team1_name: "Sentinels",
    team2_name: "Cloud9",
    team1_score: 2,
    team2_score: 0,
    score: "2 - 0",
    winner: "Sentinels",
    event: "VCT 2025: Americas Stage 1",
    event_name: "VCT 2025: Americas Stage 1",
    event_id: "2347",
    year: 2025,
    region: "Americas",
    stage: "Stage 1",
    round: "Playoffs - Upper Round 1",
    date: "2025-04-24",
    is_cloud9: true,
  },
  {
    series_id: "167348",
    teams: "KOI vs NRG",
    team1_name: "KOI",
    team2_name: "NRG",
    team1_score: 0,
    team2_score: 2,
    score: "0 - 2",
    winner: "NRG",
    event: "Champions Tour 2023: LOCK//IN São Paulo",
    event_name: "Champions Tour 2023: LOCK//IN São Paulo",
    event_id: "1188",
    year: 2023,
    region: "International",
    stage: "LOCK//IN",
    round: "Bracket Stage - Alpha - Round of 16",
    date: "2023-02-13",
    is_cloud9: false,
  },
];

describe("MatchesExplorer", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useCoachStore.setState({ selectedSeriesId: "475898", currentGameIndex: 0 });
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve(MATCHES) } as Response)
    ) as jest.Mock;
  });

  it("lists every match with score, event and round, marking the selected one", async () => {
    render(
      <MatchCatalogProvider>
        <MatchesExplorer />
      </MatchCatalogProvider>
    );

    const list = await screen.findByRole("list");
    expect(within(list).getAllByRole("listitem")).toHaveLength(4);
    expect(screen.getByTestId("match-count")).toHaveTextContent("4");
    expect(screen.getByTestId("match-count")).toHaveTextContent("of 4");

    const sel = screen.getByRole("button", { current: true });
    expect(sel).toHaveTextContent("Sentinels");
    expect(sel).toHaveTextContent("2 : 0");
    expect(sel).toHaveTextContent("VCT 2025: Americas Stage 1");
  });

  it("builds season, region, event and team filters from the data", async () => {
    render(
      <MatchCatalogProvider>
        <MatchesExplorer />
      </MatchCatalogProvider>
    );

    await screen.findByRole("list");
    const season = screen.getByRole("combobox", { name: "Season" });
    expect(within(season).getAllByRole("option").map((o) => o.textContent)).toEqual([
      "All seasons",
      "2026",
      "2025",
      "2023",
    ]);

    fireEvent.change(season, { target: { value: "2025" } });
    expect(within(screen.getByRole("list")).getAllByRole("listitem")).toHaveLength(2);
    const events = within(screen.getByRole("combobox", { name: "Event" }))
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(events).toEqual(["All events", "VCT 2025: Americas Stage 2", "VCT 2025: Americas Stage 1"]);

    fireEvent.change(season, { target: { value: "all" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Region" }), {
      target: { value: "International" },
    });
    expect(within(screen.getByRole("list")).getAllByRole("listitem")).toHaveLength(2);

    fireEvent.change(screen.getByRole("combobox", { name: "Region" }), { target: { value: "all" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Team" }), { target: { value: "NRG" } });
    expect(within(screen.getByRole("list")).getAllByRole("listitem")).toHaveLength(2);
  });

  it("filters to Cloud9 and by free-text search, and selects a match to navigate to /coach", async () => {
    render(
      <MatchCatalogProvider>
        <MatchesExplorer />
      </MatchCatalogProvider>
    );

    await screen.findByRole("list");
    fireEvent.click(screen.getByRole("button", { name: "Cloud9 only" }));
    expect(within(screen.getByRole("list")).getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Cloud9 only" }));

    fireEvent.change(screen.getByRole("searchbox", { name: "Search matches" }), {
      target: { value: "lock//in koi" },
    });
    const rows = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    fireEvent.click(within(rows[0]).getByText("KOI"));
    expect(useCoachStore.getState().selectedSeriesId).toBe("167348");
    expect(pushMock).toHaveBeenCalledWith("/coach");
  });

  it("shows error state when fetching matches fails", async () => {
    global.fetch = jest.fn(() => Promise.reject(new Error("vlr.gg unavailable"))) as jest.Mock;
    render(
      <MatchCatalogProvider>
        <MatchesExplorer />
      </MatchCatalogProvider>
    );

    await waitFor(() => expect(screen.getByText("vlr.gg unavailable")).toBeInTheDocument());
  });
});
