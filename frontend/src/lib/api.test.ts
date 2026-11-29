import { fetchFeaturedSeries, fetchCoachingReport } from "./api";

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

  it("fetches coaching report from /api/v1/vlr/match/{id}/coaching-report", async () => {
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
      "http://localhost:8000/api/v1/vlr/match/475898/coaching-report?game_id=1",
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
});
