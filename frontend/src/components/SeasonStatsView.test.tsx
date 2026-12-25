import React from "react";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { SeasonStatsView } from "./SeasonStatsView";
import { SeasonStats } from "../types/api";

jest.mock("next/navigation", () => ({
  usePathname: () => "/stats/players",
  useRouter: () => ({ push: jest.fn() }),
}));

// Shape of GET /api/v1/stats/overview (values from vlr.gg's Valorant Champions 2025 pages).
const CHAMPIONS_2025 = { event_id: "2283", name: "Valorant Champions 2025", year: 2025, region: "International", stage: "Champions", status: "completed" };
const MASTERS_TORONTO = { event_id: "2282", name: "Valorant Masters Toronto 2025", year: 2025, region: "International", stage: "Masters Toronto", status: "completed" };

const STATS: SeasonStats = {
  event: CHAMPIONS_2025,
  events: [CHAMPIONS_2025, MASTERS_TORONTO],
  matches: 34,
  maps_played: 88,
  maps: [
    { map_name: "Lotus", played: 18, pick_rate: 20.5, atk_win: 51, def_win: 49 },
    { map_name: "Abyss", played: 14, pick_rate: 15.9, atk_win: 58, def_win: 42 },
  ],
  players: [
    { player: "aspas", team: "MIBR", agents: ["Neon", "Waylay"], maps: 15, rounds: 330, rating: 1.33, acs: 259, kd: 1.66, kast: 79, adr: 164.7, hs: 26, k: 319, d: 192, a: 44, fk: 67, fd: 23 },
    { player: "RieNs", team: "TH", agents: ["Fade", "Sova"], maps: 12, rounds: 256, rating: 1.17, acs: 226, kd: 1.14, kast: 73, adr: 148.9, hs: 34, k: 203, d: 178, a: 85, fk: 18, fd: 12 },
  ],
  agents: [
    { agent: "Omen", pick_rate: 80 },
    { agent: "Sova", pick_rate: 53 },
  ],
  source: "https://www.vlr.gg/event/stats/2283",
};

let calls: string[] = [];

beforeEach(() => {
  calls = [];
  global.fetch = jest.fn((url: string | URL | Request) => {
    calls.push(url.toString());
    const body = url.toString().includes("/stats/overview")
      ? url.toString().includes("event_id=2282")
        ? { ...STATS, event: MASTERS_TORONTO, matches: 25 }
        : STATS
      : [];
    return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
  }) as jest.Mock;
});

describe("SeasonStatsView", () => {
  it("renders the section nav with the active page marked", async () => {
    render(<SeasonStatsView kind="players" />);
    const nav = screen.getByRole("navigation", { name: "Stats sections" });
    expect(within(nav).getByRole("link", { name: "Players" })).toHaveAttribute("aria-current", "page");
    await waitFor(() => expect(screen.getByRole("table", { name: "Player stats" })).toBeInTheDocument());
  });

  it("sorts players by rating and toggles on header click", async () => {
    render(<SeasonStatsView kind="players" />);
    const table = await screen.findByRole("table", { name: "Player stats" });
    const firstRow = () => within(table).getAllByRole("row")[1];
    expect(within(firstRow()).getByText("aspas")).toBeInTheDocument();
    fireEvent.click(within(table).getByRole("button", { name: /^Rating/ }));
    expect(within(firstRow()).getByText("RieNs")).toBeInTheDocument();
  });

  it("filters players by name or team", async () => {
    render(<SeasonStatsView kind="players" />);
    await screen.findByRole("table", { name: "Player stats" });
    fireEvent.change(screen.getByRole("textbox", { name: /filter players/i }), { target: { value: "mibr" } });
    expect(screen.getByText("aspas")).toBeInTheDocument();
    expect(screen.queryByText("RieNs")).not.toBeInTheDocument();
  });

  it("renders map side win rates and agent pick rates", async () => {
    const { unmount } = render(<SeasonStatsView kind="maps" />);
    const maps = await screen.findByRole("table", { name: "Map stats" });
    expect(within(maps).getByText("58%")).toBeInTheDocument();
    unmount();
    render(<SeasonStatsView kind="agents" />);
    const agents = await screen.findByRole("table", { name: "Agent stats" });
    expect(within(agents).getByText("80%")).toBeInTheDocument();
  });

  it("switches events and links to external source when URL is present", async () => {
    render(<SeasonStatsView kind="overview" />);
    expect(await screen.findByText("34")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Source" })).toHaveAttribute("href", "https://www.vlr.gg/event/stats/2283");
    fireEvent.change(screen.getByRole("combobox", { name: "Event" }), { target: { value: "2282" } });
    expect(await screen.findByText("25")).toBeInTheDocument();
    expect(calls.some((c) => c.includes("event_id=2282"))).toBe(true);
  });

  it("shows an error when stats fail to load", async () => {
    global.fetch = jest.fn(() => Promise.resolve({ ok: false, status: 502, statusText: "Bad Gateway" })) as jest.Mock;
    render(<SeasonStatsView kind="maps" />);
    expect(await screen.findByText(/failed to fetch season stats/i)).toBeInTheDocument();
  });
});
