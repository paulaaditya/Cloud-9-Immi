import React from "react";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { AiSidebar } from "./AiSidebar";
import { useCoachStore } from "../store/coachStore";

describe("AiSidebar", () => {
  beforeEach(() => {
    useCoachStore.setState({
      selectedSeriesId: "475898",
      currentGameIndex: 1,
      chatMessages: [],
      activeReplayContext: null,
      pinnedMoment: null,
    });
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve({ reply: "OXY carries the tax." }) })
    ) as jest.Mock;
  });

  it("sends a ready prompt with the active match and map", async () => {
    render(<AiSidebar />);
    fireEvent.click(screen.getByRole("button", { name: "Who made the most mistakes?" }));
    await waitFor(() => expect(screen.getByText("OXY carries the tax.")).toBeInTheDocument());
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toContain("/api/v1/chat");
    expect(JSON.parse(init.body)).toEqual({
      message: "Who made the most mistakes?",
      series_id: "475898",
      game_index: 1,
    });
  });

  it("sends a typed question and clears the input", async () => {
    render(<AiSidebar />);
    const input = screen.getByRole("textbox", { name: /ask the coach/i });
    fireEvent.change(input, { target: { value: "How was Jett?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByText("OXY carries the tax.")).toBeInTheDocument());
    expect(screen.getByText("How was Jett?")).toBeInTheDocument();
    expect(input).toHaveValue("");
  });

  it("shows a friendly message when the backend is unreachable", async () => {
    global.fetch = jest.fn(() => Promise.reject(new Error("down"))) as jest.Mock;
    render(<AiSidebar />);
    fireEvent.click(screen.getByRole("button", { name: "Summarize this match" }));
    await waitFor(() =>
      expect(screen.getByText(/could not reach the coach service/i)).toBeInTheDocument()
    );
  });

  it("disables Send for an empty draft", () => {
    render(<AiSidebar />);
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  it("shows pinned moment chip and forwards moment context in POST /api/v1/chat", async () => {
    useCoachStore.setState({
      pinnedMoment: {
        gridSeriesId: "2775984",
        gridGameId: "g1",
        roundNumber: 4,
        replayT: 30,
        vodT: 942.5,
        summary: "A Site Default",
        pin: {
          surface: "map",
          x: 0.8,
          y: 0.26,
          world_x: 5450,
          world_y: -7650,
          label: "A Site Default",
        },
      },
    });

    render(<AiSidebar />);
    expect(screen.getByTestId("aisidebar-pinned-chip")).toHaveTextContent("Pinned: R4 0:30");
    expect(screen.getByTestId("aisidebar-pinned-chip")).toHaveTextContent("A Site Default");

    const input = screen.getByRole("textbox", { name: /ask the coach/i });
    fireEvent.change(input, { target: { value: "Explain this hold" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByText("OXY carries the tax.")).toBeInTheDocument());

    const [, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(JSON.parse(init.body)).toMatchObject({
      message: "Explain this hold",
      series_id: "475898",
      game_index: 1,
      round_number: 4,
      replay_t: 30,
      vod_t: 942.5,
      pin: {
        surface: "map",
        label: "A Site Default",
      },
    });
  });
});

describe("AiSidebar history and collapse", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useCoachStore.setState({
      selectedSeriesId: "475898",
      currentGameIndex: 0,
      chatMessages: [],
      activeReplayContext: null,
      pinnedMoment: null,
    });
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve({ reply: "Trade your entries." }) })
    ) as jest.Mock;
  });

  it("saves a conversation to history and reopens it after a new chat", async () => {
    render(<AiSidebar />);
    fireEvent.click(screen.getByRole("button", { name: "Summarize this match" }));
    await waitFor(() => expect(screen.getByText("Trade your entries.")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    expect(screen.queryByText("Trade your entries.")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Chat history" }));
    const history = screen.getByRole("region", { name: "Chat history" });
    fireEvent.click(within(history).getByText("Summarize this match"));
    expect(screen.getByText("Trade your entries.")).toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem("c9-ai-chat-history-v1") ?? "[]")).toHaveLength(1);
  });

  it("collapses to a Wingman rail and expands again", () => {
    render(<AiSidebar />);
    fireEvent.click(screen.getByRole("button", { name: "Collapse AI coach" }));
    expect(screen.queryByRole("textbox", { name: /ask the coach/i })).not.toBeInTheDocument();
    expect(window.localStorage.getItem("c9-ai-sidebar-collapsed")).toBe("1");
    fireEvent.click(screen.getByRole("button", { name: "Open AI coach" }));
    expect(screen.getByRole("textbox", { name: /ask the coach/i })).toBeInTheDocument();
  });
});
