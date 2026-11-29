export interface ReplayPlayer {
  id: string;
  name: string;
  tid: string;
  side: "attacker" | "defender";
  agent: string;
  loadout: number | null;
  money: number | null;
  armor?: number | null;
  weapons: string[];
  op: boolean;
}

export interface HpEvent {
  t: number;
  pid: string;
  hp: number;
  armor: number | null;
}

export interface SpikeEvent {
  t: number;
  type: "pickup" | "drop" | "plant" | "defuse_start" | "defuse_stop" | "defuse" | "explode";
  pid: string | null;
  x: number | null;
  y: number | null;
}

export interface RoundTimestamp {
  round_n: number;
  vod_start_s: number;
  vod_buy_end_s?: number | null;
  vod_end_s: number;
}

export interface VodMetadata {
  url: string;
  title: string;
  channel: string;
  r1_start_s?: number;
  round_nudges?: Record<string, number> | Record<number, number>;
  minimap_windows?: [number, number][];
  round_timestamps?: RoundTimestamp[];
}

export interface ReplayRound {
  n: number;
  offset_s?: number;
  buy_start_offset_s?: number;
  end_offset_s?: number;
  buy_duration_s?: number;
  expected_buy_s?: number;
  timeout_s?: number;
  pause_s?: number;
  vod_start_s?: number | null;
  vod_end_s?: number | null;
  delay_kind?: "normal" | "prematch" | "halftime" | "tactical_timeout" | "tech_pause";
  sides: Record<string, "attacker" | "defender">;
  winner: string | null;
  end: { type: "elimination" | "detonation" | "defuse" | "time" | "unknown"; inferred: boolean };
  duration: number;
  plant: { t: number; pid: string; tid: string; x: number; y: number } | null;
  players: ReplayPlayer[];
  kills: {
    t: number;
    kid: string;
    vid: string;
    ktid: string;
    vtid: string;
    weapon: string | null;
    /** vlr.gg kill-feed icon path for the weapon / ability / cause (served via /api/v1/vlr/img). */
    weapon_icon?: string | null;
    weapon_kind?: "weapon" | "ability" | "cause" | null;
    kx: number | null;
    ky: number | null;
    vx: number | null;
    vy: number | null;
    first: boolean;
  }[];
  casts: { t: number; pid: string; ability: string; cat: string; x: number; y: number }[];
  frames: { t: number; p: Record<string, [number, number]> }[];
  /**
   * Frames are event snapshots (vlr.gg 2D Replay: every living player at each kill/plant/defuse),
   * so positions hold until the next event instead of being interpolated between them.
   */
  frames_hold?: boolean;
  shots: { t: number; a: string; v: string }[];
  aims: { t: number; pid: string; dx: number; dy: number }[];
  hp_events?: HpEvent[];
  spike?: SpikeEvent[];
}

export interface ReplayData {
  series_id: string;
  game_id: string;
  map: string;
  bounds: { min: { x: number; y: number }; max: { x: number; y: number } } | null;
  teams: Record<string, string>;
  vod?: VodMetadata | null;
  rounds: ReplayRound[];
  /**
   * "world": GRID centimetres over `bounds`, mapped with the per-map radar calibration (default).
   * "minimap": vlr.gg 2D Replay pixels on its 1024x1024 minimap, mapped with lib/vlrMinimap.json.
   */
  coord_space?: "world" | "minimap";
  /** Where the round/position data came from, when it is not the generated demo data. */
  source?:
    | { provider: "vlr"; vlr_match_id: string; url: string }
    | { provider: "grid"; series_id: string; game_id: string; event: string; date: string; teams?: string }
    | null;
  /**
   * Real per-map scoreboard for the game shown: vlr.gg's numbers for that match, or computed from
   * the GRID feed. Absent for generated demo maps.
   */
  scoreboard?: ReplayScoreboard | null;
}

export interface ReplayScoreboard {
  provider: "vlr" | "grid";
  url?: string;
  /** Rounds won per team name. */
  score: Record<string, number>;
  /** Maps won per team across the real match (vlr.gg only). */
  series?: Record<string, number>;
  player_stats: Record<string, import("./api").VLRPlayerStat>;
}

export interface MatchReplayResponse extends ReplayData {
  matched: boolean;
  matched_by?: string;
  event?: string;
  date?: string;
  teams_label?: string;
  reason?: string;
}
