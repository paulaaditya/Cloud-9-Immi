import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { LandingPage } from "./LandingPage";
import { MatchCatalogProvider } from "./MatchCatalogProvider";

const pushMock = jest.fn();
jest.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push: pushMock }),
}));

describe("LandingPage", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)
    ) as jest.Mock;
  });

  it("renders the persistent header and 3 alternating explainer sections with app screenshots", () => {
    render(
      <MatchCatalogProvider>
        <LandingPage />
      </MatchCatalogProvider>
    );

    expect(screen.getByRole("banner")).toBeInTheDocument();

    const s1 = screen.getByTestId("section-what-it-is");
    const s2 = screen.getByTestId("section-ai-helper");
    const s3 = screen.getByTestId("section-replay-vod");

    expect(s1.dataset.layout).toBe("text-left");
    expect(s2.dataset.layout).toBe("media-left");
    expect(s3.dataset.layout).toBe("text-left");

    expect(screen.getByAltText(/cloud9 oracle tactical workspace/i)).toHaveAttribute(
      "src",
      "/screenshots/app-overview.png"
    );
    expect(screen.getByAltText(/wingman ai coach assistant/i)).toHaveAttribute(
      "src",
      "/screenshots/ai-helper.png"
    );
    expect(screen.getByAltText(/2d replay and vod review/i)).toHaveAttribute(
      "src",
      "/screenshots/replay-vod.png"
    );
  });

  it("opens match selector from hero Browse Matches button and links to Events and Coach", () => {
    render(
      <MatchCatalogProvider>
        <LandingPage />
      </MatchCatalogProvider>
    );
    fireEvent.click(screen.getByRole("button", { name: /browse matches/i }));
    expect(screen.getByRole("dialog", { name: /vct matches/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /explore events/i })).toHaveAttribute("href", "/events");
    expect(screen.getByRole("link", { name: /open workspace/i })).toHaveAttribute("href", "/coach");
  });

  it("renders a clean dark HUD fallback frame if a screenshot fails to load", () => {
    render(
      <MatchCatalogProvider>
        <LandingPage />
      </MatchCatalogProvider>
    );

    const overviewImg = screen.getByAltText(/cloud9 oracle tactical workspace/i);
    fireEvent.error(overviewImg);

    expect(screen.queryByAltText(/cloud9 oracle tactical workspace/i)).not.toBeInTheDocument();
    expect(screen.getByTestId("screenshot-fallback-what-it-is")).toBeInTheDocument();
    expect(screen.getByText(/\/screenshots\/app-overview\.png/i)).toBeInTheDocument();
  });
});
