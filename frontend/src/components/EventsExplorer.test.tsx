import React from "react";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { EventsExplorer } from "./EventsExplorer";
import { MatchCatalogProvider } from "./MatchCatalogProvider";
import { useCoachStore } from "../store/coachStore";

const pushMock = jest.fn();
let mockSearchParams = new URLSearchParams();

jest.mock("next/navigation", () => ({
  usePathname: () => "/events",
  useRouter: () => ({ push: pushMock }),
  useSearchParams: () => mockSearchParams,
}));

const EVENTS = [
  {
    event_id: "2501",
    name: "VCT 2025: Americas Stage 2",
    year: 2025,
    region: "Americas",
    stage: "Stage 2",
    status: "completed",
    dates: "Jul 19-Sep 1",
    logo_url: "https://owcdn.net/img/640f5ab71dfbb.png",
  },
  {
    event_id: "2283",
    name: "Valorant Champions 2025",
    year: 2025,
    region: "International",
    stage: "Champions",
    status: "completed",
    dates: "Sep 12-Oct 6",
    logo_url: "https://owcdn.net/img/63067806d167d.png",
  },
];

const MATCHES = [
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
    event_id: "2501",
    year: 2025,
    region: "Americas",
    stage: "Stage 2",
    round: "Playoffs - Lower Round 3",
    date: "2025-08-30",
    is_cloud9: true,
  },
  {
    series_id: "700001",
    teams: "Sentinels vs G2 Esports",
    team1_name: "Sentinels",
    team2_name: "G2 Esports",
    team1_score: 2,
    team2_score: 0,
    score: "2 - 0",
    winner: "Sentinels",
    event: "VCT 2025: Americas Stage 2",
    event_id: "2501",
    year: 2025,
    region: "Americas",
    stage: "Stage 2",
    round: "Group Stage",
    date: "2025-08-10",
    is_cloud9: false,
  },
];

describe("EventsExplorer", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSearchParams = new URLSearchParams();
    useCoachStore.setState({ selectedSeriesId: "", currentGameIndex: 0 });
    global.fetch = jest.fn((url: string | URL | Request) => {
      const s = url.toString();
      if (s.includes("/events")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(EVENTS) } as Response);
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve(MATCHES) } as Response);
    }) as jest.Mock;
  });

  it("renders tournament cards with logos and filters by region", async () => {
    render(
      <MatchCatalogProvider>
        <EventsExplorer />
      </MatchCatalogProvider>
    );
    expect(await screen.findByText("VCT 2025: Americas Stage 2")).toBeInTheDocument();
    expect(screen.getByAltText("VCT 2025: Americas Stage 2 logo")).toHaveAttribute(
      "src",
      "https://owcdn.net/img/640f5ab71dfbb.png"
    );

    fireEvent.click(screen.getByRole("button", { name: "International" }));
    expect(screen.queryByText("VCT 2025: Americas Stage 2")).not.toBeInTheDocument();
    expect(screen.getByText("Valorant Champions 2025")).toBeInTheDocument();
  });

  it("opens an event's matches when clicked, supports Cloud9 filter, and returns to tournament list", async () => {
    render(
      <MatchCatalogProvider>
        <EventsExplorer />
      </MatchCatalogProvider>
    );
    fireEvent.click(await screen.findByRole("button", { name: /vct 2025: americas stage 2/i }));
    await waitFor(() => expect(screen.getByText("NRG")).toBeInTheDocument());
    expect(screen.getByText("Sentinels")).toBeInTheDocument();
    expect(screen.getByText("Playoffs - Lower Round 3")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Cloud9 only" }));
    expect(screen.getByText("NRG")).toBeInTheDocument();
    expect(screen.queryByText("Sentinels")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /back to tournaments/i }));
    expect(screen.getByText("Valorant Champions 2025")).toBeInTheDocument();
  });

  it("selects a match from the event match list and navigates to /coach", async () => {
    render(
      <MatchCatalogProvider>
        <EventsExplorer />
      </MatchCatalogProvider>
    );
    fireEvent.click(await screen.findByRole("button", { name: /vct 2025: americas stage 2/i }));
    fireEvent.click(await screen.findByText("NRG"));
    expect(useCoachStore.getState().selectedSeriesId).toBe("530911");
    expect(pushMock).toHaveBeenCalledWith("/coach");
  });

  it("falls back to monogram when tournament logo fails to load", async () => {
    render(
      <MatchCatalogProvider>
        <EventsExplorer />
      </MatchCatalogProvider>
    );
    const img = await screen.findByAltText("VCT 2025: Americas Stage 2 logo");
    fireEvent.error(img);
    expect(screen.queryByAltText("VCT 2025: Americas Stage 2 logo")).not.toBeInTheDocument();
    expect(screen.getByLabelText("VCT 2025: Americas Stage 2 monogram")).toBeInTheDocument();
  });

  it("syncs event selection with URL query param and supports search", async () => {
    mockSearchParams = new URLSearchParams("event_id=2501");
    render(
      <MatchCatalogProvider>
        <EventsExplorer />
      </MatchCatalogProvider>
    );
    expect(await screen.findByText("Playoffs - Lower Round 3")).toBeInTheDocument();

    const search = screen.getByLabelText("Search event matches");
    fireEvent.change(search, { target: { value: "Sentinels" } });
    expect(screen.getByText("Sentinels")).toBeInTheDocument();
    expect(screen.queryByText("NRG")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /back to tournaments/i }));
    expect(pushMock).toHaveBeenCalledWith("/events");
  });

  it("filters tournaments by search query and season", async () => {
    const withOlder = [
      ...EVENTS,
      {
        event_id: "1999",
        name: "VCT 2024: Americas Kickoff",
        year: 2024,
        region: "Americas",
        stage: "Kickoff",
        status: "completed",
        dates: "Feb 16-Mar 3",
        logo_url: null,
      },
    ];
    global.fetch = jest.fn((url: string | URL | Request) => {
      const s = url.toString();
      if (s.includes("/events")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(withOlder) } as Response);
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve(MATCHES) } as Response);
    }) as jest.Mock;

    render(
      <MatchCatalogProvider>
        <EventsExplorer />
      </MatchCatalogProvider>
    );
    expect(await screen.findByText("VCT 2024: Americas Kickoff")).toBeInTheDocument();
    expect(screen.getByLabelText("VCT 2024: Americas Kickoff monogram")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "2024" }));
    expect(screen.getByText("VCT 2024: Americas Kickoff")).toBeInTheDocument();
    expect(screen.queryByText("VCT 2025: Americas Stage 2")).not.toBeInTheDocument();

    const seasonGroup = screen.getByRole("group", { name: "Filter by season" });
    fireEvent.click(within(seasonGroup).getByRole("button", { name: "All" }));
    const search = screen.getByLabelText("Search tournaments");
    fireEvent.change(search, { target: { value: "Champions" } });
    expect(screen.getByText("Valorant Champions 2025")).toBeInTheDocument();
    expect(screen.queryByText("VCT 2024: Americas Kickoff")).not.toBeInTheDocument();
  });
});
