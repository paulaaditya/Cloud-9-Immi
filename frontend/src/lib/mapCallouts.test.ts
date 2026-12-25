import {
  calloutAtRadar,
  canvasPointToRadarUv,
  mapCalloutsFor,
  minimapPixelToWorld,
  radarUvForPoint,
} from "./mapCallouts";
import { minimapToPixel } from "./replayMath";
import { isTrustedMap } from "./mapConfig";
import { KNOWN_MAPS } from "./mapCoords";

describe("mapCallouts helpers", () => {
  it("provides verified callouts for all 13 maps with A/B sites", () => {
    for (const m of KNOWN_MAPS) {
      const list = mapCalloutsFor(m);
      expect(list.length).toBeGreaterThanOrEqual(12);
      expect(list.some((c) => c.name === "A Site")).toBe(true);
      expect(list.some((c) => c.name === "B Site")).toBe(true);
    }
  });

  it("maps both GRID world and VLR minimap points for corrode and summit onto the same A/B radar callouts", () => {
    // Preserve isTrustedMap("corrode") === false for placeholder local image fallback behavior
    expect(isTrustedMap("corrode")).toBe(false);

    const corrodeBounds = { min: { x: -6000, y: -7100 }, max: { x: 6000, y: 6500 } };
    const uvGridCorrodeA = radarUvForPoint("corrode", 3907.5, -2240.8, "world", corrodeBounds);
    expect(uvGridCorrodeA).not.toBeNull();
    expect(calloutAtRadar("corrode", uvGridCorrodeA![0], uvGridCorrodeA![1])?.name).toBe("A Site");

    const uvVlrSummitB = radarUvForPoint("summit", 896, 446, "minimap");
    expect(uvVlrSummitB).not.toBeNull();
    expect(calloutAtRadar("summit", uvVlrSummitB![0], uvVlrSummitB![1])?.name).toBe("B Site");
  });

  it("inverts minimapToPixel accurately and un-rotates Flip 180 canvas clicks", () => {
    const [px, py] = minimapToPixel("breeze", 920, 490, 760, 760, 1);
    const [mx, my] = minimapPixelToWorld("breeze", px, py, 760, 760, 1);
    expect(mx).toBeCloseTo(920, 1);
    expect(my).toBeCloseTo(490, 1);

    const [ru0, rv0] = canvasPointToRadarUv(190, 190, 760, 760, 1, 1, { x: 0, y: 0 }, 0);
    const [ru180, rv180] = canvasPointToRadarUv(570, 570, 760, 760, 1, 1, { x: 0, y: 0 }, 180);
    expect(ru0).toBeCloseTo(ru180, 4);
    expect(rv0).toBeCloseTo(rv180, 4);
  });
});
