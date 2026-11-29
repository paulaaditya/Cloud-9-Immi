export const KNOWN_MAPS = [
  "ascent",
  "bind",
  "breeze",
  "fracture",
  "haven",
  "icebox",
  "lotus",
  "pearl",
  "split",
  "sunset",
  "abyss",
  "corrode",
  "summit",
] as const;

export type KnownMap = (typeof KNOWN_MAPS)[number];

const MAP_ALIASES: Record<string, KnownMap> = {
  ascent: "ascent",
  bind: "bind",
  breeze: "breeze",
  fracture: "fracture",
  haven: "haven",
  icebox: "icebox",
  lotus: "lotus",
  pearl: "pearl",
  split: "split",
  sunset: "sunset",
  abyss: "abyss",
  corrode: "corrode",
  summit: "summit",
  jam: "lotus",
  jujitsu: "sunset",
  infinity: "abyss",
  canyon: "fracture",
  duality: "bind",
  foxtrot: "breeze",
  triad: "haven",
  port: "icebox",
  pitt: "pearl",
  bonsai: "split",
};

/**
 * Normalizes map name to known canonical map identifier.
 */
export function normalizeMapName(mapName?: string | null): KnownMap {
  if (!mapName) return "ascent";
  const lower = mapName.toLowerCase().trim();
  const lastSegment = lower.split("/").pop()?.trim() || lower;

  for (const m of KNOWN_MAPS) {
    if (lastSegment === m || lastSegment.includes(m)) {
      return m;
    }
  }

  for (const [alias, real] of Object.entries(MAP_ALIASES)) {
    if (lastSegment === alias || lastSegment.includes(alias)) {
      return real;
    }
  }

  return "ascent";
}

/**
 * Returns clean capitalized map title.
 */
export function getMapDisplayName(mapName?: string | null): string {
  const norm = normalizeMapName(mapName);
  return norm.charAt(0).toUpperCase() + norm.slice(1);
}
