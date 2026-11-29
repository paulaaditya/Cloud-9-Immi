import React from "react";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { GameSelectionTool } from "./GameSelectionTool";
import { FeaturedSeries } from "../types/api";

// Real vlr.gg catalog rows (newest first), as returned by GET /api/v1/featured-series.
const MATCHES: FeaturedSeries[] = [
  {
    series_id: "754737", teams: "LOUD vs Team Vitality", team1_name: "LOUD", team2_name: "Team Vitality",
    team1_score: 3, team2_score: 1, score: "3 - 1", winner: "LOUD", event: "Valorant Champions 2026",
    event_name: "Valorant Champions 2026", event_id: "2766", year: 2026, region: "International",
    stage: "Champions", round: "Playoffs - Grand Final", date: "2026-10-18", is_cloud9: false,
  },
  {
    series_id: "530911", teams: "NRG vs Cloud9", team1_name: "NRG", team2_name: "Cloud9",
    team1_score: 2, team2_score: 1, score: "2 - 1", winner: "NRG", event: "VCT 2025: Americas Stage 2",
    event_name: "VCT 2025: Americas Stage 2", event_id: "2501", year: 2025, region: "Americas",
    stage: "Stage 2", round: "Playoffs - Lower Round 3", date: "2025-08-30", is_cloud9: true,
  },
  {
    series_id: "475898", teams: "Sentinels vs Cloud9", team1_name: "Sentinels", team2_name: "Cloud9",
    team1_score: 2, team2_score: 0, score: "2 - 0", winner: "Sentinels", event: "VCT 2025: Americas Stage 1",
    event_name: "VCT 2025: Americas Stage 1", event_id: "2347", year: 2025, region: "Americas",
    stage: "Stage 1", round: "Playoffs - Upper Round 1", date: "2025-04-24", is_cloud9: true,
  },
  {
    series_id: "167348", teams: "KOI vs NRG", team1_name: "KOI", team2_name: "NRG",
    team1_score: 0, team2_score: 2, score: "0 - 2", winner: "NRG", event: "Champions Tour 2023: LOCK//IN São Paulo",
    event_name: "Champions Tour 2023: LOCK//IN São Paulo", event_id: "1188", year: 2023, region: "International",
    stage: "LOCK//IN", round: "Bracket Stage - Alpha - Round of 16", date: "2023-02-13", is_cloud9: false,
  },
];

function setup(overrides: Partial<React.ComponentProps<typeof GameSelectionTool>> = {}) {
  const onSelectMatch = jest.fn();
  const onClose = jest.fn();
  render(
    <GameSelectionTool
      isOpen
      onClose={onClose}
      matches={MATCHES}
      selectedSeriesId="475898"
      onSelectMatch={onSelectMatch}
      {...overrides}
    />
  );
  const rows = () => within(screen.getByRole("dialog")).getAllByRole("listitem");
  return { onSelectMatch, onClose, rows };
}

describe("GameSelectionTool", () => {
  it("does not render when closed", () => {
    const { container } = render(
      <GameSelectionTool isOpen={false} onClose={jest.fn()} matches={MATCHES} selectedSeriesId="" onSelectMatch={jest.fn()} />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("lists every match with score, event and round, marking the selected one", () => {
    const { rows } = setup();
    expect(rows()).toHaveLength(4);
    expect(screen.getByTestId("match-count")).toHaveTextContent("4 of 4 matches");
    const sel = screen.getByRole("button", { current: true });
    expect(sel).toHaveTextContent("Sentinels");
    expect(sel).toHaveTextContent("2 : 0");
    expect(sel).toHaveTextContent("VCT 2025: Americas Stage 1 · Playoffs - Upper Round 1");
  });

  it("builds season, region, event and team filters from the data", () => {
    const { rows } = setup();
    const season = screen.getByRole("combobox", { name: "Season" });
    expect(within(season).getAllByRole("option").map((o) => o.textContent)).toEqual(["All seasons", "2026", "2025", "2023"]);
    fireEvent.change(season, { target: { value: "2025" } });
    expect(rows()).toHaveLength(2);
    const events = within(screen.getByRole("combobox", { name: "Event" })).getAllByRole("option").map((o) => o.textContent);
    expect(events).toEqual(["All events", "VCT 2025: Americas Stage 2", "VCT 2025: Americas Stage 1"]);

    fireEvent.change(season, { target: { value: "all" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Region" }), { target: { value: "International" } });
    expect(rows()).toHaveLength(2);
    fireEvent.change(screen.getByRole("combobox", { name: "Region" }), { target: { value: "all" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Team" }), { target: { value: "NRG" } });
    expect(rows()).toHaveLength(2);
  });

  it("filters to Cloud9 and by free-text search", () => {
    const { rows } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Cloud9 only" }));
    expect(rows()).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Cloud9 only" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search matches" }), { target: { value: "lock//in koi" } });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent("KOI");
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(rows()).toHaveLength(4);
  });

  it("selects a match", () => {
    const { onSelectMatch } = setup();
    fireEvent.click(within(screen.getByRole("list")).getByText("KOI"));
    expect(onSelectMatch).toHaveBeenCalledWith("167348");
  });

  it("shows loading and error states", () => {
    const { unmount } = render(
      <GameSelectionTool isOpen onClose={jest.fn()} matches={[]} selectedSeriesId="" onSelectMatch={jest.fn()} isLoading />
    );
    expect(screen.getByText(/loading matches from vlr\.gg/i)).toBeInTheDocument();
    unmount();
    render(
      <GameSelectionTool isOpen onClose={jest.fn()} matches={[]} selectedSeriesId="" onSelectMatch={jest.fn()} error="vlr.gg unavailable" />
    );
    expect(screen.getByText("vlr.gg unavailable")).toBeInTheDocument();
  });
});
