export interface Vector3D {
  x: number;
  y: number;
  z: number;
}

export interface AbilityCast {
  event_id: string;
  ability_id: string;
  slot: string;
  player_id: string;
  player_name?: string | null;
  character_name?: string | null;
  occurred_at: string;
  position?: Vector3D | null;
  view_direction?: Vector3D | null;
  velocity?: Vector3D | null;
}

export interface KillEvent {
  event_id: string;
  killer_id: string;
  victim_id: string;
  player_name?: string | null;
  character_name?: string | null;
  killer_name?: string | null;
  victim_name?: string | null;
  weapon?: string | null;
  occurred_at: string;
  killer_position?: Vector3D | null;
  victim_position?: Vector3D | null;
  is_first_blood: boolean;
}

export interface ParsedRound {
  round_number: number;
  winning_team_id?: string | null;
  round_winner_name?: string | null;
  win_condition?: string | null;
  kills: KillEvent[];
  ability_casts: AbilityCast[];
  spike_planted: boolean;
  spike_planter_id?: string | null;
  spike_plant_time?: string | null;
}

export interface ParsedGame {
  game_id: string;
  map_name: string;
  rounds: ParsedRound[];
}

export interface AttributedMistake {
  mistake_type: string;
  player_id: string;
  player_name?: string | null;
  character_name?: string | null;
  team_name?: string | null;
  round_number: number;
  occurred_at: string;
  win_prob_delta: number;
  description: string;
  coaching_fix: string;
}

export interface PlayerReportCard {
  player_id: string;
  player_name?: string | null;
  character_name?: string | null;
  team_name?: string | null;
  mistake_count: number;
  cumulative_xrw_tax: number;
  primary_vulnerability: string;
  actionable_summary: string;
  mistakes?: AttributedMistake[];
}

export interface PrescribedDrill {
  drill_name: string;
  target_players: string[];
  target_player_names?: string[];
  drill_objective: string;
  setup_steps: string[];
  success_criterion: string;
}

export interface VLRPlayerStat {
  player: string;
  team?: string | null;
  agent?: string | null;
  k: number;
  d: number;
  a: number;
  kd_diff?: number | null;
  acs?: number | null;
  kast?: string | number | null;
  adr?: number | null;
  hs_percent?: string | number | null;
  fk: number;
  fd: number;
  fk_fd_diff?: number | null;
}

export interface RoundCoachingInsight {
  round_number: number;
  narrative: string;
  blunder_culprit?: string | null;
  win_prob_tax: number;
  tactical_directive: string;
  player_stat_verdict?: string | null;
  recommended_drill: PrescribedDrill;
}

export interface FeaturedSeries {
  series_id: string;
  event: string | { name: string; stage?: string; series?: string };
  event_name?: string;
  teams: string;
  stage?: string;
  is_cloud9?: boolean;
  scheduled_start?: string;
  team1_name?: string;
  team2_name?: string;
  team1?: string;
  team2?: string;
  score?: string;
  date?: string;
  map_name?: string;
  is_c9_match?: boolean;
  /** vlr.gg catalog fields */
  event_id?: string;
  year?: number;
  region?: string;
  round?: string;
  winner?: string | null;
  team1_score?: number | null;
  team2_score?: number | null;
  maps?: string[];
  has_replay?: boolean;
  source?: string;
}

export interface RosterEntry {
  player_id: string;
  player_name: string;
  character_name: string;
  team_name: string;
  side?: string;
}

export interface CoachingReportResponse {
  series_id: string;
  team1_name: string;
  team2_name: string;
  total_games: number;
  selected_game_index?: number;
  games: ParsedGame[];
  roster?: Record<string, RosterEntry>;
  featured_series?: FeaturedSeries[];
  player_stats?: Record<string, VLRPlayerStat>;
  total_mistakes_detected: number;
  mistakes: AttributedMistake[];
  player_reports: PlayerReportCard[];
  prescribed_drills: PrescribedDrill[];
  round_insights?: RoundCoachingInsight[];
}

export interface SeasonMapStat {
  map_name: string;
  played: number;
  pick_rate: number;
  /** % of rounds won by the attacking / defending side on this map (vlr.gg) */
  atk_win: number | null;
  def_win: number | null;
}

export interface SeasonPlayerStat {
  player: string;
  team: string | null;
  agents: string[];
  maps: number;
  rounds: number;
  rating: number | null;
  acs: number | null;
  kd: number | null;
  kast: number | null;
  adr: number | null;
  hs: number | null;
  k: number;
  d: number;
  a: number;
  fk: number;
  fd: number;
}

export interface SeasonAgentStat {
  agent: string;
  /** % of maps on which a team picked this agent */
  pick_rate: number;
}

export interface VctEvent {
  event_id: string;
  slug?: string;
  name: string;
  year: number;
  region: string;
  stage: string;
  status: string;
  dates?: string;
  logo_url?: string | null;
  match_count?: number;
}

/** One event's stats, straight from vlr.gg's event stats + agents pages. */
export interface SeasonStats {
  event: VctEvent;
  events: VctEvent[];
  matches: number;
  maps_played: number;
  maps: SeasonMapStat[];
  players: SeasonPlayerStat[];
  agents: SeasonAgentStat[];
  source: string;
}

export interface ChatMessage {
  role: "user" | "assistant";
  text: string;
}
