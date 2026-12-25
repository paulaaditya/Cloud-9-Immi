import { fetchFeaturedSeries, fetchCoachingReport, fetchEvents, streamChatMessage } from "./api";

describe("API Service Client", () => {
  beforeEach(() => {
    jest.resetAllMocks();
  });

  it("fetches featured series from /api/v1/featured-series", async () => {
    const mockSeries = [
      {
        series_id: "475898",
        teams: "Cloud9 vs Sentinels",
        event: "VCT 2025: Americas Stage 1",
        is_cloud9: true,
      },
    ];
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => mockSeries,
    } as Response);

    const result = await fetchFeaturedSeries();
    expect(result).toEqual(mockSeries);
    expect(global.fetch).toHaveBeenCalledWith(
      "http://localhost:8000/api/v1/featured-series"
    );
  });

  it("fetches coaching report from /api/v1/series/{id}/coaching-report", async () => {
    const mockReport = {
      series_id: "475898",
      team1_name: "Cloud9",
      team2_name: "Sentinels",
      games: [],
    };
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => mockReport,
    } as Response);

    const result = await fetchCoachingReport("475898", 1);
    expect(result).toEqual(mockReport);
    expect(global.fetch).toHaveBeenCalledWith(
      "http://localhost:8000/api/v1/series/475898/coaching-report?game_index=0",
      expect.any(Object)
    );
  });

  it("throws error when fetchCoachingReport fails", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 502,
      statusText: "Bad Gateway",
    } as Response);

    await expect(fetchCoachingReport("475898", 1)).rejects.toThrow(
      "Failed to fetch coaching report: 502 Bad Gateway"
    );
  });

  it("fetchEvents fetches GET /api/v1/events", async () => {
    const payload = [
      {
        event_id: "2283",
        name: "Valorant Champions 2025",
        year: 2025,
        region: "International",
        stage: "Champions",
        status: "completed",
        logo_url: "https://owcdn.net/img/63067806d167d.png",
      },
    ];
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve(payload) } as Response)
    ) as jest.Mock;
    const res = await fetchEvents();
    expect(global.fetch).toHaveBeenCalledWith(expect.stringMatching(/\/api\/v1\/events$/));
    expect(res).toEqual(payload);
  });

  it("fetchEvents throws when response is not ok", async () => {
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: false, status: 502, statusText: "Bad Gateway" } as Response)
    ) as jest.Mock;
    await expect(fetchEvents()).rejects.toThrow(/failed to fetch events: 502 bad gateway/i);
  });

  it("streamChatMessage parses SSE token and done events incrementally", async () => {
    const sseText =
      'data: {"type":"token","text":"Hold "}\n\n' +
      'data: {"type":"token","text":"A Main."}\n\n' +
      'data: {"type":"done","available":true,"model":"qwen3.5:9b","text":"Hold A Main."}\n\n';
    const bytes = Uint8Array.from(Buffer.from(sseText, "utf-8"));
    let readCount = 0;
    const reader = {
      read: jest.fn(async () => {
        if (readCount === 0) {
          readCount += 1;
          return { done: false, value: bytes };
        }
        return { done: true, value: undefined };
      }),
    };

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      headers: { get: (k: string) => (k.toLowerCase() === "content-type" ? "text/event-stream" : null) },
      body: { getReader: () => reader },
    } as unknown as Response);

    const tokens: string[] = [];
    const reply = await streamChatMessage("Why?", "475898", 0, null, {
      history: [{ role: "user", text: "Prior question" }],
      onToken: (t) => tokens.push(t),
    });

    expect(tokens).toEqual(["Hold ", "A Main."]);
    expect(reply).toBe("Hold A Main.");
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toContain("/api/v1/chat/stream");
    expect(JSON.parse(init.body)).toMatchObject({
      message: "Why?",
      series_id: "475898",
      game_index: 0,
      history: [{ role: "user", text: "Prior question" }],
    });
  });

  it("streamChatMessage falls back to JSON response when SSE is not returned", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => "application/json" },
      json: async () => ({ reply: "Non-streaming reply." }),
    } as unknown as Response);

    const tokens: string[] = [];
    const reply = await streamChatMessage("Hi", "475898", 0, null, {
      onToken: (t) => tokens.push(t),
    });
    expect(reply).toBe("Non-streaming reply.");
    expect(tokens).toEqual(["Non-streaming reply."]);
  });
});
