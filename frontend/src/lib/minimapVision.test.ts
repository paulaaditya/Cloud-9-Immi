import {
  buildMapEdgeTemplates,
  computeEdgeSignature,
  detectMinimapInCrop,
  findBestSyncOffsetAgainstMinimap,
  rotateSignature180,
  scoreReplayPlayersOnMinimap,
  type MapEdgeTemplates,
} from "./minimapVision";
import { aspectSafeToPixel, normalise } from "./replayMath";
import type { ReplayData, ReplayRound } from "../types/replay";

interface CropImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

function createSolidCrop(width: number, height: number, r: number, g: number, b: number): CropImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const idx = i * 4;
    data[idx] = r;
    data[idx + 1] = g;
    data[idx + 2] = b;
    data[idx + 3] = 255;
  }
  return { data, width, height };
}

function fillRect(
  crop: CropImage,
  x0: number,
  y0: number,
  w: number,
  h: number,
  r: number,
  g: number,
  b: number
) {
  const xStart = Math.max(0, Math.floor(x0));
  const yStart = Math.max(0, Math.floor(y0));
  const xEnd = Math.min(crop.width, Math.ceil(x0 + w));
  const yEnd = Math.min(crop.height, Math.ceil(y0 + h));
  for (let y = yStart; y < yEnd; y++) {
    for (let x = xStart; x < xEnd; x++) {
      const idx = (y * crop.width + x) * 4;
      crop.data[idx] = r;
      crop.data[idx + 1] = g;
      crop.data[idx + 2] = b;
      crop.data[idx + 3] = 255;
    }
  }
}

function drawDot(
  crop: CropImage,
  cx: number,
  cy: number,
  radius: number,
  r: number,
  g: number,
  b: number
) {
  const r2 = radius * radius;
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (dx * dx + dy * dy > r2) continue;
      const x = Math.round(cx + dx);
      const y = Math.round(cy + dy);
      if (x < 0 || x >= crop.width || y < 0 || y >= crop.height) continue;
      const idx = (y * crop.width + x) * 4;
      crop.data[idx] = r;
      crop.data[idx + 1] = g;
      crop.data[idx + 2] = b;
      crop.data[idx + 3] = 255;
    }
  }
}

/**
 * Draws an asymmetric geometric map layout (distinct top-left cluster, diagonal mid bar,
 * and lower-right L-corridor) so 0 deg and 180 deg orientations are unambiguous.
 */
function paintAsymmetricMapWalls(crop: CropImage, rotated180 = false) {
  const w = crop.width;
  const h = crop.height;
  const rects: [number, number, number, number][] = [
    [0.1, 0.1, 0.34, 0.06],
    [0.1, 0.1, 0.06, 0.38],
    [0.24, 0.24, 0.22, 0.05],
    [0.48, 0.14, 0.05, 0.42],
    [0.58, 0.56, 0.3, 0.05],
    [0.72, 0.62, 0.06, 0.26],
    [0.16, 0.68, 0.26, 0.05],
  ];
  for (const [rx, ry, rw, rh] of rects) {
    if (!rotated180) {
      fillRect(crop, rx * w, ry * h, rw * w, rh * h, 145, 155, 168);
    } else {
      fillRect(crop, (1 - rx - rw) * w, (1 - ry - rh) * h, rw * w, rh * h, 145, 155, 168);
    }
  }
}

function makeSyntheticMinimapCrop(width = 96, height = 96, rotated180 = false): CropImage {
  // VALORANT dark HUD minimap background (luma ~34, inside [10, 110])
  const crop = createSolidCrop(width, height, 26, 36, 44);
  paintAsymmetricMapWalls(crop, rotated180);
  // Red attacker dots + Teal defender dots
  drawDot(crop, width * 0.25, height * 0.3, 3, 235, 65, 70);
  drawDot(crop, width * 0.32, height * 0.45, 3, 230, 70, 75);
  drawDot(crop, width * 0.72, height * 0.7, 3, 50, 215, 195);
  drawDot(crop, width * 0.65, height * 0.4, 3, 55, 220, 200);
  return crop;
}

describe("minimapVision", () => {
  it("computes normalized edge signatures and rotates them by 180 degrees", () => {
    const crop0 = makeSyntheticMinimapCrop(96, 96, false);
    const crop180 = makeSyntheticMinimapCrop(96, 96, true);
    const sig0 = computeEdgeSignature(crop0.data, crop0.width, crop0.height, 48);
    const sig180FromCrop = computeEdgeSignature(crop180.data, crop180.width, crop180.height, 48);
    const sig180Rotated = rotateSignature180(sig0, 48);

    expect(sig0).toHaveLength(48 * 48);
    expect(sig180Rotated).toHaveLength(48 * 48);

    let normSq = 0;
    let mean = 0;
    for (let i = 0; i < sig0.length; i++) {
      mean += sig0[i];
      normSq += sig0[i] * sig0[i];
    }
    expect(mean / sig0.length).toBeCloseTo(0, 4);
    expect(normSq).toBeCloseTo(1, 3);

    // Correlation between rotated 0-deg signature and actual 180-deg image should be high
    let corrSame = 0;
    let corrFlipped = 0;
    for (let i = 0; i < sig0.length; i++) {
      corrSame += sig0[i] * sig180FromCrop[i];
      corrFlipped += sig180Rotated[i] * sig180FromCrop[i];
    }
    expect(corrFlipped).toBeGreaterThan(0.75);
    expect(corrFlipped).toBeGreaterThan(corrSame + 0.3);
  });

  it("safely builds or aborts MapEdgeTemplates when image is null or canvas context fails", () => {
    expect(buildMapEdgeTemplates(null)).toBeNull();

    const fakeImg = { width: 128, height: 128, naturalWidth: 128, naturalHeight: 128 } as HTMLImageElement;
    const origCreateElement = document.createElement.bind(document);
    const spy = jest.spyOn(document, "createElement").mockImplementation((tagName: string) => {
      if (tagName.toLowerCase() === "canvas") {
        return {
          width: 0,
          height: 0,
          getContext: () => null,
        } as unknown as HTMLCanvasElement;
      }
      return origCreateElement(tagName);
    });
    expect(buildMapEdgeTemplates(fakeImg)).toBeNull();
    spy.mockRestore();

    // Also safe when getImageData throws due to tainted canvas
    const taintedSpy = jest.spyOn(document, "createElement").mockImplementation((tagName: string) => {
      if (tagName.toLowerCase() === "canvas") {
        return {
          width: 0,
          height: 0,
          getContext: () => ({
            drawImage: jest.fn(),
            getImageData: () => {
              throw new DOMException("Tainted canvas", "SecurityError");
            },
          }),
        } as unknown as HTMLCanvasElement;
      }
      return origCreateElement(tagName);
    });
    expect(buildMapEdgeTemplates(fakeImg)).toBeNull();
    taintedSpy.mockRestore();
  });

  it("detectMinimapInCrop detects synthetic dark HUD minimap vs bright studio and uniform dark frames", () => {
    const minimapCrop = makeSyntheticMinimapCrop(96, 96, false);
    const hudRes = detectMinimapInCrop(minimapCrop);
    expect(hudRes.present).toBe(true);
    expect(hudRes.reason).toBe("hud_signal");
    expect(hudRes.confidence).toBeGreaterThan(0.4);

    // Bright studio / caster desk frame (high luma > 110, even with edges)
    const studioCrop = createSolidCrop(96, 96, 205, 195, 185);
    fillRect(studioCrop, 10, 10, 40, 40, 240, 235, 225);
    fillRect(studioCrop, 55, 45, 30, 35, 175, 165, 155);
    const studioRes = detectMinimapInCrop(studioCrop);
    expect(studioRes.present).toBe(false);
    expect(studioRes.reason).toBe("off_screen");

    // Uniform black frame (luma 0, no edges, no team dots)
    const blackCrop = createSolidCrop(96, 96, 0, 0, 0);
    const blackRes = detectMinimapInCrop(blackCrop);
    expect(blackRes.present).toBe(false);
    expect(blackRes.reason).toBe("off_screen");

    // Uniform mid-dark frame (no map walls, no player dots)
    const uniformDarkCrop = createSolidCrop(96, 96, 30, 38, 46);
    const uniformDarkRes = detectMinimapInCrop(uniformDarkCrop);
    expect(uniformDarkRes.present).toBe(false);
    expect(uniformDarkRes.reason).toBe("off_screen");
  });

  it("detectMinimapInCrop distinguishes 0 deg and 180 deg orientations using MapEdgeTemplates", () => {
    const baseTemplateCrop = createSolidCrop(96, 96, 26, 36, 44);
    paintAsymmetricMapWalls(baseTemplateCrop, false);
    const deg0 = computeEdgeSignature(baseTemplateCrop.data, baseTemplateCrop.width, baseTemplateCrop.height, 48);
    const templates: MapEdgeTemplates = {
      size: 48,
      deg0,
      deg180: rotateSignature180(deg0, 48),
    };

    const crop0 = makeSyntheticMinimapCrop(96, 96, false);
    const res0 = detectMinimapInCrop(crop0, templates);
    expect(res0.present).toBe(true);
    expect(res0.reason).toBe("matched");
    expect(res0.orientationDeg).toBe(0);
    expect(res0.confidence).toBeGreaterThan(0.5);

    const crop180 = makeSyntheticMinimapCrop(96, 96, true);
    const res180 = detectMinimapInCrop(crop180, templates);
    expect(res180.present).toBe(true);
    expect(res180.reason).toBe("matched");
    expect(res180.orientationDeg).toBe(180);
    expect(res180.confidence).toBeGreaterThan(0.5);

    // Bright studio frame with templates still returns off_screen
    const studioCrop = createSolidCrop(96, 96, 210, 210, 210);
    paintAsymmetricMapWalls(studioCrop, false);
    const studioRes = detectMinimapInCrop(studioCrop, templates);
    expect(studioRes.present).toBe(false);
    expect(studioRes.reason).toBe("off_screen");
  });

  it("scoreReplayPlayersOnMinimap scores matching red/teal dots higher than shifted coords and handles 180 deg", () => {
    const crop = createSolidCrop(100, 100, 26, 36, 44);
    paintAsymmetricMapWalls(crop, false);
    // Place attacker (red) at (0.25, 0.30) and defender (teal) at (0.75, 0.70)
    drawDot(crop, 25, 30, 3, 240, 60, 65);
    drawDot(crop, 75, 70, 3, 45, 220, 200);

    const matchedScore = scoreReplayPlayersOnMinimap(
      crop,
      [
        { nx: 0.25, ny: 0.3, side: "attacker" },
        { nx: 0.75, ny: 0.7, side: "defender" },
      ],
      0
    );
    const shiftedScore = scoreReplayPlayersOnMinimap(
      crop,
      [
        { nx: 0.55, ny: 0.15, side: "attacker" },
        { nx: 0.15, ny: 0.85, side: "defender" },
      ],
      0
    );
    expect(matchedScore).toBeGreaterThan(0.6);
    expect(matchedScore).toBeGreaterThan(shiftedScore + 0.4);
    expect(shiftedScore).toBeLessThan(0.15);

    // Under 180-deg rotation, coordinates (0.75, 0.70) invert to (0.25, 0.30)
    const rotatedMatchScore = scoreReplayPlayersOnMinimap(
      crop,
      [
        { nx: 0.75, ny: 0.7, side: "attacker" },
        { nx: 0.25, ny: 0.3, side: "defender" },
      ],
      180
    );
    expect(rotatedMatchScore).toBeGreaterThan(0.6);
    expect(scoreReplayPlayersOnMinimap(crop, [], 0)).toBe(0);
  });

  it("findBestSyncOffsetAgainstMinimap identifies driftS when minimap shows t=12 while currentT=5", () => {
    const bounds: ReplayData["bounds"] = {
      min: { x: 0, y: 0 },
      max: { x: 1000, y: 1000 },
    };

    const round: ReplayRound = {
      n: 1,
      duration: 25,
      sides: { t1: "attacker", t2: "defender" },
      winner: "t1",
      end: { type: "elimination", inferred: false },
      plant: null,
      players: [
        {
          id: "a1",
          name: "OXY",
          tid: "t1",
          side: "attacker",
          agent: "Jett",
          loadout: 3900,
          money: 1000,
          weapons: ["Vandal"],
          op: false,
        },
        {
          id: "d1",
          name: "johnqt",
          tid: "t2",
          side: "defender",
          agent: "Cypher",
          loadout: 3900,
          money: 1000,
          weapons: ["Vandal"],
          op: false,
        },
      ],
      kills: [],
      casts: [],
      shots: [],
      aims: [],
      frames: [
        // At t = 5: attacker at (180, 780), defender at (820, 200)
        { t: 0, p: { a1: [180, 820], d1: [820, 180] } },
        { t: 5, p: { a1: [180, 780], d1: [820, 200] } },
        // At t = 12: attacker moved to (760, 280), defender moved to (280, 740)
        { t: 12, p: { a1: [760, 280], d1: [280, 740] } },
        { t: 20, p: { a1: [760, 280], d1: [280, 740] } },
      ],
    };

    // Paint crop matching player positions at t = 12 on "ascent"
    const crop = createSolidCrop(100, 100, 26, 36, 44);
    paintAsymmetricMapWalls(crop, false);
    const aNorm12 = normalise(bounds, 760, 280)!;
    const dNorm12 = normalise(bounds, 280, 740)!;
    const [ax, ay] = aspectSafeToPixel("ascent", aNorm12[0], aNorm12[1], 1, 1);
    const [dx, dy] = aspectSafeToPixel("ascent", dNorm12[0], dNorm12[1], 1, 1);
    drawDot(crop, ax * (crop.width - 1), ay * (crop.height - 1), 3, 240, 60, 65);
    drawDot(crop, dx * (crop.width - 1), dy * (crop.height - 1), 3, 45, 220, 200);

    const drifted = findBestSyncOffsetAgainstMinimap(crop, round, bounds, "ascent", 5, 0, 12);
    expect(drifted.bestT).toBe(12);
    expect(drifted.driftS).toBe(7);
    expect(drifted.bestScore).toBeGreaterThan(0.6);
    expect(drifted.currentScore).toBeLessThan(0.2);
    expect(drifted.synced).toBe(false);

    // When currentT is already 12, driftS should be 0 and synced true
    const aligned = findBestSyncOffsetAgainstMinimap(crop, round, bounds, "ascent", 12, 0, 12);
    expect(aligned.bestT).toBe(12);
    expect(aligned.driftS).toBe(0);
    expect(aligned.synced).toBe(true);
    expect(aligned.currentScore).toBeGreaterThan(0.6);
  });
});
