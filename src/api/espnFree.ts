import type { MatchData } from '../logic/streaks';

const ESPN_BASE = 'https://site.api.espn.com/apis/site/v2/sports/soccer';

export interface EspnLeagueMapping {
  slug: string;
  espnId: string;
  name: string;
}

// Mapa de ligas soportadas por la API pública gratuita de ESPN (sin API Key ni límite de cuota)
export const ESPN_LEAGUE_MAP: Record<number, EspnLeagueMapping> = {
  13: { slug: 'conmebol.libertadores', espnId: '783', name: 'Copa Libertadores' },
  11: { slug: 'conmebol.sudamericana', espnId: '5454', name: 'Copa Sudamericana' },
  39: { slug: 'eng.1', espnId: '700', name: 'Premier League' },
  61: { slug: 'fra.1', espnId: '710', name: 'Ligue 1' },
  71: { slug: 'bra.1', espnId: '630', name: 'Serie A' },
  72: { slug: 'bra.2', espnId: '4007', name: 'Serie B' },
  88: { slug: 'ned.1', espnId: '725', name: 'Eredivisie' },
  94: { slug: 'por.1', espnId: '715', name: 'Primeira Liga' },
  119: { slug: 'den.1', espnId: '3913', name: 'Superliga' },
  128: { slug: 'arg.1', espnId: '745', name: 'Liga Profesional' },
  135: { slug: 'ita.1', espnId: '730', name: 'Serie A' },
  140: { slug: 'esp.1', espnId: '740', name: 'La Liga' },
  141: { slug: 'esp.2', espnId: '3921', name: 'Segunda División' },
  144: { slug: 'bel.1', espnId: '3901', name: 'Jupiler Pro League' },
  188: { slug: 'aus.1', espnId: '3906', name: 'A-League' },
  190: { slug: 'aus.w.1', espnId: '18992', name: 'A-League Women' },
  197: { slug: 'gre.1', espnId: '3955', name: 'Super League 1' },
  203: { slug: 'tur.1', espnId: '3946', name: 'Süper Lig' },
  239: { slug: 'col.1', espnId: '650', name: 'Primera A' },
  242: { slug: 'ecu.1', espnId: '660', name: 'Liga Pro' },
  252: { slug: 'par.1', espnId: '3934', name: 'Division Profesional' },
  262: { slug: 'mex.1', espnId: '760', name: 'Liga MX' },
  265: { slug: 'chi.1', espnId: '640', name: 'Primera División' },
  268: { slug: 'uru.1', espnId: '680', name: 'Primera División' },
  281: { slug: 'per.1', espnId: '670', name: 'Primera División' },
};

const ESPN_ID_TO_LEAGUE_ID: Record<string, number> = Object.entries(ESPN_LEAGUE_MAP).reduce(
  (acc, [leagueId, info]) => {
    acc[info.espnId] = Number(leagueId);
    return acc;
  },
  {} as Record<string, number>
);

function formatYearMonth(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${y}${m}`;
}

function getAdjacentYearMonth(baseDate: Date, monthOffset: number): string {
  const d = new Date(baseDate.getFullYear(), baseDate.getMonth() + monthOffset, 1);
  return formatYearMonth(d);
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 8000): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    clearTimeout(timer);
    return null;
  }
}

function parseHalftimeGoals(competition: any, homeTeamId: string, awayTeamId: string): { htHome: number; htAway: number } {
  let htHome = 0;
  let htAway = 0;
  const details: any[] = competition?.details || [];

  for (const item of details) {
    if (!item?.scoringPlay) continue;
    const clockVal: number | undefined = item.clock?.value;
    const displayClock: string = String(item.clock?.displayValue || '');
    const minuteNum = parseInt(displayClock, 10);

    // Primer tiempo: <= 45 minutos (incluye tiempo añadido 45'+X' cuyo parseInt es 45 y clock.value es 2700)
    const isFirstHalf =
      (typeof clockVal === 'number' && clockVal <= 2700) ||
      (!isNaN(minuteNum) && minuteNum <= 45);

    if (!isFirstHalf) continue;

    const scoringTeamId = String(item.team?.id || '');
    if (scoringTeamId === homeTeamId) htHome++;
    else if (scoringTeamId === awayTeamId) htAway++;
  }

  return { htHome, htAway };
}

function mapEspnStatus(statusObj: any): { short: string; elapsed: number } {
  const typeName: string = statusObj?.type?.name || '';
  const state: string = statusObj?.type?.state || '';
  const period: number = statusObj?.period || 0;
  const displayClock: string = String(statusObj?.displayClock || '');
  const clockSeconds: number = typeof statusObj?.clock === 'number' ? statusObj.clock : 0;

  let elapsed = parseInt(displayClock, 10);
  if (isNaN(elapsed)) {
    elapsed = clockSeconds > 0 ? Math.floor(clockSeconds / 60) : 0;
  }

  if (typeName === 'STATUS_HALFTIME') return { short: 'HT', elapsed: 45 };
  if (typeName === 'STATUS_FULL_TIME' || typeName === 'STATUS_FINAL_AET' || typeName === 'STATUS_FINAL_PEN' || state === 'post') {
    return { short: 'FT', elapsed: 90 };
  }
  if (state === 'in') {
    if (period === 1) return { short: '1H', elapsed };
    if (period === 2) return { short: '2H', elapsed };
    if (period > 2) return { short: 'ET', elapsed };
    return { short: 'LIVE', elapsed };
  }
  return { short: 'NS', elapsed: 0 };
}

function mapEspnEventToMatchData(event: any, leagueId: number, leagueName: string): MatchData | null {
  const comp = event?.competitions?.[0];
  if (!comp || !Array.isArray(comp.competitors)) return null;

  const home = comp.competitors.find((c: any) => c.homeAway === 'home');
  const away = comp.competitors.find((c: any) => c.homeAway === 'away');
  if (!home || !away) return null;

  const homeId = String(home.team?.id || '');
  const awayId = String(away.team?.id || '');
  const { short, elapsed } = mapEspnStatus(comp.status || event.status);
  const { htHome, htAway } = parseHalftimeGoals(comp, homeId, awayId);

  const goalsHome = parseInt(home.score, 10);
  const goalsAway = parseInt(away.score, 10);

  return {
    id: Number(event.id) || 0,
    homeTeam: home.team?.displayName || home.team?.name || 'Local',
    awayTeam: away.team?.displayName || away.team?.name || 'Visita',
    homeLogo: home.team?.logo || '',
    awayLogo: away.team?.logo || '',
    leagueId,
    leagueName,
    status: short,
    elapsed,
    receivedAt: Date.now(),
    round: event.season?.slug || '',
    date: event.date || '',
    goalsHome: isNaN(goalsHome) ? 0 : goalsHome,
    goalsAway: isNaN(goalsAway) ? 0 : goalsAway,
    halftimeHome: htHome,
    halftimeAway: htAway,
  };
}

export async function fetchEspnLiveMatches(leagueIds?: number[]): Promise<MatchData[]> {
  const data = await fetchJsonWithTimeout(`${ESPN_BASE}/all/scoreboard`, 8000);
  if (!data || !Array.isArray(data.events)) return [];

  const results: MatchData[] = [];
  const now = Date.now();

  for (const event of data.events) {
    const uidMatch = String(event.uid || '').match(/~l:(\d+)~/);
    if (!uidMatch) continue;

    const leagueId = ESPN_ID_TO_LEAGUE_ID[uidMatch[1]];
    if (!leagueId) continue;
    if (leagueIds && !leagueIds.includes(leagueId)) continue;

    const state = event?.competitions?.[0]?.status?.type?.state || event?.status?.type?.state;
    // Incluir partidos en juego y los finalizados recientemente hoy (para detectar transición a FT)
    const isLive = state === 'in';
    const isRecentFinished =
      state === 'post' &&
      event.date &&
      now - new Date(event.date).getTime() < 4 * 60 * 60 * 1000;

    if (!isLive && !isRecentFinished) continue;

    const mapping = ESPN_LEAGUE_MAP[leagueId];
    const mapped = mapEspnEventToMatchData(event, leagueId, mapping?.name || 'League');
    if (mapped) results.push(mapped);
  }

  return results;
}

export async function fetchEspnRecentMatches(leagueId: number): Promise<MatchData[]> {
  const mapping = ESPN_LEAGUE_MAP[leagueId];
  if (!mapping) return [];

  const now = new Date();
  const currentMonth = formatYearMonth(now);
  const prevMonth = getAdjacentYearMonth(now, -1);

  const [prevData, currData] = await Promise.all([
    fetchJsonWithTimeout(`${ESPN_BASE}/${mapping.slug}/scoreboard?dates=${prevMonth}`),
    fetchJsonWithTimeout(`${ESPN_BASE}/${mapping.slug}/scoreboard?dates=${currentMonth}`),
  ]);

  const rawEvents: any[] = [
    ...(prevData?.events || []),
    ...(currData?.events || []),
  ];

  const seen = new Set<string>();
  const finished: MatchData[] = [];

  for (const event of rawEvents) {
    const idKey = String(event?.id || '');
    if (!idKey || seen.has(idKey)) continue;
    seen.add(idKey);

    const statusType = event?.competitions?.[0]?.status?.type || event?.status?.type;
    if (!statusType?.completed && statusType?.state !== 'post') continue;

    const mapped = mapEspnEventToMatchData(event, leagueId, mapping.name);
    if (mapped) finished.push(mapped);
  }

  finished.sort((a, b) => new Date(a.date || 0).getTime() - new Date(b.date || 0).getTime());
  return finished;
}

export async function fetchEspnUpcomingMatches(leagueId: number, count = 10): Promise<any[]> {
  const mapping = ESPN_LEAGUE_MAP[leagueId];
  if (!mapping) return [];

  const now = new Date();
  const currentMonth = formatYearMonth(now);
  const nextMonth = getAdjacentYearMonth(now, 1);

  const [currData, nextData] = await Promise.all([
    fetchJsonWithTimeout(`${ESPN_BASE}/${mapping.slug}/scoreboard?dates=${currentMonth}`),
    fetchJsonWithTimeout(`${ESPN_BASE}/${mapping.slug}/scoreboard?dates=${nextMonth}`),
  ]);

  const rawEvents: any[] = [
    ...(currData?.events || []),
    ...(nextData?.events || []),
  ];

  const seen = new Set<string>();
  const upcoming: any[] = [];
  const cutoff = Date.now() - 15 * 60 * 1000;

  for (const event of rawEvents) {
    const idKey = String(event?.id || '');
    if (!idKey || seen.has(idKey)) continue;
    seen.add(idKey);

    const comp = event?.competitions?.[0];
    const statusType = comp?.status?.type || event?.status?.type;
    if (statusType?.state !== 'pre') continue;

    const eventTime = new Date(event.date || 0).getTime();
    if (isNaN(eventTime) || eventTime < cutoff) continue;

    const home = comp?.competitors?.find((c: any) => c.homeAway === 'home');
    const away = comp?.competitors?.find((c: any) => c.homeAway === 'away');
    if (!home || !away) continue;

    upcoming.push({
      id: Number(event.id) || 0,
      date: event.date,
      homeTeam: home.team?.displayName || home.team?.name || 'Local',
      awayTeam: away.team?.displayName || away.team?.name || 'Visita',
      homeLogo: home.team?.logo || '',
      awayLogo: away.team?.logo || '',
      leagueId,
      leagueName: mapping.name,
      status: 'NS',
      round: event.season?.slug || '',
    });
  }

  upcoming.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
  return upcoming.slice(0, count);
}
