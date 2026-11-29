import {
  KNOWN_MAPS,
  normalizeMapName,
  getMapDisplayName,
} from "./mapCoords";

describe("mapCoords Utilities", () => {
  it("normalizes canonical map names regardless of casing, whitespace, or asset path", () => {
    for (const mapName of KNOWN_MAPS) {
      expect(normalizeMapName(mapName)).toBe(mapName);
      expect(normalizeMapName(`  ${mapName.toUpperCase()}  `)).toBe(mapName);
      expect(normalizeMapName(`/Game/Maps/${mapName}`)).toBe(mapName);
    }
  });

  it("normalizes internal Valorant map codename aliases", () => {
    expect(normalizeMapName("jam")).toBe("lotus");
    expect(normalizeMapName("jujitsu")).toBe("sunset");
    expect(normalizeMapName("infinity")).toBe("abyss");
    expect(normalizeMapName("canyon")).toBe("fracture");
    expect(normalizeMapName("duality")).toBe("bind");
    expect(normalizeMapName("foxtrot")).toBe("breeze");
    expect(normalizeMapName("triad")).toBe("haven");
    expect(normalizeMapName("port")).toBe("icebox");
    expect(normalizeMapName("pitt")).toBe("pearl");
    expect(normalizeMapName("bonsai")).toBe("split");
  });

  it("falls back to ascent for missing or unknown map names", () => {
    expect(normalizeMapName(undefined)).toBe("ascent");
    expect(normalizeMapName(null)).toBe("ascent");
    expect(normalizeMapName("")).toBe("ascent");
    expect(normalizeMapName("unknown_map")).toBe("ascent");
  });

  it("returns clean capitalized display names", () => {
    expect(getMapDisplayName("split")).toBe("Split");
    expect(getMapDisplayName("jam")).toBe("Lotus");
    expect(getMapDisplayName("infinity")).toBe("Abyss");
    expect(getMapDisplayName("corrode")).toBe("Corrode");
    expect(getMapDisplayName("summit")).toBe("Summit");
    expect(getMapDisplayName(null)).toBe("Ascent");
  });
});
