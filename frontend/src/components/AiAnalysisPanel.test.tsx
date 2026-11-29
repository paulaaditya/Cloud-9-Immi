import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { AiAnalysisPanel } from "./AiAnalysisPanel";

function mockFetch(body: unknown, ok = true) {
  global.fetch = jest.fn(() =>
    Promise.resolve({ ok, status: ok ? 200 : 500, statusText: "Err", json: () => Promise.resolve(body) })
  ) as jest.Mock;
}

describe("AiAnalysisPanel", () => {
  it("requests the local-model analysis for the round and shows it", async () => {
    mockFetch({ available: true, model: "qwen", text: "OXY overpeeked on A." });
    render(<AiAnalysisPanel seriesId="s1" gameIndex={1} roundNumber={7} />);
    fireEvent.click(screen.getByRole("button", { name: /analyze round 7/i }));
    await waitFor(() => expect(screen.getByText("OXY overpeeked on A.")).toBeInTheDocument());
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toContain("/api/v1/analysis/round");
    expect(JSON.parse(init.body)).toEqual({ series_id: "s1", game_index: 1, round_number: 7 });
  });

  it("reports when the local model is unavailable instead of faking an answer", async () => {
    mockFetch({ available: false, reason: "local model failed (RuntimeError)" });
    render(<AiAnalysisPanel seriesId="s1" gameIndex={0} roundNumber={2} />);
    fireEvent.click(screen.getByRole("button", { name: /analyze round 2/i }));
    expect(await screen.findByText(/local model is unavailable/i)).toBeInTheDocument();
  });

  it("shows an error when the request fails", async () => {
    mockFetch({}, false);
    render(<AiAnalysisPanel seriesId="s1" gameIndex={0} roundNumber={2} />);
    fireEvent.click(screen.getByRole("button", { name: /analyze round 2/i }));
    expect(await screen.findByText(/round analysis failed/i)).toBeInTheDocument();
  });

  it("keeps results per round", async () => {
    mockFetch({ available: true, text: "Round two notes." });
    const { rerender } = render(<AiAnalysisPanel seriesId="s1" gameIndex={0} roundNumber={2} />);
    fireEvent.click(screen.getByRole("button", { name: /analyze round 2/i }));
    await screen.findByText("Round two notes.");
    rerender(<AiAnalysisPanel seriesId="s1" gameIndex={0} roundNumber={3} />);
    expect(screen.queryByText("Round two notes.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /analyze round 3/i })).toBeInTheDocument();
  });
});
