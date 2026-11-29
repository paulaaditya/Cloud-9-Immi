/**
 * Weapon kill-feed silhouettes and Gekko's Wingman icon, linked from valorant-api.com's media CDN (Riot
 * artwork is linked, not copied into the repo). The URLs are fixed per weapon / ability UUID, so no API
 * lookup is needed (the JSON API is often unreachable while the CDN still serves images). Callers fall
 * back to text / a glyph when an image fails to load.
 */
const MEDIA = "https://media.valorant-api.com";

const WEAPON_UUIDS: Record<string, string> = {
  classic: "29a0cfab-485b-f5d5-779a-b59f85e204a8",
  shorty: "42da8ccc-40d5-affc-beec-15aa47b42eda",
  frenzy: "44d4e95c-4157-0037-81b2-17841bf2e8e3",
  ghost: "1baa85b4-4c70-1284-64bb-6481dfc3bb4e",
  sheriff: "e336c6b8-418d-9340-d77f-7a9e4cfe0702",
  stinger: "f7e1b454-4ad4-1063-ec0a-159e56b58941",
  spectre: "462080d1-4035-2937-7c09-27aa2a5c27a7",
  bucky: "910be174-449b-c412-ab22-d0873436b21b",
  judge: "ec845bf4-4f79-ddda-a3da-0db3774b2794",
  bulldog: "ae3de142-4d85-2547-dd26-4e90bed35cf7",
  guardian: "4ade7faa-4cf1-8376-95ef-39884480959b",
  phantom: "ee8e8d15-496b-07ac-e5f6-8fae5d4c7b1a",
  vandal: "9c82e19d-4575-0200-1a81-3eacf00cf872",
  marshal: "c4883e50-4494-202c-3ec3-6b8a9284f00b",
  outlaw: "5f0aaf7a-4289-3998-d5ff-eb9a5cf7ef5c",
  operator: "a03b24d3-4319-996d-0f8c-94bbfba1dfc7",
  ares: "55d8a0f4-4274-ca67-fe2c-06ab45efdf58",
  odin: "63e6c2b6-4a8e-869c-3d4c-e38355226584",
  melee: "2f59173c-4bed-b6c3-2191-dea9b58be9c7",
};

const ALIASES: Record<string, string> = { knife: "melee", tacticalknife: "melee", op: "operator" };

/** "Vandal", "vandal", "TX_Hud_Vandal"-ish names all key as "vandal". */
export function normalizeWeapon(name: string | null | undefined): string {
  const k = (name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return ALIASES[k] ?? k;
}

/** Kill-feed silhouette for a gun, or null for abilities / unknown sources. */
export function weaponKillIcon(name: string | null | undefined): string | null {
  const id = WEAPON_UUIDS[normalizeWeapon(name)];
  return id ? `${MEDIA}/weapons/${id}/killstreamicon.png` : null;
}

/** Gekko's Wingman (his Q, "Ability1" in valorant-api). */
export const WINGMAN_ICON = `${MEDIA}/agents/e370fa57-4757-3604-3648-499e1f642d3f/abilities/ability1/displayicon.png`;

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

/** vlr.gg's own kill-feed icon (gun, ability or cause), proxied by the backend since vlr.gg blocks hotlinks. */
export function vlrFeedIcon(path: string | null | undefined): string | null {
  return path && path.startsWith("/img/vlr/") ? `${API_BASE_URL}/api/v1/vlr/img?path=${encodeURIComponent(path)}` : null;
}
