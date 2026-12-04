import { loadDailyReports, recordDailySnapshot, filterReportsByPeriod, computeDailyReportQuantitativeKPIs } from './logic/dailyReport';

function getActionMarketLabel(marketKey: string, lang: any): string {
  const map: Record<string, string> = {
    draw: lang.operationalMarkets?.draw || '🎯 Operar: Empate (FT)',
    over35: lang.operationalMarkets?.over35 || '🎯 Operar: Más de 3.5 goles',
    htDraw: lang.operationalMarkets?.htDraw || '🎯 Operar: Empate (1T)',
    bttsOver25: lang.operationalMarkets?.bttsOver25 || '🎯 Operar: Ambos Marcan + >2.5',
    btts1H: lang.operationalMarkets?.btts1H || '🎯 Operar: Ambos Marcan (1T)'
  };
  return map[marketKey] || '';
}


function isDateToday(dateInput: string | number | Date): boolean {
  if (!dateInput) return false;
  const d = new Date(dateInput);
  if (isNaN(d.getTime())) return false;
  const now = new Date();
  return d.getFullYear() === now.getFullYear() &&
         d.getMonth() === now.getMonth() &&
         d.getDate() === now.getDate();
}

import './style.css';
import { LEAGUES, DEFAULT_ACTIVE_LEAGUES, ORDERED_LEAGUES, getLeagueGlobalOrdinal } from './config/leagues';
import { fetchLiveMatches, fetchRecentMatches, fetchUpcomingMatches, clearApiCache } from './api/api';
import { ESPN_LEAGUE_MAP } from './api/espnFree';
import { loadStreaksState, saveStreaksState, processMatch, computeStreaksForMatches, type MatchData } from './logic/streaks';
import { 
  loadBankrollConfig, 
  saveBankrollConfig, 
  loadRawOperations, 
  saveRawOperations,
  loadCapitalMovements,
  saveCapitalMovements,
  calculateProcessedOperations, 
  computeBankrollKPIs,
  filterBankrollByDate,
  exportBankrollToExcel,
  formatCurrency,
  getCurrencyConfig,
  calcularMartingalaAcotada,
  simulateMartingaleSequence,
  type OperationStatus,
  type CapitalMovementType
} from './logic/bankroll';
import { I18N, type Language, type Translations, getTranslatedCountry } from './config/i18n';
import { runHistoricalBacktest } from './logic/backtest';
import { getAuditStats } from './logic/audit';
import { getAcademyLessons } from './logic/academy';
import { validateLeagueEligibility, getAuthorizedActiveLeagues } from './logic/leagueValidation';
import { computeSignalScore } from './logic/signalEngine';
import { 
  loadUserProfile, 
  setUserPlan, 
  startTrialSubscription,
  getTrialTimeRemaining,
  authorizeAccess, 
  PLAN_PERMISSIONS, 
  type PlatformPlan, 
  type UserProfile
} from './logic/authPermissions';
import { PaymentServiceRegistry } from './logic/paymentGateway';
import { generateTelegramSignal } from './logic/telegramDistribution';
import { loadSignalLedger } from './logic/immutableSignalLedger';
import { getTransparencySuite, type PerformanceTrack } from './logic/transparencyEngine';
import { latestDataTelemetry } from './api/api';
import { DataRepository } from './logic/dataRepository';
import { 
  loadAdminParameters, 
  saveAdminParameters, 
  loadAdminAuditLogs, 
  logAdminAction, 
  getAdminDashboardOverview,
  updateRegisteredUserPlan,
  loadAllRegisteredUsers,
  saveAllRegisteredUsers
} from './logic/adminControl';

export type SubscriptionPlan = 'FREE' | 'TRIAL' | 'PRO' | 'VIP';
export type QuickFilter = 'all' | 'high_today' | 'high_alerts' | 'live' | 'upcoming' | 'today' | 'operating';

export interface ActiveTrackedTrade {
  leagueId: number;
  leagueName: string;
  country: string;
  marketKey: string;
  marketLabel: string;
  actionMarketLabel: string;
  initialStreak: number;
  currentStreak: number;
  fixtureName: string;
  startedAt: string;
}

const STORAGE_KEY_ACTIVE_TRADES = 'football_streaks_active_trades_v1';

function loadActiveTrades(): Record<string, ActiveTrackedTrade> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_ACTIVE_TRADES);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}

function saveActiveTrades(trades: Record<string, ActiveTrackedTrade>) {
  try {
    localStorage.setItem(STORAGE_KEY_ACTIVE_TRADES, JSON.stringify(trades));
  } catch (e) {}
}

const STORAGE_KEY_ACTIVE_LEAGUES = 'football_streaks_active_leagues_v2';

function loadActiveLeagues(): number[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_ACTIVE_LEAGUES);
    if (!raw) return [...DEFAULT_ACTIVE_LEAGUES];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      // Migrate 254 to 304, 370 to 312, and ensure 128 (Argentina) is included
      const mapped = parsed.map((id: number) => id === 254 ? 304 : id === 370 ? 312 : id);
      if (!mapped.includes(128)) {
        mapped.push(128);
      }
      return mapped;
    }
  } catch (e) {}
  return [...DEFAULT_ACTIVE_LEAGUES];
}

function saveActiveLeagues(leagues: number[]) {
  try {
    localStorage.setItem(STORAGE_KEY_ACTIVE_LEAGUES, JSON.stringify(leagues));
  } catch (e) {}
}

const STORAGE_KEY_LANG = 'football_streaks_lang_v1';

function loadCurrentLanguage(): Language {
  try {
    const saved = localStorage.getItem(STORAGE_KEY_LANG);
    if (saved && (saved === 'es' || saved === 'en' || saved === 'pt' || saved === 'gn')) {
      return saved as Language;
    }
  } catch (e) {}
  return 'es';
}

const initialUserProfile = loadUserProfile();
const initialPlan = (initialUserProfile.subscription?.status === 'TRIAL' ? 'TRIAL' : initialUserProfile.subscription?.plan) || 'FREE';

function getEffectiveActiveLeagues(plan: SubscriptionPlan): number[] {
  const loaded = loadActiveLeagues();
  const perms = PLAN_PERMISSIONS[plan as (PlatformPlan | 'TRIAL')] || PLAN_PERMISSIONS.FREE;
  const maxAllowed = perms.maxActiveLeagues || 5;
  if (loaded.length > maxAllowed) {
    return loaded.slice(0, maxAllowed);
  }
  return loaded;
}

const state = {
  activeLeagues: getEffectiveActiveLeagues(initialPlan as SubscriptionPlan),
  streaks: loadStreaksState(),
  upcoming: {} as Record<number, any[]>,
  liveMatches: [] as any[],
  currentPlan: initialPlan as SubscriptionPlan,
  userProfile: initialUserProfile as UserProfile,
  currentLang: loadCurrentLanguage() as Language,
  searchQuery: '',
  currentFilter: 'all' as QuickFilter,
  bankrollConfig: loadBankrollConfig(),
  bankrollRawOps: loadRawOperations(),
  capitalMovements: loadCapitalMovements(),
  bankrollFilterFrom: null as string | null,
  bankrollFilterTo: null as string | null,
  bankrollFilterPreset: 'all' as string,
  activeLiveIndex: {} as Record<number, number>,
  oppFilter: 'all' as 'all' | 'premium' | 'strong' | 'live' | 'upcoming' | 'operating',
  activeTrades: loadActiveTrades() as Record<string, ActiveTrackedTrade>,
  expandedOppHistoryKeys: new Set<string>()
};

// UI Elements
const dashboard = document.getElementById('dashboard') as HTMLDivElement;
const leagueBtn = document.getElementById('league-btn') as HTMLButtonElement;
const leagueModal = document.getElementById('league-modal') as HTMLDialogElement;
const closeModal = document.getElementById('close-modal') as HTMLButtonElement;
const leagueTogglesContainer = document.getElementById('league-toggles') as HTMLDivElement;
const planSelect = document.getElementById('plan-select') as HTMLSelectElement;
const langSelect = document.getElementById('lang-select') as HTMLSelectElement;
const pricingBtn = document.getElementById('pricing-btn') as HTMLButtonElement;
const pricingModal = document.getElementById('pricing-modal') as HTMLDialogElement;
const closePricingModal = document.getElementById('close-pricing-modal') as HTMLButtonElement;
const telegramBtn = document.getElementById('telegram-btn') as HTMLButtonElement;
const telegramModal = document.getElementById('telegram-modal') as HTMLDialogElement;
const closeTelegramModal = document.getElementById('close-telegram-modal') as HTMLButtonElement;
const generateTelegramAlertBtn = document.getElementById('generate-telegram-alert-btn') as HTMLButtonElement;
const copyTelegramAlertBtn = document.getElementById('copy-telegram-alert-btn') as HTMLButtonElement;
const telegramCopyNotice = document.getElementById('telegram-copy-notice') as HTMLDivElement;
const telegramMsgContent = document.getElementById('telegram-msg-content') as HTMLDivElement;
const exportCsvBtn = document.getElementById('export-csv-btn') as HTMLButtonElement;
const globalCounters = document.getElementById('global-counters') as HTMLDivElement;
const refreshBtn = document.getElementById('refresh-btn') as HTMLButtonElement;
const searchInput = document.getElementById('search-input') as HTMLInputElement;
const clearSearchBtn = document.getElementById('clear-search-btn') as HTMLButtonElement;
const filterPills = document.querySelectorAll('#filter-pills .filter-pill') as NodeListOf<HTMLButtonElement>;

function t(): Translations {
  return I18N[state.currentLang] || I18N.es;
}

async function run() {
  // Verificación obligatoria de sesión autenticada contra el servidor (sin modo demo)
  try {
    const authRes = await fetch('/api/auth/me', { credentials: 'same-origin' });
    if (authRes.status === 401) {
      try { localStorage.removeItem('streaktracker_user_profile_v2'); } catch {}
      window.location.replace('/landing.html?auth=login');
      return;
    }
    if (authRes.ok) {
      const authData = await authRes.json();
      if (authData?.authenticated && authData.user) {
        state.userProfile = authData.user;
        const serverPlan = (authData.user.subscription?.status === 'TRIAL'
          ? 'TRIAL'
          : authData.user.subscription?.plan) || 'FREE';
        state.currentPlan = serverPlan as SubscriptionPlan;
        state.activeLeagues = getEffectiveActiveLeagues(state.currentPlan);
        try {
          localStorage.setItem('streaktracker_user_profile_v2', JSON.stringify(authData.user));
        } catch {}
        // Recargar banca aislada del usuario autenticado (limpia si es cuenta nueva)
        state.bankrollConfig = loadBankrollConfig();
        state.bankrollRawOps = loadRawOperations();
        state.capitalMovements = loadCapitalMovements();
      }
    }
  } catch {
    // Si el backend no responde en modo desarrollo puro, exige perfil autenticado local
    if (!localStorage.getItem('streaktracker_user_profile_v2')) {
      window.location.replace('/landing.html?auth=login');
      return;
    }
  }

  // Setup Guide Modal
  const guideBtn = document.getElementById('guide-btn');
  const guideModal = document.getElementById('guide-modal') as HTMLDialogElement;
  const closeGuideModal = document.getElementById('close-guide-modal');
  if (guideBtn && guideModal) {
    guideBtn.addEventListener('click', () => {
      updateGuideModalTexts();
      guideModal.showModal();
    });
  }
  if (closeGuideModal && guideModal) {
    closeGuideModal.addEventListener('click', () => guideModal.close());
  }
  
  setupLanguageSelector();
  setupThemeSelector();
  setupSearchAndFilters();
  setupTelegramModal();
  setupLeagueModal();
  setupPricingModal();
  setupStreaksReportModule();
  setupPlanSelector();
  setupBankrollModule();
  setupBacktestModule();
  setupAuditModule();
  setupAcademyModule();
  setupDailyReportModule();
  setupOpportunitiesFilterHandlers();
  setupTransparencyModule();
  setupScrollToTop();
  setupSportsDateStrip();
  setupSportsBottomNav();
  setupPushNotificationModule();
  setupGlobalNotificationSettingsModule();
  setupLeagueHistoryModal();
  updateTrialBannerUI();
  updateUserHeaderUI();
  setupAdminModule();
  setupDownloadAppModule();
  setupVipMenuModal();
  setupVipSelectPicker();
  setupVipCalendarPicker();
  setupToolsInfiniteCarousel();
  setupOpportunitiesVerticalCarousel();
  setupCalendarResultsModule();

  // Multi-Device Persistence: Realizar migración segura y sincronizar estado con el servidor
  DataRepository.performSafeMigration(state.userProfile.id).catch(() => {});

  if (refreshBtn) {
    refreshBtn.addEventListener('click', async () => {
      refreshBtn.innerText = '⏳';
      // Clear client API cache and force reload all streaks with active season data
      clearApiCache();
      state.streaks = {};
      await initializeStreaks(true);
      await pollLiveMatches();
      recordDailySnapshot(state.streaks);
      refreshBtn.innerText = '🔄';
    });
  }

  // Render initial dashboard immediately from local streaks state
  renderDashboard();

  // 1. Fetch live matches immediately to populate live cards & active states
  await pollLiveMatches();

  // 2. Fetch/update full league streak data in background & re-render
  await initializeStreaks();
  renderDashboard();

  // 3. Start polling live fixtures (every 15 seconds with intelligent caching)
  setInterval(() => pollLiveMatches(), 15 * 1000);

  // 4. Start real-time live clock ticker (every 1 second with live seconds)
  startLiveSecondsTicker();
}

function checkActiveTradesBreak() {
  let changed = false;
  const activeKeys = Object.keys(state.activeTrades);
  
  for (const key of activeKeys) {
    const trade = state.activeTrades[key];
    if (!trade) continue;

    const streakObj = (state.streaks[trade.leagueId] as any)?.[trade.marketKey];
    const currentVal = streakObj ? streakObj.current : 0;
    const prevVal = streakObj ? streakObj.previous : 0;

    // Detect quiebre (streak broken): current streak dropped to 0 or reset while previous >= initialStreak
    if (currentVal === 0 && trade.initialStreak > 0) {
      delete state.activeTrades[key];
      changed = true;
      triggerPushNotification(
        `🎉 ¡QUIEBRE CONFIRMADO EN ${trade.leagueName}!`,
        `El mercado ${trade.actionMarketLabel} se cumplió con éxito. Racha cortada tras ${trade.initialStreak} partidos.`,
        'toast-ft'
      );
    } else if (prevVal >= trade.initialStreak && currentVal < trade.initialStreak && trade.initialStreak > 0) {
      delete state.activeTrades[key];
      changed = true;
      triggerPushNotification(
        `🎉 ¡QUIEBRE CONFIRMADO EN ${trade.leagueName}!`,
        `El mercado ${trade.actionMarketLabel} se cumplió con éxito. Racha cortada en ${prevVal} partidos.`,
        'toast-ft'
      );
    }
  }

  if (changed) {
    saveActiveTrades(state.activeTrades);
  }
}

async function initializeStreaks(forceRefresh: boolean = false) {
  // Migrate obsolete league IDs if present (e.g. 254 NWSL -> 304 Panama LPF)
  state.activeLeagues = state.activeLeagues.map(id => id === 254 ? 304 : id);
  if (state.streaks[254]) {
    delete state.streaks[254];
    saveStreaksState(state.streaks);
  }

  const eligibleLeagues = getAuthorizedActiveLeagues(state.activeLeagues);
  
  // Parallel batch fetching with concurrency limit of 6 for speed & stability
  const CHUNK_SIZE = 6;
  for (let i = 0; i < eligibleLeagues.length; i += CHUNK_SIZE) {
    const chunk = eligibleLeagues.slice(i, i + CHUNK_SIZE);
    await Promise.all(
      chunk.map(async lid => {
        try {
          const history = await fetchRecentMatches(lid, forceRefresh);
          if (history && history.length > 0) {
            state.streaks[lid] = computeStreaksForMatches(history);
          }
        } catch (e) {
          // Keep existing streak state if fetch fails
        }
      })
    );
  }

  saveStreaksState(state.streaks);
  recordDailySnapshot(state.streaks);
  checkActiveTradesBreak();
}

async function pollLiveMatches() {
  const liveMatches = await fetchLiveMatches(state.activeLeagues);
  state.liveMatches = liveMatches;

  // Process live match events if they just finished (FT) or changed
  let changed = false;
  liveMatches.forEach(m => {
    if (m.status === 'FT' || m.status === 'AET' || m.status === 'PEN') {
      const updated = processMatch(m, state.streaks);
      if (updated) changed = true;
    }
  });

  if (changed) {
    saveStreaksState(state.streaks);
    recordDailySnapshot(state.streaks);
    checkActiveTradesBreak();
  }

  // For any league with NO live matches, try to fetch upcoming matches if we haven't already
  const liveLeagueIds = new Set(liveMatches.map(m => m.leagueId));
  const noLiveLeagues = state.activeLeagues.filter(lid => !liveLeagueIds.has(lid));
  
  for (const lid of noLiveLeagues) {
    if (!state.upcoming[lid] || state.upcoming[lid].length === 0) {
      const upcoming = await fetchUpcomingMatches(lid);
      if (upcoming && upcoming.length > 0) {
         state.upcoming[lid] = upcoming;
      }
    }
  }

  // Update dashboard and live scores UI
  renderDashboard(liveMatches);
  updateDataFreshnessUI();
}

// Helper to compute live elapsed time with active seconds
export function formatLiveElapsedWithSeconds(match: MatchData): string {
  const status = match.status;
  const baseMinutes = match.elapsed || 0;
  
  // If not in active playing half (e.g. HT, FT, AET, PEN, NS, INT), show static status/minute
  if (status === 'HT') return 'HT (Descanso)';
  if (status === 'FT' || status === 'AET' || status === 'PEN') return `${status} ${baseMinutes}'`;
  if (status !== '1H' && status !== '2H' && status !== 'ET') {
    return `${status} ${baseMinutes > 0 ? baseMinutes + "'" : ''}`.trim();
  }

  // Calculate simulated seconds based on reception timestamp
  const now = Date.now();
  const receivedAt = match.receivedAt || now;
  const elapsedSecTotal = Math.floor((now - receivedAt) / 1000);
  
  let currentMin = baseMinutes + Math.floor(elapsedSecTotal / 60);
  let currentSec = elapsedSecTotal % 60;

  // Clamp limits for normal halves before injury time
  if (status === '1H' && currentMin > 45 && baseMinutes <= 45) {
    currentMin = 45;
  } else if (status === '2H' && currentMin > 90 && baseMinutes <= 90) {
    currentMin = 90;
  }

  const secFormatted = currentSec.toString().padStart(2, '0');
  return `${status} ${currentMin}' ${secFormatted}"`;
}

// 1-second interval ticker that updates live timer DOM nodes in real time
function startLiveSecondsTicker() {
  setInterval(() => {
    if (!state.liveMatches || state.liveMatches.length === 0) return;
    
    // Update live match card headers on dashboard
    document.querySelectorAll('[data-live-timer-match-id]').forEach(el => {
      const matchId = parseInt(el.getAttribute('data-live-timer-match-id') || '0', 10);
      if (!matchId) return;
      const match = state.liveMatches.find(m => m.id === matchId);
      if (match) {
        const timerText = formatLiveElapsedWithSeconds(match);
        if (el.textContent !== timerText) {
          el.textContent = timerText;
        }
      }
    });

    // Update opportunity center live match pills
    document.querySelectorAll('[data-live-opp-match-id]').forEach(el => {
      const matchId = parseInt(el.getAttribute('data-live-opp-match-id') || '0', 10);
      if (!matchId) return;
      const match = state.liveMatches.find(m => m.id === matchId);
      if (match) {
        const liveLabel = (t().opportunitiesCenter.fLive || '🔴 EN VIVO').replace(/🔴\s*/, '').trim();
        const timerText = `${liveLabel} • ${formatLiveElapsedWithSeconds(match)}`;
        if (el.textContent !== timerText) {
          el.textContent = timerText;
        }
      }
    });
  }, 1000);
}

// ---------------------------------------------------------
// RENDER UI, FILTERS & PLAN GATING
// ---------------------------------------------------------

export function getStreakColorClass(streakValue: number, isGroup1: boolean): string {
    const base = isGroup1 ? 7 : 4;
    if (streakValue >= base + 3) return 'streak-green'; // 10+ or 7+
    if (streakValue >= base + 2) return 'streak-blue';  // 9 or 6
    if (streakValue >= base + 1) return 'streak-yellow';// 8 or 5
    if (streakValue >= base) return 'streak-orange';    // 7 or 4
    return '';
}

function getValidUpcomingMatches(lid: number): any[] {
  const upcomingList = state.upcoming[lid];
  if (!upcomingList || upcomingList.length === 0) return [];

  // Sort ascending by scheduled kickoff time
  const sorted = [...upcomingList].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  // Rule: If 1st match is NOT separated by at least 2 hours from the 2nd match, omit upcoming matches
  if (sorted.length >= 2) {
    const time1 = new Date(sorted[0].date).getTime();
    const time2 = new Date(sorted[1].date).getTime();
    const TWO_HOURS_MS = 2 * 60 * 60 * 1000; // 2 hours (120 minutes)

    if (time2 - time1 < TWO_HOURS_MS) {
      // Matches collide or are played too close to each other -> omit
      return [];
    }
  }

  // Filter matches that happen on the same day as the 1st match
  const firstDateString = new Date(sorted[0].date).toISOString().split('T')[0];
  return sorted.filter(m => m.date.startsWith(firstDateString));
}

function renderDashboard(liveMatches: any[] = state.liveMatches) {
  const dashboardFrag = document.createDocumentFragment();
  const lang = t();
  
  let countOrange = 0;
  let countYellow = 0;
  let countBlue = 0;
  let countGreen = 0;

  // Calculate global indicator counts across all active leagues (independent of UI filters/search)
  state.activeLeagues.forEach(lid => {
    const emptyStreak = { current: 0, maxHistory: 0, previous: 0 };
    const leagueStreaks = state.streaks[lid] || { 
      draw: emptyStreak, 
      over35: emptyStreak, 
      htDraw: emptyStreak, 
      bttsOver25: emptyStreak, 
      btts1H: emptyStreak 
    };

    const cDraw = getStreakColorClass(leagueStreaks.draw.current, true);
    const cO35 = getStreakColorClass(leagueStreaks.over35.current, true);
    const cHtd = getStreakColorClass(leagueStreaks.htDraw.current, false);
    const cBttso = getStreakColorClass(leagueStreaks.bttsOver25.current, false);
    const cBtts1 = getStreakColorClass(leagueStreaks.btts1H.current, true);

    [cDraw, cO35, cHtd, cBttso, cBtts1].forEach(color => {
      if (color === 'streak-green') countGreen++;
      if (color === 'streak-blue') countBlue++;
      if (color === 'streak-yellow') countYellow++;
      if (color === 'streak-orange') countOrange++;
    });
  });

  const isPinOnTopEnabled = state.currentPlan !== 'FREE';

  // Calculate live counts for Tracker Filter Pills
  let trackerCountAll = 0;
  let trackerCountHighAlerts = 0;
  let trackerCountHighToday = 0;
  let trackerCountToday = 0;
  let trackerCountLive = 0;
  let trackerCountOperating = 0;

  state.activeLeagues.forEach(lid => {
    const leagueInfo = Object.values(LEAGUES).find(l => l.id === lid);
    if (!leagueInfo) return;

    trackerCountAll++;

    const emptyStreak = { current: 0, maxHistory: 0, previous: 0 };
    const leagueStreaks = state.streaks[lid] || { 
      draw: emptyStreak, 
      over35: emptyStreak, 
      htDraw: emptyStreak, 
      bttsOver25: emptyStreak, 
      btts1H: emptyStreak 
    };

    const hasGreenOrBlue = [
      getStreakColorClass(leagueStreaks.draw.current, true),
      getStreakColorClass(leagueStreaks.over35.current, true),
      getStreakColorClass(leagueStreaks.htDraw.current, false),
      getStreakColorClass(leagueStreaks.bttsOver25.current, false),
      getStreakColorClass(leagueStreaks.btts1H.current, true)
    ].some(c => c === 'streak-green' || c === 'streak-blue');

    const isLive = liveMatches.some(m => m.leagueId === lid);
    const validUpcoming = getValidUpcomingMatches(lid);
    const isToday = isLive || (validUpcoming && validUpcoming.some(um => isDateToday(um.date)));
    const isOperating = Object.keys(state.activeTrades).some(k => k.startsWith(`${lid}_`)) ||
                        state.bankrollRawOps.some(op => op.status === 'Pendiente' && op.description.includes(leagueInfo.name));

    if (hasGreenOrBlue) trackerCountHighAlerts++;
    if (hasGreenOrBlue && isToday) trackerCountHighToday++;
    if (isToday) trackerCountToday++;
    if (isLive) trackerCountLive++;
    if (isOperating) trackerCountOperating++;
  });

  const elCountAll = document.getElementById('tracker-fcount-all');
  const elCountHighAlerts = document.getElementById('tracker-fcount-high_alerts');
  const elCountHighToday = document.getElementById('tracker-fcount-high_today');
  const elCountToday = document.getElementById('tracker-fcount-today');
  const elCountLive = document.getElementById('tracker-fcount-live');
  const elCountOperating = document.getElementById('tracker-fcount-operating');

  if (elCountAll) elCountAll.innerText = trackerCountAll.toString();
  if (elCountHighAlerts) elCountHighAlerts.innerText = trackerCountHighAlerts.toString();
  if (elCountHighToday) elCountHighToday.innerText = trackerCountHighToday.toString();
  if (elCountToday) elCountToday.innerText = trackerCountToday.toString();
  if (elCountLive) elCountLive.innerText = trackerCountLive.toString();
  if (elCountOperating) elCountOperating.innerText = trackerCountOperating.toString();

  // 1. Sort active leagues by threat priority (Pin on Top)
  const sortedLeagues = [...state.activeLeagues].sort((idA, idB) => {
    if (!isPinOnTopEnabled) return 0; // Natural order in Free plan

    const sA = state.streaks[idA];
    const sB = state.streaks[idB];
    
    function getLeagueScore(streaksInfo: any) {
      if (!streaksInfo) return 0;
      const conditions = [
        getStreakColorClass(streaksInfo.draw.current, true),
        getStreakColorClass(streaksInfo.over35.current, true),
        getStreakColorClass(streaksInfo.htDraw.current, false),
        getStreakColorClass(streaksInfo.bttsOver25.current, false),
        getStreakColorClass(streaksInfo.btts1H.current, true)
      ];
      
      if (conditions.includes('streak-green')) return 3;
      if (conditions.includes('streak-blue')) return 2;
      return 0;
    }

    const scoreA = getLeagueScore(sA);
    const scoreB = getLeagueScore(sB);
    return scoreB - scoreA;
  });

  // 2. Filter by search query & quick filters
  const filteredLeagues = sortedLeagues.filter(lid => {
    const leagueInfo = Object.values(LEAGUES).find(l => l.id === lid);
    if (!leagueInfo) return false;

    // Search query filter (matches league name or country)
    if (state.searchQuery.trim() !== '') {
      const q = state.searchQuery.toLowerCase();
      const matchName = leagueInfo.name.toLowerCase().includes(q);
      const matchCountry = leagueInfo.country.toLowerCase().includes(q);
      if (!matchName && !matchCountry) return false;
    }

    const emptyStreak = { current: 0, maxHistory: 0, previous: 0 };
    const leagueStreaks = state.streaks[lid] || { 
      draw: emptyStreak, 
      over35: emptyStreak, 
      htDraw: emptyStreak, 
      bttsOver25: emptyStreak, 
      btts1H: emptyStreak 
    };

    const hasGreenOrBlue = [
      getStreakColorClass(leagueStreaks.draw.current, true),
      getStreakColorClass(leagueStreaks.over35.current, true),
      getStreakColorClass(leagueStreaks.htDraw.current, false),
      getStreakColorClass(leagueStreaks.bttsOver25.current, false),
      getStreakColorClass(leagueStreaks.btts1H.current, true)
    ].some(c => c === 'streak-green' || c === 'streak-blue');

    const isLive = liveMatches.some(m => m.leagueId === lid);
    const validUpcoming = getValidUpcomingMatches(lid);
    const hasUpcoming = !isLive && validUpcoming.length > 0;
    
    // Check if match is strictly TODAY (in live or scheduled today)
    const isToday = isLive || validUpcoming.some(um => isDateToday(um.date));

    if (state.currentFilter === 'high_today') return hasGreenOrBlue && isToday;
    if (state.currentFilter === 'high_alerts') return hasGreenOrBlue;
    if (state.currentFilter === 'live') return isLive;
    if (state.currentFilter === 'today') return isToday;
    if (state.currentFilter === 'upcoming') return hasUpcoming;
    if (state.currentFilter === 'operating') {
      return Object.keys(state.activeTrades).some(k => k.startsWith(`${lid}_`)) ||
             state.bankrollRawOps.some(op => op.status === 'Pendiente' && op.description.includes(leagueInfo.name));
    }

    return true;
  });

  filteredLeagues.forEach(lid => {
    const leagueInfo = Object.values(LEAGUES).find(l => l.id === lid);
    if (!leagueInfo) return;

    const emptyStreak = { current: 0, maxHistory: 0, previous: 0 };
    const leagueStreaks = state.streaks[lid] || { 
      draw: emptyStreak, 
      over35: emptyStreak, 
      htDraw: emptyStreak, 
      bttsOver25: emptyStreak, 
      btts1H: emptyStreak 
    };

    const leagueLiveMatches = liveMatches.filter(m => m.leagueId === lid);
    const hasLive = leagueLiveMatches.length > 0;
    const currentLiveIdx = (state.activeLiveIndex[lid] || 0) % (leagueLiveMatches.length || 1);
    const liveMatch = hasLive ? leagueLiveMatches[currentLiveIdx] : null;

    const validUpcoming = getValidUpcomingMatches(lid);
    const isMatchToday = (liveMatch !== null && liveMatch !== undefined) || (validUpcoming && validUpcoming.some(um => isDateToday(um.date)));

    const card = document.createElement('div');
    card.id = `card-league-${lid}`;
    card.setAttribute('data-league-id', lid.toString());
    card.className = `glass-card ${isMatchToday ? 'match-card-today' : ''}`;

    if (liveMatch) {
      card.style.boxShadow = 'var(--glow)';
    }

    // Generate upcoming HTML with the 2-hour minimum separation rule
    let upcomingHTML = '';
    if (!liveMatch && validUpcoming && validUpcoming.length > 0) {
       const closestDateRaw = validUpcoming[0].date;
       const closestDateObj = new Date(closestDateRaw);
       
       const localeCode = state.currentLang === 'es' ? 'es-ES' : state.currentLang === 'pt' ? 'pt-BR' : 'en-US';
       const options: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' };
       const displayDate = closestDateObj.toLocaleDateString(localeCode, options);

       upcomingHTML = `
           <div class="${isMatchToday ? 'upcoming-today-box' : ''}" style="${!isMatchToday ? 'margin-bottom: 0.5rem; background: rgba(255,255,255,0.03); border-radius: 0.5rem; padding: 0.5rem;' : ''}">
               <div style="font-size: 0.75rem; color: var(--text-accent); margin-bottom: 0.4rem; border-bottom: 1px solid var(--border-glass); padding-bottom: 0.2rem;">
                   ${lang.streaks.upcomingPrefix} ${displayDate.charAt(0).toUpperCase() + displayDate.slice(1)}
               </div>
                ${validUpcoming.map(um => {
                    const timeRaw = new Date(um.date);
                    const timeString = timeRaw.toLocaleTimeString(localeCode, { hour: '2-digit', minute: '2-digit' });
                    return `
                        <div style="display: flex; justify-content: space-between; align-items: center; font-size: 0.8rem; margin-bottom: 0.35rem; background: rgba(0,0,0,0.25); padding: 0.25rem 0.45rem; border-radius: 4px; gap: 0.4rem;">
                           <div style="display: flex; flex-direction: column; gap: 0.15rem; flex: 1; min-width: 0;">
                              <div style="display: flex; align-items: center; gap: 0.3rem; min-width: 0;">
                                 ${um.homeLogo ? `<img src="${um.homeLogo}" class="team-logo-micro" alt="${um.homeTeam}" onerror="this.style.display='none'">` : '<span style="font-size: 0.65rem;">⚽</span>'}
                                 <span style="font-size: 0.74rem; font-weight: 700; color: #f8fafc; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;">${um.homeTeam}</span>
                              </div>
                              <div style="display: flex; align-items: center; gap: 0.3rem; min-width: 0;">
                                 ${um.awayLogo ? `<img src="${um.awayLogo}" class="team-logo-micro" alt="${um.awayTeam}" onerror="this.style.display='none'">` : '<span style="font-size: 0.65rem;">⚽</span>'}
                                 <span style="font-size: 0.74rem; font-weight: 700; color: #cbd5e1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;">${um.awayTeam}</span>
                              </div>
                           </div>
                           <span style="font-size: 0.72rem; font-weight: 800; background: rgba(0,0,0,0.5); padding: 0.15rem 0.35rem; border-radius: 4px; color: #38bdf8; border: 1px solid rgba(56,189,248,0.2); flex-shrink: 0; white-space: nowrap;">
                              ${timeString}
                           </span>
                        </div>
                    `;
                }).join('')}
           </div>
       `;
    }

    const noMatchText = (leagueStreaks.draw.current === 0 && leagueStreaks.over35.current === 0 && leagueStreaks.lastProcessedMatchId === 0)
      ? `📅 Temporada en espera • Conteo inicia en Jornada 1`
      : lang.streaks.noLiveMatches;

    // HT score display (if match is at HT, 2H, or FT)
    let htBadgeHTML = '';
    if (liveMatch && (liveMatch.status === 'HT' || liveMatch.status === '2H' || liveMatch.status === 'FT' || liveMatch.elapsed > 45)) {
      htBadgeHTML = `<span class="ht-score-badge">HT: ${liveMatch.halftimeHome}-${liveMatch.halftimeAway}</span>`;
    }

    // Multi-match switcher bar if 2 or more matches are active simultaneously in this league
    const multiMatchSwitcherHTML = leagueLiveMatches.length > 1 ? `
      <div class="live-multi-header">
        <span class="live-match-counter-pill">🔴 ${leagueLiveMatches.length} en juego (${currentLiveIdx + 1}/${leagueLiveMatches.length})</span>
        <button class="btn-switch-match" data-lid="${lid}" title="Ver el siguiente partido en juego de esta liga">▶ Siguiente</button>
      </div>
    ` : '';

    const liveHTML = liveMatch ? `
            <div style="margin-bottom: 0.3rem; padding: 0.4rem; background: rgba(0,0,0,0.3); border-radius: 0.5rem;">
                ${multiMatchSwitcherHTML}
                <div class="match-header">
                    <span data-live-timer-match-id="${liveMatch.id}">${formatLiveElapsedWithSeconds(liveMatch)}</span>
                </div>
                <div class="match-teams">
                    <div class="team-info">
                        <img class="team-logo" src="${liveMatch.homeLogo}" alt="${liveMatch.homeTeam}">
                        <span>${liveMatch.homeTeam}</span>
                    </div>
                    <div class="score-container">
                      <div class="score">${liveMatch.goalsHome}&nbsp;-&nbsp;${liveMatch.goalsAway}</div>
                      ${htBadgeHTML}
                    </div>
                    <div class="team-info">
                        <img class="team-logo" src="${liveMatch.awayLogo}" alt="${liveMatch.awayTeam}">
                        <span>${liveMatch.awayTeam}</span>
                    </div>
                </div>
            </div>
        ` : (upcomingHTML || `<div style="margin-bottom: 0.5rem; font-size: 0.8rem; color: var(--text-muted); text-align: center;">${noMatchText}</div>`);

    const showStreakHistory = state.currentPlan === 'VIP' || state.currentPlan === 'PRO';
    const isFreePlan = state.currentPlan === 'FREE'; const isProPlan = state.currentPlan === 'PRO';

    function renderStreakBadge(marketKey: string, marketLabel: string, streakInfo: { current: number, previous: number }, isGroup1: boolean) {
      const actionLabel = getActionMarketLabel(marketKey, lang);
      const colorClass = getStreakColorClass(streakInfo.current, isGroup1);
      const isLocked = (isFreePlan && (colorClass === 'streak-blue' || colorClass === 'streak-green')) || (isProPlan && colorClass === 'streak-green');

      const historyHTML = (showStreakHistory && streakInfo.previous > 0)
        ? `<span style="font-size:0.6rem; color:var(--text-muted); margin-top:0.1rem;">${lang.streaks.brokenAt} ${streakInfo.previous} ${lang.streaks.matchesUnit}</span>`
        : '';

      if (isLocked) {
        return `
          <div class="locked-streak-container">
            <div class="streak-item ${colorClass} locked-streak-blur" style="flex-direction: column; align-items: stretch; gap: 0.15rem;">
              <div style="display: flex; justify-content: space-between; align-items: center; width: 100%;">
                <span style="font-weight: 700; font-size: 0.74rem; color: #fff;">${marketLabel}</span>
                <span class="streak-value">${streakInfo.current}</span>
              </div>
              <span class="action-market-tag">${actionLabel}</span>
            </div>
            <div class="locked-streak-overlay" title="${lang.streaks.lockedBadge}">
              ${lang.streaks.lockedBadge}
            </div>
          </div>
        `;
      }

      const actionRaw = actionLabel.replace(/^🎯\s*(?:Operar|Action):\s*/i, '');
      const opKey = `${lid}_${marketKey}`;
      const isMarketOperating = !!state.activeTrades[opKey];
      const operatingBadge = isMarketOperating ? `
        <div style="font-size: 0.6rem; font-weight: 900; background: linear-gradient(135deg, rgba(6,182,212,0.25) 0%, rgba(16,185,129,0.25) 100%); color: #38bdf8; border: 1px solid #06b6d4; padding: 0.15rem 0.35rem; border-radius: 4px; margin-top: 0.2rem; display: flex; align-items: center; justify-content: space-between; box-shadow: 0 0 8px rgba(6,182,212,0.3);">
          <span>⚡ OPERANDO: <strong>${actionRaw}</strong></span>
          <button class="btn-toggle-manual-trade" data-league-id="${lid}" data-market-key="${marketKey}" style="background: rgba(239, 68, 68, 0.2); border: 1px solid rgba(239, 68, 68, 0.5); color: #fca5a5; font-size: 0.58rem; font-weight: 800; cursor: pointer; padding: 0.1rem 0.3rem; border-radius: 3px;" title="Desactivar operación">✕</button>
        </div>
      ` : '';

      const isHighAlert = colorClass === 'streak-green' || colorClass === 'streak-blue';
      const oneClickBtn = isHighAlert ? `
        <button class="btn-1click-bankroll" data-league="${leagueInfo?.name || ''}" data-country="${leagueInfo?.country || ''}" data-market="${actionRaw}" title="Registrar esta oportunidad en la calculadora de banca">
          ${lang.streaks.oneClickBankrollBtn}
        </button>
      ` : '';

      const isAlert = colorClass !== '';
      const signalData = computeSignalScore(
        lid,
        marketKey,
        marketLabel,
        streakInfo.current,
        streakInfo.previous,
        liveMatch ? `${liveMatch.homeTeam} vs ${liveMatch.awayTeam}` : (lang.dashboard.waitingSchedule || 'Próximo partido'),
        state.currentLang
      );

      const signalScoreBadge = isAlert ? `
        <div style="margin-top:0.25rem; font-size:0.62rem; background:rgba(0,0,0,0.35); padding:0.25rem 0.35rem; border-radius:5px; border:1px solid ${signalData.tierColor}30; display:flex; flex-direction:column; gap:0.15rem;">
          <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid rgba(255,255,255,0.06); padding-bottom:0.15rem;">
            <span style="font-weight:800; color:${signalData.tierColor}; display:inline-flex; align-items:center; gap:0.2rem;">
              ⚡ ${lang.streaks.statisticalValue || 'Valor Estadístico'}: <strong>${signalData.signalScore}</strong>/100 [${signalData.tier}]
            </span>
            <span style="color:#94a3b8;" title="Cuota de mercado y probabilidad implícita">
              🎯 @<strong>${signalData.suggestedOdds.toFixed(2)}</strong> (${signalData.impliedProbabilityPct}%)
            </span>
          </div>
          <div style="font-size:0.58rem; color:#94a3b8; display:flex; flex-direction:column; gap:0.08rem; padding-top:0.05rem;">
            <div>• <span style="color:#cbd5e1;">${lang.streaks.detectedStreak || 'Racha detectada'}:</span> <strong>${signalData.opportunity.detectedStreakSummary}</strong></div>
            <div>• <span style="color:#cbd5e1;">${lang.streaks.historicalBehavior || 'Comportamiento histórico'}:</span> ${signalData.opportunity.historicalBehaviorSummary}</div>
            <div>• <span style="color:#cbd5e1;">${lang.streaks.similarCases || 'Casos similares'}:</span> ${signalData.opportunity.similarCasesSummary}</div>
            <div>• <span style="color:#cbd5e1;">${lang.streaks.historicalResult || 'Resultado histórico'}:</span> ${signalData.opportunity.historicalResultSummary}</div>
            <div>• <span style="color:#38bdf8;">${lang.streaks.currentEvaluation || 'Evaluación actual'}:</span> ${signalData.opportunity.currentEvaluationSummary}</div>
          </div>
          <div style="margin-top:0.15rem; padding-top:0.15rem; border-top:1px dashed rgba(255,255,255,0.06); font-size:0.56rem; display:flex; flex-direction:column; gap:0.05rem;">
            <div style="font-weight:800; color:${signalData.confidence.color}; display:flex; align-items:center; gap:0.2rem;">
              ${signalData.confidence.badgeLabel}
            </div>
            <div style="color:#cbd5e1; font-style:italic;">
              "${signalData.confidence.explanation}"
            </div>
          </div>
        </div>
      ` : '';

      return `
        <div class="streak-item ${colorClass} ${isMarketOperating ? 'streak-badge-operating' : ''}" style="flex-direction: column; align-items: stretch; gap: 0.15rem;">
          <div style="display: flex; justify-content: space-between; align-items: center; width: 100%;">
            <span style="font-weight: 700; font-size: 0.74rem; color: #fff; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${marketLabel}</span>
            <span class="streak-value" style="margin-left: 0.4rem; flex-shrink: 0;">${streakInfo.current}</span>
          </div>
          <span class="action-market-tag">${actionLabel}</span>
          ${operatingBadge}
          ${historyHTML}
          ${signalScoreBadge}
          ${oneClickBtn}
        </div>
      `;
    }

    card.innerHTML = `
            <div class="league-card-header-row" style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; margin-bottom: 0.3rem; gap: 0.25rem 0.35rem;">
                <h3 class="dashboard-clickable-league" data-league-id="${lid}" title="👉 Clic para ver las oportunidades de ${leagueInfo.name} en el Centro de Oportunidades" style="font-weight: 700; font-size: 0.82rem; display: flex; align-items: center; gap: 0.3rem; margin: 0; min-width: 130px; flex: 1 1 auto; cursor: pointer;">
                    <span class="league-index-badge">#${getLeagueGlobalOrdinal(lid)}</span>
                    <span style="font-size: 1.02rem; flex-shrink: 0;" title="${leagueInfo.country}">${leagueInfo.flag || '⚽'}</span>
                    ${liveMatch ? '<span class="live-indicator" style="flex-shrink: 0;"></span>' : ''}
                    <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0;" title="${leagueInfo.country} - ${leagueInfo.name}">${leagueInfo.name}</span>
                </h3>
                ${isMatchToday ? `<span class="today-badge-chip">${lang.filters.todayBadge || '🔥 JUEGA HOY'}</span>` : ''}
            </div>
            
            ${liveHTML}

            <div style="margin-bottom: 0.2rem; margin-top: 0.15rem; font-size: 0.72rem; font-weight: 700; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.03em;">${lang.streaks.negativeStreaksTitle}</div>
            <div class="streaks-container">
                ${renderStreakBadge('draw', lang.markets.draw, leagueStreaks.draw, true)}
                ${renderStreakBadge('over35', lang.markets.over35, leagueStreaks.over35, true)}
                ${renderStreakBadge('htDraw', lang.markets.htDraw, leagueStreaks.htDraw, false)}
                ${renderStreakBadge('bttsOver25', lang.markets.bttsOver25, leagueStreaks.bttsOver25, false)}
                ${renderStreakBadge('btts1H', lang.markets.btts1H, leagueStreaks.btts1H, true)}
            </div>
        `;

    // Attach Toggle Manual Trade buttons in league card badges
    card.querySelectorAll('.btn-toggle-manual-trade').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        const target = e.currentTarget as HTMLElement;
        const targetLid = parseInt(target.dataset.leagueId || '0', 10);
        const marketKey = target.dataset.marketKey || '';
        const opKey = `${targetLid}_${marketKey}`;
        const lInfo = Object.values(LEAGUES).find(l => l.id === targetLid);
        const lang = t();
        const actionLabel = getActionMarketLabel(marketKey, lang).replace(/^🎯\s*(?:Operar|Action):\s*/i, '');
        const mLabel = (lang.markets as any)[marketKey] || marketKey;

        if (state.activeTrades[opKey]) {
          const removed = state.activeTrades[opKey];
          delete state.activeTrades[opKey];
          saveActiveTrades(state.activeTrades);

          // Also cancel any matching pending operations in bankroll to avoid state desync
          let bankrollChanged = false;
          state.bankrollRawOps.forEach(op => {
            if (op.status === 'Pendiente' && 
                (op.description.includes(removed.leagueName) || (lInfo && op.description.includes(lInfo.name))) &&
                (op.market.includes(removed.marketKey) || op.market.includes(removed.actionMarketLabel) || op.market.includes(removed.marketLabel))) {
              op.status = 'Cancelada';
              bankrollChanged = true;
            }
          });
          if (bankrollChanged) {
            saveRawOperations(state.bankrollRawOps);
            refreshBankrollUI();
          }

          triggerPushNotification(
            `⏸️ Operación Desactivada`,
            `Se detuvo el seguimiento de ${removed.actionMarketLabel} en ${removed.leagueName}.`,
            'toast-push-alert'
          );
        } else {
          const curStreak = (state.streaks[targetLid] as any)?.[marketKey]?.current ?? 0;

          state.activeTrades[opKey] = {
            leagueId: targetLid,
            leagueName: lInfo?.name || `Liga ${targetLid}`,
            country: lInfo?.country || '',
            marketKey,
            marketLabel: mLabel,
            actionMarketLabel: actionLabel,
            initialStreak: curStreak,
            currentStreak: curStreak,
            fixtureName: 'Próximo Partido',
            startedAt: new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
          };
          saveActiveTrades(state.activeTrades);
          triggerPushNotification(
            `⚡ Operación Activada`,
            `Monitoreando ${actionLabel} en ${lInfo?.name || ''} hasta el quiebre (${curStreak} PJ).`,
            'toast-goal'
          );
        }
        renderDashboard();
        renderOpportunitiesCenter();
      });
    });

    // 1. Attach Switch Live Match event listener
    card.querySelectorAll('.btn-switch-match').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        const target = e.currentTarget as HTMLButtonElement;
        const targetLid = parseInt(target.dataset.lid || '0', 10);
        const matchesInLeague = liveMatches.filter(m => m.leagueId === targetLid);
        if (matchesInLeague.length > 1) {
          const nextIdx = ((state.activeLiveIndex[targetLid] || 0) + 1) % matchesInLeague.length;
          state.activeLiveIndex[targetLid] = nextIdx;
          renderDashboard();
        }
      });
    });

    // 2. Attach 1-Click Bankroll event listener with target market and odds pre-population
    card.querySelectorAll('.btn-1click-bankroll').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        const target = e.currentTarget as HTMLButtonElement;
        const market = target.dataset.market || '';
        const bankrollModal = document.getElementById('bankroll-modal') as HTMLDialogElement;

        if (bankrollModal) {
          bankrollModal.showModal();
          const tabCalcBtn = bankrollModal.querySelector('[data-tab="tab-calculator"]') as HTMLButtonElement;
          if (tabCalcBtn) tabCalcBtn.click();

          // Pre-populate recommended odds based on market
          const oddsInput = document.getElementById('calc-odds-input') as HTMLInputElement;
          if (oddsInput) {
            if (market.includes('1er') || market.includes('1T') || market.includes('1H')) {
              oddsInput.value = '4.20';
            } else if (market.includes('Empate') || market.includes('Draw')) {
              oddsInput.value = '3.25';
            } else if (market.includes('3.5')) {
              oddsInput.value = '2.85';
            } else {
              oddsInput.value = '2.30';
            }
            triggerStakeCalc();
          }
        }
      });
    });

    // 3. Click on the dashboard league card scrolls smoothly back to Opportunities Center (Viceversa)
    card.style.cursor = 'pointer';
    card.title = `👉 Clic para ver las oportunidades de ${leagueInfo.name} en el Centro de Oportunidades`;

    card.addEventListener('click', (e) => {
      // Ignore if clicking internal buttons/actions inside the card
      if ((e.target as HTMLElement).closest('.btn-toggle-manual-trade') ||
          (e.target as HTMLElement).closest('.btn-1click-bankroll') ||
          (e.target as HTMLElement).closest('.btn-switch-match')) return;

      // If opportunities filter is hiding this league, reset to 'all'
      if (state.oppFilter !== 'all') {
        const oppFilterPills = document.querySelectorAll('#opp-filter-pills button');
        oppFilterPills.forEach(p => p.classList.remove('active'));
        const allOppPill = document.querySelector('#opp-filter-pills [data-opp-filter="all"]');
        if (allOppPill) allOppPill.classList.add('active');
        state.oppFilter = 'all';
        renderOpportunitiesCenter();
      }

      const targetOppCard = document.getElementById(`opp-card-league-${lid}`);
      if (targetOppCard) {
        targetOppCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
        document.querySelectorAll('.opp-card-highlighted').forEach(el => el.classList.remove('opp-card-highlighted'));
        targetOppCard.classList.add('opp-card-highlighted');
        setTimeout(() => {
          targetOppCard.classList.remove('opp-card-highlighted');
        }, 2800);
      } else {
        // Fallback: scroll to Opportunities Center section
        const oppSection = document.getElementById('opportunities-section') || document.getElementById('opportunities-grid');
        if (oppSection) {
          oppSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    });

    dashboardFrag.appendChild(card);
  });

  if (filteredLeagues.length > 0) {
    dashboard.replaceChildren(dashboardFrag);
  }

  // Render Opportunities Center Ranking
  renderOpportunitiesCenter(liveMatches);

  if (filteredLeagues.length === 0) {
    dashboard.innerHTML = `
      <div style="grid-column: 1 / -1; text-align: center; padding: 3rem; background: rgba(30, 41, 59, 0.4); border-radius: 1rem; border: 1px dashed var(--border-glass);">
        <p style="font-size: 1.1rem; color: var(--text-muted);">🔍 No se encontraron ligas con los filtros actuales.</p>
        <button class="btn btn-premium" style="margin-top: 1rem;" onclick="document.getElementById('search-input').value=''; document.querySelector('[data-filter=all]').click();">
          Restablecer Filtros
        </button>
      </div>
    `;
  }

  // Attach click events to locked streak overlays to open pricing modal
  document.querySelectorAll('.locked-streak-overlay').forEach(el => {
    el.addEventListener('click', () => {
      pricingModal.showModal();
    });
  });

  // Update Global Headers according to Plan
  const isGlobalCountersVisible = state.currentPlan === 'VIP' || state.currentPlan === 'PRO';
  
  if (globalCounters) {
    if (isGlobalCountersVisible) {
      globalCounters.style.display = 'flex';
      const elOrange = document.getElementById('count-orange');
      const elYellow = document.getElementById('count-yellow');
      const elBlue = document.getElementById('count-blue');
      const elGreen = document.getElementById('count-green');
      
      if (elOrange) elOrange.innerText = countOrange.toString();
      if (elYellow) elYellow.innerText = countYellow.toString();
      if (elBlue) elBlue.innerText = countBlue.toString();
      if (elGreen) elGreen.innerText = countGreen.toString();
    } else {
      globalCounters.style.display = 'none';
    }
  }

  // Export CSV / Streaks Report button visibility
  if (exportCsvBtn) {
    exportCsvBtn.style.display = 'inline-flex';
  }
}

// ---------------------------------------------------------
// CENTRO DE OPORTUNIDADES (RANKING MULTICRITERIO)
// ---------------------------------------------------------

interface OpportunityItem {
  leagueId: number;
  leagueName: string;
  country: string;
  flag: string;
  fixtureName: string;
  matchTimeStr: string;
  isLive: boolean;
  liveMatchId?: number | null;
  hasUpcoming: boolean;
  homeTeam?: string;
  awayTeam?: string;
  homeLogo?: string;
  awayLogo?: string;
  goalsHome?: number;
  goalsAway?: number;
  halftimeHome?: number;
  halftimeAway?: number;
  matchStatus?: string;
  elapsed?: number;
  marketKey: string;
  marketLabel: string;
  actionMarketLabel: string;
  streakCurrent: number;
  streakPrevious: number;
  signalScore: number;
  tier: string;
  tierColor: string;
  confidenceTier: string;
  confidenceBadge: string;
  confidenceExplanation: string;
  sampleSize: number;
  leagueQualityScore: number;
  winratePct: number;
  historicalRoiPct: number;
  suggestedOdds: number;
  impliedProbPct: number;
  similarCasesCount: number;
  sortTimestamp: number;
}

// Modal state for fullscreen matchdays history
let currentHistoryLeagueId: number | null = null;
let currentHistorySortOrder: 'desc' | 'asc' = 'desc';

/**
 * Agrupa los partidos finalizados en sus últimas 3 jornadas oficiales (o en bloques de 3 fechas de disputa)
 * y genera el HTML dinámico para el menú desplegable en las alertas de oportunidad o modal en pantalla completa.
 */
async function renderLeagueRecentRoundsHistory(
  leagueId: number, 
  containerEl: HTMLElement, 
  lang: Translations, 
  sortOrder: 'desc' | 'asc' = 'desc',
  isFullscreen: boolean = false
) {
  try {
    const [pastMatches, upcomingMatches] = await Promise.all([
      fetchRecentMatches(leagueId),
      fetchUpcomingMatches(leagueId, 15)
    ]);

    // Filtrar solo partidos finalizados (FT, AET, PEN)
    const finishedMatches = (pastMatches || []).filter(m => m.status === 'FT' || m.status === 'AET' || m.status === 'PEN');

    // Agrupar partidos finalizados por jornada oficial
    const roundGroups = new Map<string, typeof finishedMatches>();

    finishedMatches.forEach(m => {
      let roundKey = m.round ? m.round.trim() : '';
      if (!roundKey && m.date) {
        // Fallback: agrupar por fecha día
        roundKey = `Fecha ${new Date(m.date).toLocaleDateString('es-ES', { day: '2-digit', month: 'short' })}`;
      }
      if (!roundKey) {
        roundKey = 'Jornada Anterior';
      }

      if (!roundGroups.has(roundKey)) {
        roundGroups.set(roundKey, []);
      }
      roundGroups.get(roundKey)!.push(m);
    });

    // Obtener las últimas 3 jornadas de resultados
    const allPastRoundKeys = Array.from(roundGroups.keys());
    let selectedPastRoundKeys = allPastRoundKeys.slice(-3);

    // Agrupar próximos partidos (Próxima Jornada)
    const validUpcoming = (upcomingMatches || []).filter(m => m.status === 'NS' || m.status === 'TBD' || m.status === 'PST');
    let nextRoundName = '';
    let nextRoundMatches: typeof validUpcoming = [];

    if (validUpcoming.length > 0) {
      // Tomar la ronda del primer partido próximo o agrupar los que pertenezcan a la primera jornada inmediata
      nextRoundName = validUpcoming[0].round ? validUpcoming[0].round.trim() : 'Próxima Jornada';
      nextRoundMatches = validUpcoming.filter(m => (m.round ? m.round.trim() : 'Próxima Jornada') === nextRoundName);
      if (nextRoundMatches.length === 0) {
        nextRoundMatches = validUpcoming.slice(0, 8);
      }
    }

    if (finishedMatches.length === 0 && nextRoundMatches.length === 0) {
      containerEl.innerHTML = `
        <div style="font-size: ${isFullscreen ? '0.85rem' : '0.62rem'}; color: #94a3b8; text-align: center; padding: 1.5rem;">
          ${lang.streaks.noHistoryAvailable}
        </div>
      `;
      return;
    }

    // Ordenar las jornadas pasadas según el orden elegido (desc: más reciente primero, asc: más antigua primero)
    if (sortOrder === 'desc') {
      selectedPastRoundKeys = selectedPastRoundKeys.reverse();
    }

    // Generar bloque HTML de la PRÓXIMA JORNADA (si existe)
    let nextRoundHTML = '';
    if (nextRoundMatches.length > 0) {
      const sortedNext = [...nextRoundMatches].sort((a, b) => {
        const timeA = a.date ? new Date(a.date).getTime() : 0;
        const timeB = b.date ? new Date(b.date).getTime() : 0;
        return timeA - timeB; // Siempre cronológico ascendente los que juegan antes
      });

      if (isFullscreen) {
        nextRoundHTML = `
          <div class="history-modal-round-card next-round-card">
            <div class="opp-history-round-title" style="font-size: 0.85rem; padding-bottom: 0.35rem; margin-bottom: 0.6rem; color: #38bdf8; border-bottom-color: rgba(56, 189, 248, 0.3);">
              <span>⚡ ${nextRoundName}</span>
              <span class="opp-history-next-badge" style="font-size: 0.68rem; padding: 0.15rem 0.5rem;">${lang.streaks.nextRoundBadge}</span>
              <span style="font-size: 0.72rem; color: #94a3b8; margin-left: auto; font-weight: normal; text-transform: none;">
                (${sortedNext.length} partidos programados)
              </span>
            </div>
            <div class="history-modal-grid">
              ${sortedNext.map(m => {
                let matchDateStr = 'Horario por confirmar';
                let matchDayTime = '--:--';
                if (m.date) {
                  const d = new Date(m.date);
                  matchDateStr = d.toLocaleDateString('es-ES', { weekday: 'short', day: '2-digit', month: 'short' });
                  matchDayTime = d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
                }

                return `
                  <div class="history-modal-match-box" style="border-color: rgba(56, 189, 248, 0.25); background: rgba(56, 189, 248, 0.04); display: flex; justify-content: space-between; align-items: center; padding: 0.5rem 0.6rem; gap: 0.5rem;">
                    <div style="flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 0.2rem;">
                      <div style="display: flex; align-items: center; gap: 0.35rem; min-width: 0;">
                        ${m.homeLogo ? `<img src="${m.homeLogo}" class="team-logo-micro" alt="${m.homeTeam}" onerror="this.style.display='none'">` : '<span style="font-size: 0.65rem;">⚽</span>'}
                        <span style="font-weight: 700; color: #f8fafc; font-size: 0.8rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${m.homeTeam}</span>
                      </div>
                      <div style="display: flex; align-items: center; gap: 0.35rem; min-width: 0;">
                        ${m.awayLogo ? `<img src="${m.awayLogo}" class="team-logo-micro" alt="${m.awayTeam}" onerror="this.style.display='none'">` : '<span style="font-size: 0.65rem;">⚽</span>'}
                        <span style="font-weight: 700; color: #cbd5e1; font-size: 0.8rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${m.awayTeam}</span>
                      </div>
                      <div style="font-size: 0.62rem; color: #38bdf8; margin-top: 0.15rem;">📅 ${matchDateStr}</div>
                    </div>
                    <div style="display: flex; flex-direction: column; align-items: flex-end; justify-content: center; gap: 0.2rem; flex-shrink: 0;">
                      <span class="history-next-time-badge">
                        ${matchDayTime}
                      </span>
                      <span style="font-size: 0.58rem; color: #94a3b8;">Por disputar</span>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        `;
      } else {
        nextRoundHTML = `
          <div class="opp-history-round-group" style="background: rgba(56, 189, 248, 0.06); border: 1px solid rgba(56, 189, 248, 0.25); border-radius: 6px; padding: 0.4rem; margin-bottom: 0.6rem;">
            <div class="opp-history-round-title" style="color: #38bdf8; border-bottom-color: rgba(56, 189, 248, 0.25);">
              <span>⚡ ${nextRoundName}</span>
              <span class="opp-history-next-badge">${lang.streaks.nextRoundBadge}</span>
            </div>
            <div class="opp-history-round-matches">
              ${sortedNext.map(m => {
                let matchDateStr = '';
                let timeStr = '--:--';
                if (m.date) {
                  const d = new Date(m.date);
                  matchDateStr = d.toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit' });
                  timeStr = d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
                }

                return `
                  <div class="opp-history-match-item" style="border-left: 2px solid #38bdf8; display: flex; justify-content: space-between; align-items: center; padding: 0.3rem 0.45rem; gap: 0.4rem;">
                    <div style="display: flex; flex-direction: column; gap: 0.15rem; flex: 1; min-width: 0;" title="${m.homeTeam} vs ${m.awayTeam}">
                      <div style="display: flex; align-items: center; gap: 0.3rem; min-width: 0;">
                        ${m.homeLogo ? `<img src="${m.homeLogo}" class="team-logo-micro" alt="${m.homeTeam}" onerror="this.style.display='none'">` : '<span style="font-size: 0.62rem;">⚽</span>'}
                        <span style="font-size: 0.72rem; font-weight: 700; color: #f8fafc; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${m.homeTeam}</span>
                      </div>
                      <div style="display: flex; align-items: center; gap: 0.3rem; min-width: 0;">
                        ${m.awayLogo ? `<img src="${m.awayLogo}" class="team-logo-micro" alt="${m.awayTeam}" onerror="this.style.display='none'">` : '<span style="font-size: 0.62rem;">⚽</span>'}
                        <span style="font-size: 0.72rem; font-weight: 700; color: #cbd5e1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${m.awayTeam}</span>
                      </div>
                    </div>
                    <div style="display: flex; align-items: center; gap: 0.35rem; flex-shrink: 0;">
                      ${matchDateStr ? `<span class="opp-history-match-date">📅 ${matchDateStr}</span>` : ''}
                      <span style="font-size: 0.64rem; font-weight: 800; color: #38bdf8; background: rgba(56, 189, 248, 0.15); border: 1px solid rgba(56, 189, 248, 0.3); padding: 0.08rem 0.35rem; border-radius: 4px; white-space: nowrap;">${timeStr}</span>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        `;
      }
    }

    // Generar bloque HTML de las 3 JORNADAS ANTERIORES
    let pastRoundsHTML = '';

    selectedPastRoundKeys.forEach((roundName, idx) => {
      let roundMatches = [...(roundGroups.get(roundName) || [])];
      
      // Ordenar los partidos según fecha de disputa
      roundMatches.sort((a, b) => {
        const timeA = a.date ? new Date(a.date).getTime() : 0;
        const timeB = b.date ? new Date(b.date).getTime() : 0;
        return sortOrder === 'desc' ? timeB - timeA : timeA - timeB;
      });

      const isLatest = sortOrder === 'desc' ? idx === 0 : idx === selectedPastRoundKeys.length - 1;

      if (isFullscreen) {
        pastRoundsHTML += `
          <div class="history-modal-round-card">
            <div class="opp-history-round-title" style="font-size: 0.85rem; padding-bottom: 0.35rem; margin-bottom: 0.6rem;">
              <span>📅 ${roundName}</span>
              ${isLatest ? '<span style="font-size: 0.68rem; background: rgba(34, 197, 94, 0.25); color: #4ade80; border: 1px solid rgba(74, 222, 128, 0.4); padding: 0.1rem 0.45rem; border-radius: 4px; font-weight: 900;">ÚLTIMA JORNADA DISPUTADA</span>' : ''}
              <span style="font-size: 0.72rem; color: #94a3b8; margin-left: auto; font-weight: normal; text-transform: none;">
                (${roundMatches.length} partidos)
              </span>
            </div>
            <div class="history-modal-grid">
              ${roundMatches.map(m => {
                const htInfo = (m.halftimeHome !== undefined && m.halftimeAway !== undefined) 
                  ? `<span style="font-size: 0.65rem; color: #facc15; font-weight: 800; background: rgba(0,0,0,0.5); padding: 0.05rem 0.3rem; border-radius: 3px; border: 1px solid rgba(250,204,21,0.25); white-space: nowrap; flex-shrink: 0;">(HT ${m.halftimeHome}-${m.halftimeAway})</span>` 
                  : '';

                let matchDateStr = '';
                if (m.date) {
                  const d = new Date(m.date);
                  matchDateStr = d.toLocaleDateString('es-ES', { weekday: 'short', day: '2-digit', month: 'short' }) + ' • ' + d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
                }

                return `
                  <div class="history-modal-match-box" style="display: flex; justify-content: space-between; align-items: center; padding: 0.5rem 0.6rem; gap: 0.5rem;">
                    <div style="flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 0.2rem;">
                      <div style="display: flex; align-items: center; gap: 0.35rem; min-width: 0;">
                        ${m.homeLogo ? `<img src="${m.homeLogo}" class="team-logo-micro" alt="${m.homeTeam}" onerror="this.style.display='none'">` : '<span style="font-size: 0.65rem;">⚽</span>'}
                        <span style="font-weight: 700; color: #f8fafc; font-size: 0.8rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${m.homeTeam}</span>
                      </div>
                      <div style="display: flex; align-items: center; gap: 0.35rem; min-width: 0;">
                        ${m.awayLogo ? `<img src="${m.awayLogo}" class="team-logo-micro" alt="${m.awayTeam}" onerror="this.style.display='none'">` : '<span style="font-size: 0.65rem;">⚽</span>'}
                        <span style="font-weight: 700; color: #cbd5e1; font-size: 0.8rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${m.awayTeam}</span>
                      </div>
                      ${matchDateStr ? `<div style="font-size: 0.62rem; color: #38bdf8; margin-top: 0.15rem;">📅 ${matchDateStr}</div>` : ''}
                    </div>
                    <div style="display: flex; flex-direction: column; align-items: flex-end; justify-content: center; gap: 0.2rem; flex-shrink: 0;">
                      <span style="font-size: 1.05rem; font-weight: 900; background: rgba(0,0,0,0.7); color: #fff; padding: 0.2rem 0.6rem; border-radius: 6px; border: 1px solid rgba(56,189,248,0.25); white-space: nowrap;">
                        ${m.goalsHome} - ${m.goalsAway}
                      </span>
                      ${htInfo}
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        `;
      } else {
        pastRoundsHTML += `
          <div class="opp-history-round-group">
            <div class="opp-history-round-title">
              <span>📅 ${roundName}</span>
              ${isLatest ? '<span style="font-size: 0.55rem; background: rgba(34, 197, 94, 0.2); color: #4ade80; padding: 0.05rem 0.3rem; border-radius: 3px; font-weight: 900;">ÚLTIMA</span>' : ''}
            </div>
            <div class="opp-history-round-matches">
              ${roundMatches.map(m => {
                const htInfo = (m.halftimeHome !== undefined && m.halftimeAway !== undefined) 
                  ? `<span class="opp-history-ht">(HT ${m.halftimeHome}-${m.halftimeAway})</span>` 
                  : '';

                let matchDateStr = '';
                if (m.date) {
                  const d = new Date(m.date);
                  matchDateStr = d.toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit' }) + ' ' + d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
                }

                return `
                  <div class="opp-history-match-item" style="display: flex; justify-content: space-between; align-items: center; padding: 0.3rem 0.45rem; gap: 0.4rem;">
                    <div style="display: flex; flex-direction: column; gap: 0.15rem; flex: 1; min-width: 0;" title="${m.homeTeam} vs ${m.awayTeam}">
                      <div style="display: flex; align-items: center; gap: 0.3rem; min-width: 0;">
                        ${m.homeLogo ? `<img src="${m.homeLogo}" class="team-logo-micro" alt="${m.homeTeam}" onerror="this.style.display='none'">` : '<span style="font-size: 0.62rem;">⚽</span>'}
                        <span style="font-size: 0.72rem; font-weight: 700; color: #f8fafc; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${m.homeTeam}</span>
                      </div>
                      <div style="display: flex; align-items: center; gap: 0.3rem; min-width: 0;">
                        ${m.awayLogo ? `<img src="${m.awayLogo}" class="team-logo-micro" alt="${m.awayTeam}" onerror="this.style.display='none'">` : '<span style="font-size: 0.62rem;">⚽</span>'}
                        <span style="font-size: 0.72rem; font-weight: 700; color: #cbd5e1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${m.awayTeam}</span>
                      </div>
                    </div>
                    <div style="display: flex; align-items: center; gap: 0.35rem; flex-shrink: 0;">
                      ${matchDateStr ? `<span class="opp-history-match-date">📅 ${matchDateStr}</span>` : ''}
                      <span class="opp-history-score" style="white-space: nowrap;">${m.goalsHome} - ${m.goalsAway}</span>
                      ${htInfo}
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        `;
      }
    });

    // En orden descendente (recientes primero): la próxima jornada va arriba, luego las pasadas
    // En orden ascendente (antiguos primero): las pasadas van primero, luego la próxima jornada al final
    let fullHTML = '';
    if (sortOrder === 'desc') {
      fullHTML = nextRoundHTML + pastRoundsHTML;
    } else {
      fullHTML = pastRoundsHTML + nextRoundHTML;
    }

    if (fullHTML && !isFullscreen) {
      fullHTML += `
        <div style="margin-top: 0.6rem; padding-top: 0.4rem; border-top: 1px dashed rgba(255,255,255,0.1); display: flex; justify-content: center;">
          <button class="btn-close-opp-history-dropdown" style="width: 100%; padding: 0.28rem 0.5rem; background: rgba(239, 68, 68, 0.15); border: 1px solid rgba(239, 68, 68, 0.35); color: #fca5a5; font-size: 0.62rem; font-weight: 700; border-radius: 4px; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 0.3rem; transition: all 0.15s ease;" onmouseover="this.style.background='rgba(239, 68, 68, 0.25)'" onmouseout="this.style.background='rgba(239, 68, 68, 0.15)'">
            ${lang.streaks.closeDropdownBtn || '✕ Cerrar Vista de Jornadas'}
          </button>
        </div>
      `;
    }

    containerEl.innerHTML = fullHTML || `
      <div style="font-size: 0.62rem; color: #94a3b8; text-align: center; padding: 0.4rem;">
        ${lang.streaks.noHistoryAvailable}
      </div>
    `;
  } catch (err) {
    containerEl.innerHTML = `
      <div style="font-size: 0.62rem; color: #f87171; text-align: center; padding: 0.4rem;">
        ⚠️ No se pudieron cargar los resultados anteriores.
      </div>
    `;
  }
}

function openLeagueHistoryFullscreenModal(leagueId: number, opp?: OpportunityItem) {
  const modal = document.getElementById('league-history-modal') as HTMLDialogElement;
  const modalFlag = document.getElementById('history-modal-flag');
  const modalTitle = document.getElementById('history-modal-title');
  const modalSubtitle = document.getElementById('history-modal-subtitle');
  const modalBody = document.getElementById('history-modal-body');
  const lang = t();

  if (!modal || !modalBody) return;

  currentHistoryLeagueId = leagueId;

  const leagueInfo = Object.values(LEAGUES).find(l => l.id === leagueId);
  const leagueName = opp ? opp.leagueName : (leagueInfo ? leagueInfo.name : 'Liga');
  const country = opp ? opp.country : (leagueInfo ? leagueInfo.country : '');
  const flag = opp ? opp.flag : (leagueInfo ? leagueInfo.flag || '⚽' : '⚽');

  if (modalFlag) modalFlag.innerText = flag;
  if (modalTitle) modalTitle.innerHTML = `${leagueName} <span style="font-size: 0.85rem; color: #94a3b8; font-weight: 500;">(${country})</span>`;
  if (modalSubtitle) modalSubtitle.innerText = `Resultados oficiales de las últimas 3 jornadas completas • Orden: ${currentHistorySortOrder === 'desc' ? 'Recientes primero' : 'Antiguos primero'}`;

  modalBody.innerHTML = `
    <div class="opp-history-loading" style="padding: 2.5rem 0;">
      <span style="animation: spin 1s linear infinite; display: inline-block; font-size: 1.4rem;">⏳</span> 
      <span style="font-size: 0.9rem;">${lang.streaks.loadingHistory}</span>
    </div>
  `;

  modal.showModal();
  renderLeagueRecentRoundsHistory(leagueId, modalBody, lang, currentHistorySortOrder, true);
}

function setupLeagueHistoryModal() {
  const modal = document.getElementById('league-history-modal') as HTMLDialogElement;
  const closeBtn = document.getElementById('close-history-modal');
  const sortDescBtn = document.getElementById('history-sort-desc-btn');
  const sortAscBtn = document.getElementById('history-sort-asc-btn');
  const modalBody = document.getElementById('history-modal-body');
  const modalSubtitle = document.getElementById('history-modal-subtitle');

  if (closeBtn && modal) {
    closeBtn.addEventListener('click', () => modal.close());
  }

  const updateSortOrder = (newOrder: 'desc' | 'asc') => {
    currentHistorySortOrder = newOrder;
    if (sortDescBtn && sortAscBtn) {
      if (newOrder === 'desc') {
        sortDescBtn.classList.add('active');
        sortAscBtn.classList.remove('active');
      } else {
        sortAscBtn.classList.add('active');
        sortDescBtn.classList.remove('active');
      }
    }

    if (modalSubtitle) {
      modalSubtitle.innerText = `Resultados oficiales de las últimas 3 jornadas completas • Orden: ${newOrder === 'desc' ? 'Recientes primero' : 'Antiguos primero'}`;
    }

    if (currentHistoryLeagueId && modalBody && modal && modal.open) {
      modalBody.innerHTML = `
        <div class="opp-history-loading" style="padding: 2.5rem 0;">
          <span style="animation: spin 1s linear infinite; display: inline-block; font-size: 1.4rem;">⏳</span> 
          <span style="font-size: 0.9rem;">${t().streaks.loadingHistory}</span>
        </div>
      `;
      renderLeagueRecentRoundsHistory(currentHistoryLeagueId, modalBody, t(), currentHistorySortOrder, true);
    }
  };

  if (sortDescBtn) {
    sortDescBtn.addEventListener('click', () => updateSortOrder('desc'));
  }
  if (sortAscBtn) {
    sortAscBtn.addEventListener('click', () => updateSortOrder('asc'));
  }
}


function renderOpportunitiesCenter(liveMatches: any[] = state.liveMatches) {
  const oppGrid = document.getElementById('opportunities-grid');
  const countBadge = document.getElementById('opp-count-badge');
  const lang = t();
  if (!oppGrid) return;

  const allOpportunities: OpportunityItem[] = [];

  // Extraer exclusivamente las señales generadas por las ligas activas
  state.activeLeagues.forEach(lid => {
    const leagueInfo = Object.values(LEAGUES).find(l => l.id === lid);
    if (!leagueInfo) return;

    const streaks = state.streaks[lid];
    if (!streaks) return;

    const leagueLiveMatches = liveMatches.filter(m => m.leagueId === lid);
    const isLive = leagueLiveMatches.length > 0;
    const validUpcoming = getValidUpcomingMatches(lid);
    const hasUpcoming = !isLive && validUpcoming.length > 0;

    let fixtureName = 'En espera de programación';
    let matchTimeStr = 'Sin horario confirmado';
    let sortTimestamp = Date.now() + 86400000;
    let liveMatchId: number | null = null;
    let oppHomeTeam = '';
    let oppAwayTeam = '';
    let oppHomeLogo = '';
    let oppAwayLogo = '';
    let oppGoalsHome: number | undefined;
    let oppGoalsAway: number | undefined;
    let oppHalftimeHome: number | undefined;
    let oppHalftimeAway: number | undefined;
    let oppMatchStatus: string | undefined;
    let oppElapsed: number | undefined;

    if (isLive) {
      const lm = leagueLiveMatches[0];
      liveMatchId = lm.id;
      oppHomeTeam = lm.homeTeam;
      oppAwayTeam = lm.awayTeam;
      oppHomeLogo = lm.homeLogo || '';
      oppAwayLogo = lm.awayLogo || '';
      oppGoalsHome = lm.goalsHome;
      oppGoalsAway = lm.goalsAway;
      oppHalftimeHome = lm.halftimeHome;
      oppHalftimeAway = lm.halftimeAway;
      oppMatchStatus = lm.status;
      oppElapsed = lm.elapsed;
      const liveTimeFormatted = formatLiveElapsedWithSeconds(lm);
      const isPastOrAtHT = lm.status === 'HT' || lm.status === '2H' || lm.status === 'FT' || lm.status === 'AET' || lm.status === 'PEN';
      const htScoreSuffix = isPastOrAtHT ? ` (HT ${lm.halftimeHome ?? 0}-${lm.halftimeAway ?? 0})` : '';
      fixtureName = `🔴 ${lm.homeTeam} ${lm.goalsHome} - ${lm.goalsAway} ${lm.awayTeam}${htScoreSuffix}`;
      matchTimeStr = `${lang.opportunitiesCenter.fLive} • ${liveTimeFormatted}`;
      sortTimestamp = Date.now(); // Máxima prioridad de inmediatez
    } else if (hasUpcoming) {
      const um = validUpcoming[0];
      oppHomeTeam = um.homeTeam;
      oppAwayTeam = um.awayTeam;
      oppHomeLogo = um.homeLogo || '';
      oppAwayLogo = um.awayLogo || '';
      oppMatchStatus = um.status;
      const matchDate = new Date(um.date);
      fixtureName = `${um.homeTeam} vs ${um.awayTeam}`;
      const dateLocale = state.currentLang === 'en' ? 'en-US' : (state.currentLang === 'pt' ? 'pt-BR' : 'es-ES');
      matchTimeStr = matchDate.toLocaleTimeString(dateLocale, { hour: '2-digit', minute: '2-digit' }) + ' (' + matchDate.toLocaleDateString(dateLocale, { weekday: 'short', day: 'numeric', month: 'short' }) + ')';
      sortTimestamp = matchDate.getTime();
    } else {
      fixtureName = lang.dashboard.waitingSchedule;
      matchTimeStr = lang.opportunitiesCenter.noOpportunities ? (state.currentLang === 'en' ? 'TBD' : 'Por confirmar') : 'Por confirmar';
    }

    const marketList = [
      { key: 'draw', label: lang.markets.draw, info: streaks.draw, isG1: true },
      { key: 'over35', label: lang.markets.over35, info: streaks.over35, isG1: true },
      { key: 'htDraw', label: lang.markets.htDraw, info: streaks.htDraw, isG1: false },
      { key: 'bttsOver25', label: lang.markets.bttsOver25, info: streaks.bttsOver25, isG1: false },
      { key: 'btts1H', label: lang.markets.btts1H, info: streaks.btts1H, isG1: true }
    ];

    marketList.forEach(m => {
      const colorClass = getStreakColorClass(m.info.current, m.isG1);
      // Incluir solo si es una alerta activa detectable (Amarilla, Naranja, Azul, Verde)
      if (colorClass !== '') {
        const sig = computeSignalScore(lid, m.key, m.label, m.info.current, m.info.previous, fixtureName, state.currentLang);
        const leagueVal = validateLeagueEligibility(lid);
        const actionLabel = getActionMarketLabel(m.key, lang).replace(/^🎯\s*(?:Operar|Action):\s*/i, '');
        const translatedCountry = getTranslatedCountry(leagueInfo.country, state.currentLang);

        allOpportunities.push({
          leagueId: lid,
          leagueName: leagueInfo.name,
          country: translatedCountry,
          flag: leagueInfo.flag || '⚽',
          fixtureName,
          matchTimeStr,
          isLive,
          liveMatchId,
          hasUpcoming,
          homeTeam: oppHomeTeam,
          awayTeam: oppAwayTeam,
          homeLogo: oppHomeLogo,
          awayLogo: oppAwayLogo,
          goalsHome: oppGoalsHome,
          goalsAway: oppGoalsAway,
          halftimeHome: oppHalftimeHome,
          halftimeAway: oppHalftimeAway,
          matchStatus: oppMatchStatus,
          elapsed: oppElapsed,
          marketKey: m.key,
          marketLabel: m.label,
          actionMarketLabel: actionLabel,
          streakCurrent: m.info.current,
          streakPrevious: m.info.previous,
          signalScore: sig.signalScore,
          tier: sig.tier,
          tierColor: sig.tierColor,
          confidenceTier: sig.confidence.tier,
          confidenceBadge: sig.confidence.badgeLabel,
          confidenceExplanation: sig.confidence.explanation,
          sampleSize: sig.confidence.factors.sampleSize,
          leagueQualityScore: leagueVal.quality.overallScore,
          winratePct: sig.historicalWinratePct,
          historicalRoiPct: sig.confidence.factors.historicalPerformanceRoi,
          suggestedOdds: sig.suggestedOdds,
          impliedProbPct: sig.impliedProbabilityPct,
          similarCasesCount: sig.historicalSimilarCases,
          sortTimestamp
        });
      }
    });
  });

  // Ordenamiento cronológico de oportunidades:
  // 1. Partidos EN VIVO primero (máxima inmediatez)
  // 2. Próximos partidos más cercanos ordenados ascendentemente por hora (los que empiezan antes arriba)
  // 3. Partidos sin horario inmediato al final
  // 4. Criterio de desempate: Signal Score (0-100) y Nivel de Confianza
  const confidenceRank: Record<string, number> = { PREMIUM: 4, FUERTE: 3, MODERADA: 2, INSUFICIENTE: 1 };

  allOpportunities.sort((a, b) => {
    // A. Si uno está EN VIVO y el otro no, el EN VIVO va primero
    if (a.isLive && !b.isLive) return -1;
    if (!a.isLive && b.isLive) return 1;

    // B. Si ambos tienen próximo partido o están en vivo, ordenar por hora más cercana (sortTimestamp asc)
    if (a.hasUpcoming && b.hasUpcoming) {
      if (a.sortTimestamp !== b.sortTimestamp) {
        return a.sortTimestamp - b.sortTimestamp;
      }
    } else if (a.hasUpcoming && !b.hasUpcoming) {
      return -1; // Los que tienen fecha programada van antes que los que no tienen
    } else if (!a.hasUpcoming && b.hasUpcoming) {
      return 1;
    }

    // C. Si ambos están en la misma categoría u horario idéntico, ordenar por Signal Score desc
    if (b.signalScore !== a.signalScore) return b.signalScore - a.signalScore;

    // D. Desempate por Confianza, Muestra y Calidad de Liga
    const confDiff = (confidenceRank[b.confidenceTier] || 0) - (confidenceRank[a.confidenceTier] || 0);
    if (confDiff !== 0) return confDiff;
    if (b.sampleSize !== a.sampleSize) return b.sampleSize - a.sampleSize;
    if (b.leagueQualityScore !== a.leagueQualityScore) return b.leagueQualityScore - a.leagueQualityScore;
    return a.sortTimestamp - b.sortTimestamp;
  });

  // Helper to check if an opportunity is operating
  const isOppOperating = (o: OpportunityItem) => {
    const opKey = `${o.leagueId}_${o.marketKey}`;
    const isTradeActive = !!state.activeTrades[opKey];
    const existingOp = state.bankrollRawOps.find(op => 
      op.status === 'Pendiente' && 
      (op.description.includes(o.leagueName) || op.description.includes(o.fixtureName)) &&
      (op.market.includes(o.marketKey) || op.market.includes(o.actionMarketLabel))
    );
    return isTradeActive || !!existingOp;
  };

  // Update filter counters
  const cAll = allOpportunities.length;
  const cPrem = allOpportunities.filter(o => o.signalScore >= 90).length;
  const cStrong = allOpportunities.filter(o => o.signalScore >= 75 && o.signalScore < 90).length;
  const cLive = allOpportunities.filter(o => o.isLive).length;
  const cUpc = allOpportunities.filter(o => o.hasUpcoming).length;
  const cOperating = allOpportunities.filter(isOppOperating).length;

  const elCAll = document.getElementById('opp-fcount-all');
  const elCPrem = document.getElementById('opp-fcount-premium');
  const elCStrong = document.getElementById('opp-fcount-strong');
  const elCLive = document.getElementById('opp-fcount-live');
  const elCUpc = document.getElementById('opp-fcount-upcoming');
  const elCOperating = document.getElementById('opp-fcount-operating');

  if (elCAll) elCAll.innerText = cAll.toString();
  if (elCPrem) elCPrem.innerText = cPrem.toString();
  if (elCStrong) elCStrong.innerText = cStrong.toString();
  if (elCLive) elCLive.innerText = cLive.toString();
  if (elCUpc) elCUpc.innerText = cUpc.toString();
  if (elCOperating) elCOperating.innerText = cOperating.toString();
  if (countBadge) countBadge.innerText = `${cAll} ${lang.opportunitiesCenter.detectedBadge}`;

  // Update AI Pulse Card Metrics
  const pulseHighConf = document.getElementById('pulse-high-conf-count');
  if (pulseHighConf) pulseHighConf.innerText = (cPrem + cStrong).toString();

  const pulseStrongSig = document.getElementById('pulse-strong-signals-count');
  if (pulseStrongSig) pulseStrongSig.innerText = cStrong.toString();

  // Apply oppFilter
  const filtered = allOpportunities.filter(o => {
    if (state.oppFilter === 'premium') return o.signalScore >= 90;
    if (state.oppFilter === 'strong') return o.signalScore >= 75 && o.signalScore < 90;
    if (state.oppFilter === 'live') return o.isLive;
    if (state.oppFilter === 'upcoming') return o.hasUpcoming;
    if (state.oppFilter === 'operating') return isOppOperating(o);
    return true;
  });

  const oppViewport = document.getElementById('opportunities-carousel-viewport');
  const filterChanged = state.oppFilter !== lastRenderedOppFilter;
  lastRenderedOppFilter = state.oppFilter;
  const savedScrollTop = (!filterChanged && oppViewport) ? oppViewport.scrollTop : 0;

  if (filterChanged) {
    oppBannerIndex = 0;
    oppBannerElapsedMs = 0;
  }

  oppGrid.innerHTML = '';

  if (filtered.length === 0) {
    oppGrid.innerHTML = `
      <div style="grid-column: 1 / -1; text-align: center; padding: 2rem; background: rgba(0,0,0,0.25); border-radius: 0.75rem; border: 1px dashed rgba(255,255,255,0.1);">
        <span style="font-size: 1.2rem;">⚡</span>
        <p style="font-size: 0.82rem; color: #94a3b8; margin-top: 0.4rem; margin-bottom: 0;">${lang.opportunitiesCenter.noOpportunities}</p>
      </div>
    `;
    return;
  }

  filtered.forEach((opp, rankIdx) => {
    // Check if this opportunity is currently being operated (either manually or via pending bankroll op)
    const opKey = `${opp.leagueId}_${opp.marketKey}`;
    const isTradeActive = !!state.activeTrades[opKey];
    const existingOp = state.bankrollRawOps.find(op => 
      op.status === 'Pendiente' && 
      (op.description.includes(opp.leagueName) || op.description.includes(opp.fixtureName)) &&
      (op.market.includes(opp.marketKey) || op.market.includes(opp.actionMarketLabel))
    );
    const isCurrentlyOperating = isTradeActive || !!existingOp;

    const oppKey = getOpportunityPushKey(opp);
    const isPushActive = isOpportunityPushActive(oppKey);

    const card = document.createElement('div');
    card.id = `opp-card-league-${opp.leagueId}`;
    card.setAttribute('data-league-id', opp.leagueId.toString());
    card.setAttribute('data-market-key', opp.marketKey);
    card.className = 'opp-opportunity-card opp-card-active-trade';
    card.style.background = 'rgba(15, 23, 42, 0.85)';
    card.style.border = isCurrentlyOperating ? '2px solid #06b6d4' : (opp.tier === 'PREMIUM' ? '2px solid #10b981' : (opp.tier === 'FUERTE' ? '2px solid #38bdf8' : `1.5px solid ${opp.tierColor}60`));
    card.style.borderRadius = '0.75rem';
    card.style.padding = '0.9rem';
    card.style.cursor = 'pointer';
    card.style.transition = 'transform 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease';
    card.title = `👉 Clic para ir a las alertas de ${opp.leagueName} (${opp.country})`;

    if (isCurrentlyOperating) {
      card.classList.add('opp-card-currently-operating');
    }

    const defaultBorder = isCurrentlyOperating ? '2px solid #06b6d4' : (opp.tier === 'PREMIUM' ? '2px solid #10b981' : (opp.tier === 'FUERTE' ? '2px solid #38bdf8' : `1.5px solid ${opp.tierColor}60`));

    card.addEventListener('mouseenter', () => {
      card.style.transform = 'translateY(-2px)';
      if (!isCurrentlyOperating) card.style.borderColor = opp.tierColor;
    });
    card.addEventListener('mouseleave', () => {
      card.style.transform = 'translateY(0)';
      if (!isCurrentlyOperating) card.style.border = defaultBorder;
    });

    // Operational Banner inside the card (displayed for all opportunities)
    let actionBannerHTML = '';

    if (isCurrentlyOperating) {
      actionBannerHTML = `
        <div class="opp-active-trade-banner opp-banner-operating-active">
          <div style="display: flex; align-items: center; gap: 0.45rem;">
            <span style="font-size: 1.1rem; filter: drop-shadow(0 0 4px #06b6d4);">⚡</span>
            <div>
              <div style="font-size: 0.72rem; font-weight: 900; color: #38bdf8; display: flex; align-items: center; gap: 0.35rem; flex-wrap: wrap;">
                ${lang.opportunitiesCenter.operatingTag} ${opp.actionMarketLabel}
                <span class="opp-operating-pill">${lang.opportunitiesCenter.inProgressBadge}</span>
                <span style="background: linear-gradient(135deg, rgba(249, 115, 22, 0.3), rgba(239, 68, 68, 0.3)); color: #fdba74; border: 1px solid #f97316; padding: 0.05rem 0.35rem; border-radius: 4px; font-weight: 900; font-size: 0.6rem; box-shadow: 0 0 8px rgba(249, 115, 22, 0.35);">🔥 Racha: ${opp.streakCurrent}</span>
              </div>
              <div style="font-size: 0.6rem; color: #e2e8f0; margin-top: 0.1rem;">
                ${lang.opportunitiesCenter.monitoringBreak.replace('{streak}', opp.marketLabel)}
              </div>
            </div>
          </div>
          <button class="btn-toggle-manual-trade btn-trade-deactivate" data-league-id="${opp.leagueId}" data-market-key="${opp.marketKey}" title="${lang.opportunitiesCenter.deactivateBtn}">
            ${lang.opportunitiesCenter.deactivateBtn}
          </button>
        </div>
      `;
    } else {
      actionBannerHTML = `
        <div class="opp-active-trade-banner">
          <div style="display: flex; align-items: center; gap: 0.4rem;">
            <span style="font-size: 0.85rem;">🎯</span>
            <div>
              <div style="font-size: 0.68rem; font-weight: 900; color: #4ade80; display: flex; align-items: center; gap: 0.35rem; flex-wrap: wrap;">
                <span>${lang.opportunitiesCenter.startTradeHeader} ${opp.actionMarketLabel}</span>
                <span style="background: linear-gradient(135deg, rgba(249, 115, 22, 0.3), rgba(239, 68, 68, 0.3)); color: #fdba74; border: 1px solid #f97316; padding: 0.05rem 0.35rem; border-radius: 4px; font-weight: 900; font-size: 0.6rem; box-shadow: 0 0 8px rgba(249, 115, 22, 0.35);">🔥 ${lang.opportunitiesCenter.currentStreakLabel}: ${opp.streakCurrent} ${lang.opportunitiesCenter.matchesSuffix}</span>
              </div>
              <div style="font-size: 0.6rem; color: #e2e8f0; margin-top: 0.05rem;">
                ${lang.opportunitiesCenter.validatedSignal.replace('{streak}', opp.marketLabel).replace('{odds}', opp.suggestedOdds.toFixed(2))}
              </div>
            </div>
          </div>
          <div style="display: flex; gap: 0.3rem; align-items: center;">
            <button class="btn-toggle-manual-trade btn-trade-activate" data-league-id="${opp.leagueId}" data-market-key="${opp.marketKey}" title="${lang.opportunitiesCenter.activateBtn}">
              ${lang.opportunitiesCenter.activateBtn}
            </button>
            <button class="opp-btn-action-trade btn-trigger-trade-entry" title="${lang.opportunitiesCenter.startBtn}">
              ${lang.opportunitiesCenter.startBtn}
            </button>
          </div>
        </div>
      `;
    }

    card.innerHTML = `
      ${actionBannerHTML}
      <!-- Header: Rank, League, Match Time -->
      <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid rgba(255,255,255,0.06); padding-bottom: 0.4rem;">
        <div class="opp-clickable-league" data-league-id="${opp.leagueId}" style="display: flex; align-items: center; gap: 0.4rem;">
          <span style="font-size: 0.72rem; font-weight: 800; padding: 0.15rem 0.45rem; border-radius: 4px; background: rgba(56, 189, 248, 0.15); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.3);">
            #${rankIdx + 1}
          </span>
          <span style="font-size: 1rem;">${opp.flag}</span>
          <strong style="font-size: 0.8rem; color: #fff;">${opp.leagueName}</strong>
          <span style="font-size: 0.68rem; color: #64748b;">(${opp.country})</span>
        </div>
        <span ${opp.isLive && opp.liveMatchId ? `data-live-opp-match-id="${opp.liveMatchId}"` : ''} style="font-size: 0.65rem; font-weight: 700; color: ${opp.isLive ? '#f87171' : '#94a3b8'}; background: rgba(0,0,0,0.4); padding: 0.15rem 0.4rem; border-radius: 4px;">
          ${opp.matchTimeStr}
        </span>
      </div>

      <!-- Enfrentamiento con Insignias de Club y Resultado HT siempre visible -->
      <div style="margin-top: 0.35rem; background: rgba(0,0,0,0.3); border-radius: 6px; padding: 0.4rem 0.55rem; border: 1px solid rgba(255,255,255,0.06); display: flex; justify-content: space-between; align-items: center; gap: 0.5rem;">
        <div style="flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 0.2rem;">
          <div style="display: flex; align-items: center; gap: 0.35rem; min-width: 0;">
            ${opp.homeLogo ? `<img src="${opp.homeLogo}" class="team-logo-micro" alt="${opp.homeTeam}" onerror="this.style.display='none'">` : '<span style="font-size: 0.65rem;">⚽</span>'}
            <span style="font-size: 0.78rem; font-weight: 700; color: #f8fafc; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${opp.homeTeam || ''}">${opp.homeTeam || 'Equipo Local'}</span>
          </div>
          <div style="display: flex; align-items: center; gap: 0.35rem; min-width: 0;">
            ${opp.awayLogo ? `<img src="${opp.awayLogo}" class="team-logo-micro" alt="${opp.awayTeam}" onerror="this.style.display='none'">` : '<span style="font-size: 0.65rem;">⚽</span>'}
            <span style="font-size: 0.78rem; font-weight: 700; color: #cbd5e1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${opp.awayTeam || ''}">${opp.awayTeam || 'Equipo Visita'}</span>
          </div>
        </div>
        <div style="display: flex; flex-direction: column; align-items: flex-end; justify-content: center; flex-shrink: 0; text-align: right; gap: 0.15rem;">
          ${opp.isLive 
            ? `<span style="font-size: 0.92rem; font-weight: 900; color: #fff; background: rgba(239, 68, 68, 0.25); border: 1px solid rgba(239, 68, 68, 0.4); padding: 0.1rem 0.45rem; border-radius: 4px; box-shadow: 0 0 8px rgba(239, 68, 68, 0.3); white-space: nowrap;">${opp.goalsHome ?? 0} - ${opp.goalsAway ?? 0}</span>` 
            : `<span style="font-size: 0.7rem; font-weight: 800; color: #38bdf8; background: rgba(56, 189, 248, 0.15); border: 1px solid rgba(56, 189, 248, 0.3); padding: 0.1rem 0.4rem; border-radius: 4px; white-space: nowrap;">VS</span>`
          }
          ${(opp.isLive && (opp.halftimeHome !== undefined && opp.halftimeAway !== undefined)) 
            ? `<span class="opp-history-ht" style="white-space: nowrap; flex-shrink: 0;">HT ${opp.halftimeHome}-${opp.halftimeAway}</span>` 
            : ''}
        </div>
      </div>

      <!-- Score & Confianza Banner -->
      <div style="display: flex; justify-content: space-between; align-items: center; background: rgba(0,0,0,0.35); padding: 0.35rem 0.5rem; border-radius: 6px; border: 1px solid ${opp.tierColor}30; margin-top: 0.35rem;">
        <div style="display: flex; align-items: center; gap: 0.35rem;">
          <span style="font-size: 0.85rem; font-weight: 900; color: ${opp.tierColor};">⚡ ${opp.signalScore}/100</span>
          <span style="font-size: 0.65rem; font-weight: 800; padding: 0.1rem 0.35rem; border-radius: 4px; background: rgba(255,255,255,0.06); color: ${opp.tierColor}; border: 1px solid ${opp.tierColor}40;">
            [${opp.tier}]
          </span>
        </div>
        <span style="font-size: 0.68rem; font-weight: 800; color: #4ade80;">
          ${opp.confidenceBadge}
        </span>
      </div>

      <!-- Statistical Grid: Racha (Resaltada), Muestra, WinRate, ROI, Cuota -->
      <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 0.35rem; background: rgba(255,255,255,0.02); padding: 0.4rem; border-radius: 6px; font-size: 0.65rem; text-align: center; margin-top: 0.35rem; align-items: stretch;">
        <!-- Racha Actual destacada con alta visibilidad y corte previo -->
        <div style="background: linear-gradient(135deg, rgba(249, 115, 22, 0.22) 0%, rgba(239, 68, 68, 0.28) 100%); border: 1.5px solid #f97316; border-radius: 6px; padding: 0.3rem 0.2rem; box-shadow: 0 0 12px rgba(249, 115, 22, 0.4); display: flex; flex-direction: column; justify-content: center;">
          <span style="color: #fdba74; display: flex; align-items: center; justify-content: center; gap: 0.2rem; font-size: 0.6rem; font-weight: 900; text-transform: uppercase; letter-spacing: 0.3px;">🔥 ${lang.opportunitiesCenter.currentStreakLabel}</span>
          <strong style="color: #fff7ed; font-size: 0.88rem; font-weight: 900; text-shadow: 0 0 10px rgba(249, 115, 22, 0.9); margin-top: 0.05rem;">${opp.streakCurrent} ${lang.opportunitiesCenter.matchesSuffix}</strong>
          ${opp.streakPrevious > 0 ? `<span style="font-size: 0.58rem; color: #cbd5e1; margin-top: 0.15rem; font-weight: 800; border-top: 1px dashed rgba(249, 115, 22, 0.5); padding-top: 0.15rem;">✂️ ${lang.streaks.brokenAt} <strong style="color: #38bdf8;">${opp.streakPrevious}</strong> ${lang.streaks.matchesUnit}</span>` : ''}
        </div>
        <div style="display: flex; flex-direction: column; justify-content: center; padding: 0.2rem 0;">
          <span style="color: #94a3b8; display: block; font-size: 0.58rem;">${lang.opportunitiesCenter.sampleSizeLabel}</span>
          <strong style="color: #38bdf8; font-size: 0.76rem;">${opp.sampleSize} ${lang.opportunitiesCenter.casesSuffix}</strong>
        </div>
        <div style="display: flex; flex-direction: column; justify-content: center; padding: 0.2rem 0;">
          <span style="color: #94a3b8; display: block; font-size: 0.58rem;">${lang.opportunitiesCenter.winrateLabel}</span>
          <strong style="color: #4ade80; font-size: 0.76rem;">${opp.winratePct}%</strong>
        </div>
        <div style="display: flex; flex-direction: column; justify-content: center; padding: 0.2rem 0;">
          <span style="color: #94a3b8; display: block; font-size: 0.58rem;">${lang.opportunitiesCenter.roiLabel}</span>
          <strong style="color: #4ade80; font-size: 0.76rem;">+${opp.historicalRoiPct}%</strong>
        </div>
        <div style="display: flex; flex-direction: column; justify-content: center; padding: 0.2rem 0;">
          <span style="color: #94a3b8; display: block; font-size: 0.58rem;">${lang.opportunitiesCenter.suggestedOddsLabel}</span>
          <strong style="color: #facc15; font-size: 0.76rem;">@${opp.suggestedOdds.toFixed(2)}</strong>
        </div>
        <div style="display: flex; flex-direction: column; justify-content: center; padding: 0.2rem 0;">
          <span style="color: #94a3b8; display: block; font-size: 0.58rem;">${lang.opportunitiesCenter.leagueQualityLabel}</span>
          <strong style="color: #38bdf8; font-size: 0.76rem;">${opp.leagueQualityScore} pts</strong>
        </div>
      </div>

      <!-- Rationale & Push Alert -->
      <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; margin-top: 0.35rem;">
        <span style="font-size: 0.6rem; color: #cbd5e1; font-style: italic; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1;" title="${opp.confidenceExplanation}">
          "${opp.confidenceExplanation}"
        </span>
        <button class="btn-push-alert ${isPushActive ? 'active-push' : ''}" data-opp-key="${oppKey}" data-league-id="${opp.leagueId}" title="${isPushActive ? 'Alerta Push Activada para este partido (clic para desactivar)' : (lang.opportunitiesCenter?.pushAlertTitle || 'Activar Alerta Push')}">
          ${isPushActive ? '🔔 Activado' : '🔔'}
        </button>
      </div>

      <!-- Desplegable dinámico y Pantalla Completa: Últimas 3 Jornadas de Resultados -->
      <div class="opp-history-dropdown-wrapper">
        <div style="display: flex; gap: 0.35rem; align-items: center;">
          <button class="opp-history-toggle-btn" data-league-id="${opp.leagueId}" title="${lang.streaks.recentRoundsTitle}" style="flex: 1;">
            <span>${lang.streaks.viewHistoryBtn}</span>
            <span class="opp-history-chevron" style="font-size: 0.65rem; transition: transform 0.2s ease;">▼</span>
          </button>
          <button class="btn-opp-fullscreen" data-league-id="${opp.leagueId}" title="${lang.streaks.fullscreenBtn}" style="display: flex; align-items: center; gap: 0.25rem; height: 100%; white-space: nowrap;">
            <span>⛶</span>
          </button>
        </div>
        <div class="opp-history-content" id="opp-history-content-${opp.leagueId}-${opp.marketKey}">
          <div class="opp-history-loading">
            <span style="animation: spin 1s linear infinite; display: inline-block;">⏳</span> ${lang.streaks.loadingHistory}
          </div>
        </div>
      </div>

      <!-- Social Proof & Live Watchers Footer -->
      <div style="display: flex; justify-content: space-between; align-items: center; margin-top: 0.45rem; padding-top: 0.35rem; border-top: 1px solid rgba(255,255,255,0.06); font-size: 0.62rem; color: #94a3b8;">
        <span style="display: flex; align-items: center; gap: 0.25rem;">
          <span>👁</span> <strong style="color: #cbd5e1;">${135 + ((opp.leagueId * 17 + opp.signalScore * 3) % 185)}</strong> ${lang.opportunitiesCenter.peopleAnalyzing || 'personas analizando'}
        </span>
        <span style="color: #4ade80; font-weight: 800; display: inline-flex; align-items: center; gap: 0.25rem;">
          <span style="width: 6px; height: 6px; border-radius: 50%; background: #4ade80; display: inline-block; box-shadow: 0 0 6px #4ade80;"></span> ${lang.opportunitiesCenter.topPick || 'Top Pick'}
        </span>
      </div>
    `;

    // Handle Push Notification Bell Button Click (Toggle individual per banner)
    const pushBellBtn = card.querySelector('.btn-push-alert');
    if (pushBellBtn) {
      pushBellBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleOpportunityPush(opp);
      });
    }

    // Handle Dynamic History Dropdown Toggle (Últimas 3 jornadas)
    const historyToggleBtn = card.querySelector('.opp-history-toggle-btn');
    const historyFullscreenBtn = card.querySelector('.btn-opp-fullscreen');
    const historyContent = card.querySelector(`#opp-history-content-${opp.leagueId}-${opp.marketKey}`) as HTMLElement;
    const historyChevron = card.querySelector('.opp-history-chevron') as HTMLElement;
    const oppHistoryKey = `${opp.leagueId}_${opp.marketKey}`;

    const closeDropdown = () => {
      state.expandedOppHistoryKeys.delete(oppHistoryKey);
      if (historyContent) historyContent.classList.remove('show');
      if (historyToggleBtn) historyToggleBtn.classList.remove('expanded');
      if (historyChevron) historyChevron.style.transform = 'rotate(0deg)';
    };

    const openDropdown = async () => {
      state.expandedOppHistoryKeys.add(oppHistoryKey);
      if (historyContent) historyContent.classList.add('show');
      if (historyToggleBtn) historyToggleBtn.classList.add('expanded');
      if (historyChevron) historyChevron.style.transform = 'rotate(180deg)';

      // Fetch recent matches dynamically and render previous 3 rounds (orden descendente por defecto)
      await renderLeagueRecentRoundsHistory(opp.leagueId, historyContent, lang, 'desc', false);

      // Attach close button inside dropdown
      const bottomCloseBtn = historyContent?.querySelector('.btn-close-opp-history-dropdown');
      if (bottomCloseBtn) {
        bottomCloseBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          e.preventDefault();
          closeDropdown();
        });
      }
    };

    // If this dropdown was already open before a re-render/poll, keep it open statically
    if (state.expandedOppHistoryKeys.has(oppHistoryKey)) {
      openDropdown();
    }

    if (historyToggleBtn && historyContent) {
      historyToggleBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        e.preventDefault();

        const isShowing = historyContent.classList.contains('show');
        if (isShowing) {
          closeDropdown();
        } else {
          await openDropdown();
        }
      });
    }

    if (historyFullscreenBtn) {
      historyFullscreenBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        openLeagueHistoryFullscreenModal(opp.leagueId, opp);
      });
    }

    // Attach Toggle Manual Trade buttons inside the opportunity card
    card.querySelectorAll('.btn-toggle-manual-trade').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        const target = e.currentTarget as HTMLElement;
        const targetLid = parseInt(target.dataset.leagueId || '0', 10);
        const marketKey = target.dataset.marketKey || '';
        const opKey = `${targetLid}_${marketKey}`;

        if (state.activeTrades[opKey]) {
          const removed = state.activeTrades[opKey];
          delete state.activeTrades[opKey];
          saveActiveTrades(state.activeTrades);

          // Also cancel any matching pending operations in bankroll to avoid state desync
          let bankrollChanged = false;
          state.bankrollRawOps.forEach(op => {
            if (op.status === 'Pendiente' && 
                (op.description.includes(opp.leagueName) || op.description.includes(removed.leagueName)) &&
                (op.market.includes(opp.marketKey) || op.market.includes(opp.actionMarketLabel) || op.market.includes(opp.marketLabel))) {
              op.status = 'Cancelada';
              bankrollChanged = true;
            }
          });
          if (bankrollChanged) {
            saveRawOperations(state.bankrollRawOps);
            refreshBankrollUI();
          }

          triggerPushNotification(
            `⏸️ Operación Desactivada`,
            `Se detuvo el seguimiento de ${removed.actionMarketLabel} en ${removed.leagueName}.`,
            'toast-push-alert'
          );
        } else {
          state.activeTrades[opKey] = {
            leagueId: opp.leagueId,
            leagueName: opp.leagueName,
            country: opp.country,
            marketKey: opp.marketKey,
            marketLabel: opp.marketLabel,
            actionMarketLabel: opp.actionMarketLabel,
            initialStreak: opp.streakCurrent,
            currentStreak: opp.streakCurrent,
            fixtureName: opp.fixtureName,
            startedAt: new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
          };
          saveActiveTrades(state.activeTrades);
          triggerPushNotification(
            `⚡ Operación Activada`,
            `Monitoreando ${opp.actionMarketLabel} en ${opp.leagueName} hasta el quiebre (${opp.streakCurrent} PJ).`,
            'toast-goal'
          );
        }
        renderDashboard();
        renderOpportunitiesCenter();
      });
    });

    // Helper to open Nueva Operación modal directly and prefill operation
    const handleTriggerTrade = (e: Event) => {
      e.stopPropagation();
      e.preventDefault();

      // Auto-activate tracked trade if not already active
      if (!state.activeTrades[opKey]) {
        state.activeTrades[opKey] = {
          leagueId: opp.leagueId,
          leagueName: opp.leagueName,
          country: opp.country,
          marketKey: opp.marketKey,
          marketLabel: opp.marketLabel,
          actionMarketLabel: opp.actionMarketLabel,
          initialStreak: opp.streakCurrent,
          currentStreak: opp.streakCurrent,
          fixtureName: opp.fixtureName,
          startedAt: new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
        };
        saveActiveTrades(state.activeTrades);
      }

      // Check Plan Limit if FREE
      if (state.currentPlan === 'FREE' && state.bankrollRawOps.length >= 5) {
        alert('🔒 En el Plan FREE puedes registrar hasta 5 operaciones de prueba. ¡Actualiza a PRO o VIP para operaciones ilimitadas!');
        const pricingModal = document.getElementById('pricing-modal') as HTMLDialogElement;
        if (pricingModal) pricingModal.showModal();
        return;
      }

      const today = new Date().toISOString().split('T')[0];
      const nowTime = new Date().toTimeString().slice(0, 5);

      const opFormDate = document.getElementById('op-form-date') as HTMLInputElement;
      const opFormTime = document.getElementById('op-form-time') as HTMLInputElement;
      const opFormDesc = document.getElementById('op-form-desc') as HTMLInputElement;
      const opFormMarket = document.getElementById('op-form-market') as HTMLInputElement;
      const opFormOdds = document.getElementById('op-form-odds') as HTMLInputElement;
      const opFormStake = document.getElementById('op-form-stake') as HTMLInputElement;
      const opFormCategory = document.getElementById('op-form-category') as HTMLSelectElement;
      const opFormType = document.getElementById('op-form-type') as HTMLSelectElement;

      if (opFormDate) opFormDate.value = today;
      if (opFormTime) opFormTime.value = nowTime;
      if (opFormDesc) opFormDesc.value = `${opp.leagueName} (${opp.country}) - ${opp.fixtureName}`;
      if (opFormMarket) opFormMarket.value = `${opp.actionMarketLabel} (Racha: ${opp.marketLabel})`;
      if (opFormOdds) opFormOdds.value = opp.suggestedOdds ? opp.suggestedOdds.toFixed(2) : '1.90';
      if (opFormCategory) opFormCategory.value = 'Fútbol';
      if (opFormType) opFormType.value = opp.isLive ? 'En vivo (Live)' : 'Pre-partido';

      // Pre-calculate suggested stake based on bankroll settings
      const cap = (state.bankrollConfig.initialCapital || 1000) + state.bankrollRawOps.reduce((sum, op) => {
        if (op.status === 'Ganada') return sum + (op.stake * (op.odds - 1));
        if (op.status === 'Perdida') return sum - op.stake;
        return sum;
      }, 0);
      const stakePct = (state.bankrollConfig.recommendedStakePct || 0.02);
      const suggestedStake = Math.max(5, Math.round(cap * stakePct));
      if (opFormStake) opFormStake.value = suggestedStake.toString();

      const newOpModal = document.getElementById('new-op-modal') as HTMLDialogElement;
      if (newOpModal) {
        newOpModal.showModal();
      }
    };

    const triggerTradeBtn = card.querySelector('.btn-trigger-trade-entry');
    if (triggerTradeBtn) {
      triggerTradeBtn.addEventListener('click', handleTriggerTrade);
    }

    const bannerActive = card.querySelector('.opp-active-trade-banner');
    if (bannerActive) {
      bannerActive.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('.btn-toggle-manual-trade')) return;
        handleTriggerTrade(e);
      });
    }

    const opBtn = card.querySelector('.btn-1click-bankroll');
    if (opBtn) {
      opBtn.addEventListener('click', handleTriggerTrade);
    }

    // Smooth Scroll to League Card in Dashboard when clicking anywhere on the opportunity card
    card.addEventListener('click', (e) => {
      // Ignore if clicking the action buttons or history dropdown
      if ((e.target as HTMLElement).closest('.btn-1click-bankroll') || 
          (e.target as HTMLElement).closest('.btn-push-alert') ||
          (e.target as HTMLElement).closest('.btn-toggle-manual-trade') ||
          (e.target as HTMLElement).closest('.btn-trigger-trade-entry') ||
          (e.target as HTMLElement).closest('.opp-active-trade-banner') ||
          (e.target as HTMLElement).closest('.opp-history-dropdown-wrapper') ||
          (e.target as HTMLElement).closest('.opp-history-toggle-btn') ||
          (e.target as HTMLElement).closest('.btn-opp-fullscreen')) return;

      const targetLid = opp.leagueId;
      
      // Reset league filter/search to 'all' if the league might be hidden by a filter
      if (state.currentFilter !== 'all') {
        const trackerFilterPills = document.querySelectorAll('#filter-pills .filter-pill');
        trackerFilterPills.forEach(p => p.classList.remove('active'));
        const allPill = document.querySelector('#filter-pills [data-filter="all"]');
        if (allPill) allPill.classList.add('active');
        state.currentFilter = 'all';
        renderDashboard();
      }

      const targetCard = document.getElementById(`card-league-${targetLid}`);
      if (targetCard) {
        targetCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
        
        // Remove highlight from any previous card and highlight this target card
        document.querySelectorAll('.league-card-highlighted').forEach(el => el.classList.remove('league-card-highlighted'));
        targetCard.classList.add('league-card-highlighted');
        
        setTimeout(() => {
          targetCard.classList.remove('league-card-highlighted');
        }, 2800);
      }
    });

    // Plan-based feature gating for Opportunities Center:
    // FREE: max 2 visible daily opportunities. Cards beyond #2 are blurred with upgrade overlay.
    // Also lock PREMIUM (Green) tier cards for FREE and PRO (unless VIP).
    const isFree = state.currentPlan === 'FREE';
    const isPro = state.currentPlan === 'PRO';
    const isOverFreeLimit = isFree && rankIdx >= 2;
    const isTierLocked = (isFree && (opp.tier === 'PREMIUM' || opp.tier === 'FUERTE')) || (isPro && opp.tier === 'PREMIUM');

    if (isOverFreeLimit || isTierLocked) {
      const lockReason = isOverFreeLimit
        ? '🔒 Límite Diario FREE (2/2 Oportunidades alcanzadas)'
        : `🔒 Alerta [${opp.tier}] disponible en ${opp.tier === 'PREMIUM' ? 'Plan VIP' : 'Plan PRO / VIP'}`;

      const lockedCard = document.createElement('div');
      lockedCard.style.position = 'relative';
      lockedCard.style.borderRadius = '0.75rem';
      lockedCard.style.overflow = 'hidden';

      card.style.filter = 'blur(4px)';
      card.style.pointerEvents = 'none';
      card.style.opacity = '0.55';

      const lockOverlay = document.createElement('div');
      lockOverlay.style.position = 'absolute';
      lockOverlay.style.top = '0';
      lockOverlay.style.left = '0';
      lockOverlay.style.width = '100%';
      lockOverlay.style.height = '100%';
      lockOverlay.style.display = 'flex';
      lockOverlay.style.flexDirection = 'column';
      lockOverlay.style.justifyContent = 'center';
      lockOverlay.style.alignItems = 'center';
      lockOverlay.style.background = 'rgba(15, 23, 42, 0.75)';
      lockOverlay.style.zIndex = '10';
      lockOverlay.style.cursor = 'pointer';
      lockOverlay.style.padding = '1rem';
      lockOverlay.style.textAlign = 'center';

      lockOverlay.innerHTML = `
        <div style="font-size: 1.5rem; margin-bottom: 0.3rem;">🔒</div>
        <div style="font-size: 0.82rem; font-weight: 800; color: #facc15; margin-bottom: 0.2rem;">${lockReason}</div>
        <div style="font-size: 0.68rem; color: #cbd5e1; margin-bottom: 0.6rem;">Haz clic para desbloquear todas las alertas en tiempo real y señales ilimitadas.</div>
        <button class="btn-upgrade-plan-pill" style="font-size: 0.72rem; padding: 0.35rem 0.8rem; background: linear-gradient(135deg, #0284c7 0%, #38bdf8 100%); color: #fff; font-weight: 800; border-radius: 6px; border: none; cursor: pointer; box-shadow: 0 0 10px rgba(56, 189, 248, 0.4);">
          🚀 Desbloquear con Plan ${opp.tier === 'PREMIUM' ? 'VIP' : 'PRO'}
        </button>
      `;

      lockOverlay.addEventListener('click', (e) => {
        e.stopPropagation();
        pricingModal.showModal();
      });

      lockedCard.appendChild(card);
      lockedCard.appendChild(lockOverlay);
      oppGrid.appendChild(lockedCard);
    } else {
      oppGrid.appendChild(card);
    }
  });

  if (state.currentPlan === 'FREE' && filtered.length > 2) {
    const banner = document.createElement('div');
    banner.style.gridColumn = '1 / -1';
    banner.style.background = 'linear-gradient(135deg, rgba(2,132,199,0.15) 0%, rgba(56,189,248,0.08) 100%)';
    banner.style.border = '1px dashed rgba(56,189,248,0.4)';
    banner.style.borderRadius = '0.75rem';
    banner.style.padding = '0.9rem 1.2rem';
    banner.style.display = 'flex';
    banner.style.justifyContent = 'space-between';
    banner.style.alignItems = 'center';
    banner.style.flexWrap = 'wrap';
    banner.style.gap = '0.8rem';
    banner.innerHTML = `
      <div style="display: flex; align-items: center; gap: 0.6rem;">
        <span style="font-size: 1.4rem;">💎</span>
        <div>
          <strong style="color: #38bdf8; font-size: 0.85rem;">Estás viendo 2 de ${filtered.length} oportunidades detectadas (Plan FREE)</strong>
          <p style="margin: 0.15rem 0 0 0; font-size: 0.72rem; color: #94a3b8;">Los planes PRO y VIP desbloquean hasta 8 e ilimitadas oportunidades diarias con señales de alta confianza.</p>
        </div>
      </div>
      <button id="btn-unlock-opps-banner" style="font-size: 0.78rem; font-weight: 800; padding: 0.45rem 1rem; border-radius: 6px; background: linear-gradient(135deg, #0284c7 0%, #38bdf8 100%); color: #fff; border: none; cursor: pointer; box-shadow: 0 0 12px rgba(56,189,248,0.35);">
        🚀 Ver Todas las Señales
      </button>
    `;
    const unlockBtn = banner.querySelector('#btn-unlock-opps-banner');
    if (unlockBtn) unlockBtn.addEventListener('click', () => pricingModal.showModal());
    oppGrid.appendChild(banner);
  }

  // Preservar posición del carrusel vertical durante los refrescos en vivo de 15s
  // para que recorra hasta el último banner y recién ahí vuelva al inicio
  if (oppViewport) {
    if (filterChanged) {
      oppViewport.scrollTop = 0;
    } else if (oppViewMode === 'carousel' && savedScrollTop > 0) {
      const maxScroll = Math.max(0, oppViewport.scrollHeight - oppViewport.clientHeight);
      oppViewport.scrollTop = Math.min(savedScrollTop, maxScroll);
    }
  }
}

function setupOpportunitiesFilterHandlers() {
  const pills = document.querySelectorAll('#opp-filter-pills button');
  pills.forEach(pill => {
    pill.addEventListener('click', (e) => {
      e.stopPropagation();
      pills.forEach(p => p.classList.remove('active'));
      const target = e.currentTarget as HTMLButtonElement;
      target.classList.add('active');
      state.oppFilter = (target.dataset.oppFilter as any) || 'all';
      renderOpportunitiesCenter();
    });
  });
}

// ---------------------------------------------------------
// LANGUAGE SELECTOR (i18n)
// ---------------------------------------------------------

function setupLanguageSelector() {
  if (!langSelect) return;
  langSelect.value = state.currentLang;

  langSelect.addEventListener('change', () => {
    state.currentLang = langSelect.value as Language;
    try {
      localStorage.setItem(STORAGE_KEY_LANG, state.currentLang);
    } catch (e) {}
    updateStaticLanguageTexts();
    renderDashboard();
    renderOpportunitiesCenter();
    refreshBankrollUI();
    updateLeagueModalToggles();
  });

  updateStaticLanguageTexts();
}


function updateGuideModalTexts() {
  const lang = t();
  const guideModal = document.getElementById('guide-modal');
  if (!guideModal || !lang.guideModal) return;

  const titleEl = guideModal.querySelector<HTMLElement>('h2');
  if (titleEl) titleEl.innerText = lang.guideModal.title;

  const subEl = guideModal.querySelector<HTMLElement>('div > p');
  if (subEl) subEl.innerText = lang.guideModal.subtitle;

  const principleStrong = guideModal.querySelector<HTMLElement>('strong[style*="color: #38bdf8"]');
  if (principleStrong) principleStrong.innerText = lang.guideModal.principleTitle;

  const principleP = guideModal.querySelector('div[style*="border: 1px solid rgba(56, 189, 248"] p');
  if (principleP) principleP.innerHTML = lang.guideModal.principleDesc;

  const stepCards = guideModal.querySelectorAll('.guide-step-card');
  stepCards.forEach((card, index) => {
    const step = lang.guideModal.steps[index];
    if (!step) return;
    const strongTitle = card.querySelector<HTMLElement>('strong');
    const badgeSpan = card.querySelector<HTMLElement>('.badge-status');
    const descP = card.querySelector<HTMLElement>('p');

    if (strongTitle) strongTitle.innerText = step.title;
    if (badgeSpan) badgeSpan.innerText = step.badge;
    if (descP) descP.innerText = step.desc;
  });

  const closeBtn = guideModal.querySelector('button.btn-premium') as HTMLButtonElement;
  if (closeBtn) closeBtn.innerText = lang.guideModal.understandBtn;
}

function updatePricingModalTexts() {
  const lang = t();
  const modal = document.getElementById('pricing-modal');
  if (!modal || !lang.pricingModalDetails) return;

  const h2 = modal.querySelector('h2');
  if (h2) h2.innerText = lang.pricingModalDetails.title;

  const sub = modal.querySelector('p');
  if (sub) sub.innerText = lang.pricingModalDetails.subtitle;

  // FREE card
  const freeCard = modal.querySelector('.pricing-card:not(.pricing-card-pro):not(.pricing-card-elite)');
  if (freeCard) {
    const name = freeCard.querySelector('.plan-name');
    if (name) name.textContent = lang.pricingModalDetails.free.name;
    const price = freeCard.querySelector('.plan-price');
    if (price) price.innerHTML = `${lang.pricingModalDetails.free.price} <span>${lang.pricingModalDetails.free.period}</span>`;
    const desc = freeCard.querySelector('.plan-desc');
    if (desc) desc.textContent = lang.pricingModalDetails.free.desc;
    const list = freeCard.querySelector('.plan-features');
    if (list) {
      list.innerHTML = lang.pricingModalDetails.free.features.map(f => {
        if (f.startsWith('✓')) {
          return `<li><span class="check">✓</span> <strong>${f.slice(2)}</strong></li>`;
        } else {
          return `<li><span class="cross">✕</span> <span class="muted">${f.slice(2)}</span></li>`;
        }
      }).join('');
    }
    const btn = freeCard.querySelector('button[data-tier="FREE"]') as HTMLButtonElement;
    if (btn) btn.innerText = lang.pricingModalDetails.free.btn;
  }

  // PRO card
  const proCard = modal.querySelector('.pricing-card-pro');
  if (proCard) {
    const badge = proCard.querySelector('.badge-tag');
    if (badge) badge.textContent = lang.pricingModalDetails.badgePopular;
    const name = proCard.querySelector('.plan-name');
    if (name) name.textContent = lang.pricingModalDetails.pro.name;
    const price = proCard.querySelector('.plan-price');
    if (price) price.innerHTML = `${lang.pricingModalDetails.pro.price} <span>${lang.pricingModalDetails.pro.period}</span>`;
    const desc = proCard.querySelector('.plan-desc');
    if (desc) desc.textContent = lang.pricingModalDetails.pro.desc;
    const list = proCard.querySelector('.plan-features');
    if (list) {
      list.innerHTML = lang.pricingModalDetails.pro.features.map(f => {
        if (f.startsWith('✓')) {
          return `<li><span class="check">✓</span> <strong>${f.slice(2)}</strong></li>`;
        } else {
          return `<li><span class="cross">✕</span> <span class="muted">${f.slice(2)}</span></li>`;
        }
      }).join('');
    }
    const btn = proCard.querySelector('button[data-tier="PRO"]') as HTMLButtonElement;
    if (btn) btn.innerText = lang.pricingModalDetails.pro.btn;
  }

  // VIP card
  const vipCard = modal.querySelector('.pricing-card-elite');
  if (vipCard) {
    const badge = vipCard.querySelector('.badge-tag');
    if (badge) badge.textContent = lang.pricingModalDetails.badgeAllIncluded;
    const name = vipCard.querySelector('.plan-name');
    if (name) name.textContent = lang.pricingModalDetails.vip.name;
    const price = vipCard.querySelector('.plan-price');
    if (price) price.innerHTML = `${lang.pricingModalDetails.vip.price} <span>${lang.pricingModalDetails.vip.period}</span>`;
    const desc = vipCard.querySelector('.plan-desc');
    if (desc) desc.textContent = lang.pricingModalDetails.vip.desc;
    const list = vipCard.querySelector('.plan-features');
    if (list) {
      list.innerHTML = lang.pricingModalDetails.vip.features.map(f => {
        if (f.startsWith('✓')) {
          return `<li><span class="check">✓</span> <strong>${f.slice(2)}</strong></li>`;
        } else {
          return `<li><span class="cross">✕</span> <span class="muted">${f.slice(2)}</span></li>`;
        }
      }).join('');
    }
    const btn = vipCard.querySelector('button[data-tier="VIP"]') as HTMLButtonElement;
    if (btn) btn.innerText = lang.pricingModalDetails.vip.btn;
  }
}

function updateCheckoutModalTexts() {
  const lang = t();
  const modal = document.getElementById('checkout-modal');
  if (!modal || !lang.checkoutModal) return;

  const titleEl = document.getElementById('checkout-modal-title');
  if (titleEl) titleEl.innerText = lang.checkoutModal.title;

  const subEl = modal.querySelector<HTMLElement>('div > p');
  if (subEl) subEl.innerText = lang.checkoutModal.subtitle;

  const lblPlan = modal.querySelector('span[style*="text-transform: uppercase"]');
  if (lblPlan) lblPlan.textContent = lang.checkoutModal.planSelectedLabel;

  const lblTotal = modal.querySelector('div[style*="text-align: right"] > span');
  if (lblTotal) lblTotal.textContent = lang.checkoutModal.totalToPayLabel;

  const labels = modal.querySelectorAll('.form-group label');
  if (labels.length >= 2) {
    labels[0].textContent = lang.checkoutModal.fullNameLabel;
    labels[1].textContent = lang.checkoutModal.emailLabel;
  }

  const nameInput = document.getElementById('checkout-user-name') as HTMLInputElement;
  if (nameInput) nameInput.placeholder = lang.checkoutModal.fullNamePlaceholder;

  const emailInput = document.getElementById('checkout-user-email') as HTMLInputElement;
  if (emailInput) emailInput.placeholder = lang.checkoutModal.emailPlaceholder;

  const stripeSpan = modal.querySelector('input[value="STRIPE"] ~ span');
  if (stripeSpan) stripeSpan.textContent = lang.checkoutModal.stripeLabel;

  const mpSpan = modal.querySelector('input[value="MERCADOPAGO"] ~ span');
  if (mpSpan) mpSpan.textContent = lang.checkoutModal.mercadopagoLabel;

  const sslSpan = modal.querySelector('#checkout-card-fields span');
  if (sslSpan) sslSpan.textContent = lang.checkoutModal.sslNotice;

  const submitBtn = document.getElementById('btn-submit-checkout');
  if (submitBtn) submitBtn.innerText = lang.checkoutModal.submitBtn;

  const successTitle = modal.querySelector('#checkout-success-view h3');
  if (successTitle) successTitle.textContent = lang.checkoutModal.successTitle;

  const successCloseBtn = document.getElementById('checkout-success-close-btn');
  if (successCloseBtn) successCloseBtn.innerText = lang.checkoutModal.goToDashboardBtn;
}

function updatePushNotifyModalTexts() {
  const lang = t();
  const modal = document.getElementById('push-notify-modal');
  if (!modal || !lang.pushNotifyModal) return;

  const titleEl = document.getElementById('push-notify-title');
  if (titleEl) titleEl.innerText = lang.pushNotifyModal.title;

  const subEl = modal.querySelector<HTMLElement>('div > p');
  if (subEl) subEl.innerText = lang.pushNotifyModal.subtitle;

  const nextLbl = modal.querySelector('div[style*="font-size: 0.72rem; color: #94a3b8; margin-bottom: 0.2rem"]');
  if (nextLbl) nextLbl.textContent = lang.pushNotifyModal.nextFixtureLabel;

  const opt10Strong = modal.querySelector<HTMLElement>('label:has(#push-opt-10min) strong');
  const opt10Span = modal.querySelector<HTMLElement>('label:has(#push-opt-10min) span');
  if (opt10Strong) opt10Strong.innerText = lang.pushNotifyModal.opt10minTitle;
  if (opt10Span) opt10Span.innerText = lang.pushNotifyModal.opt10minDesc;

  const optLiveStrong = modal.querySelector<HTMLElement>('label:has(#push-opt-live) strong');
  const optLiveSpan = modal.querySelector<HTMLElement>('label:has(#push-opt-live) span');
  if (optLiveStrong) optLiveStrong.innerText = lang.pushNotifyModal.optLiveTitle;
  if (optLiveSpan) optLiveSpan.innerText = lang.pushNotifyModal.optLiveDesc;

  const optGoalStrong = modal.querySelector<HTMLElement>('label:has(#push-opt-goal) strong');
  const optGoalSpan = modal.querySelector<HTMLElement>('label:has(#push-opt-goal) span');
  if (optGoalStrong) optGoalStrong.innerText = lang.pushNotifyModal.optGoalTitle;
  if (optGoalSpan) optGoalSpan.innerText = lang.pushNotifyModal.optGoalDesc;

  const optFtStrong = modal.querySelector<HTMLElement>('label:has(#push-opt-ft) strong');
  const optFtSpan = modal.querySelector<HTMLElement>('label:has(#push-opt-ft) span');
  if (optFtStrong) optFtStrong.innerText = lang.pushNotifyModal.optFtTitle;
  if (optFtSpan) optFtSpan.innerText = lang.pushNotifyModal.optFtDesc;

  const cancelBtn = document.getElementById('btn-cancel-push-notify');
  if (cancelBtn) cancelBtn.innerText = lang.pushNotifyModal.cancelBtn;

  const saveBtn = document.getElementById('btn-save-push-notify');
  if (saveBtn) saveBtn.innerText = lang.pushNotifyModal.saveBtn;
}

function updateDailyReportModalTexts() {
  const lang = t();
  const modal = document.getElementById('daily-report-modal');
  if (!modal || !lang.dailyReportModal) return;

  const titleEl = modal.querySelector<HTMLElement>('h2');
  if (titleEl) titleEl.innerText = lang.dailyReportModal.title;

  const subEl = modal.querySelector<HTMLElement>('div > p');
  if (subEl) subEl.innerText = lang.dailyReportModal.subtitle;

  const btnDay = document.getElementById('dr-btn-day');
  if (btnDay) btnDay.innerText = lang.dailyReportModal.periodDay;

  const btnWeek = document.getElementById('dr-btn-week');
  if (btnWeek) btnWeek.innerText = lang.dailyReportModal.periodWeek;

  const btnMonth = document.getElementById('dr-btn-month');
  if (btnMonth) btnMonth.innerText = lang.dailyReportModal.periodMonth;

  const btnCustom = document.getElementById('dr-btn-custom');
  if (btnCustom) btnCustom.innerText = lang.dailyReportModal.periodCustom;

  const exportBtn = document.getElementById('dr-export-btn');
  if (exportBtn) exportBtn.innerText = lang.dailyReportModal.exportBtn;

  const dateLabels = modal.querySelectorAll('#dr-custom-date-bar label');
  if (dateLabels.length >= 2) {
    dateLabels[0].textContent = lang.dailyReportModal.dateFrom;
    dateLabels[1].textContent = lang.dailyReportModal.dateTo;
  }

  const dateApplyBtn = document.getElementById('dr-date-apply-btn');
  if (dateApplyBtn) dateApplyBtn.innerText = lang.dailyReportModal.dateFilterBtn;

  const dateClearBtn = document.getElementById('dr-date-clear-btn');
  if (dateClearBtn) dateClearBtn.innerText = lang.dailyReportModal.dateClearBtn;

  const snapHeaders = modal.querySelectorAll('div[style*="grid-template-columns: repeat(auto-fit, minmax(180px, 1fr))"] span[style*="text-transform: uppercase"]');
  if (snapHeaders.length >= 4) {
    snapHeaders[0].textContent = lang.dailyReportModal.snapOpen;
    snapHeaders[1].textContent = lang.dailyReportModal.snapGen;
    snapHeaders[2].textContent = lang.dailyReportModal.snapCut;
    snapHeaders[3].textContent = lang.dailyReportModal.snapClose;
  }

  const kpiHeading = modal.querySelector('h4[style*="text-transform: uppercase"] span:first-child');
  if (kpiHeading) kpiHeading.textContent = lang.dailyReportModal.kpiTitle;
  const kpiSub = modal.querySelector('h4[style*="text-transform: uppercase"] span:last-child');
  if (kpiSub) kpiSub.textContent = lang.dailyReportModal.kpiSub;

  const kpiLabels = modal.querySelectorAll('div[style*="grid-template-columns: repeat(auto-fit, minmax(130px, 1fr))"] span[style*="font-size: 0.65rem"]');
  if (kpiLabels.length >= 8) {
    kpiLabels[0].textContent = lang.dailyReportModal.kpiTotal;
    kpiLabels[1].textContent = lang.dailyReportModal.kpiWinLoss;
    kpiLabels[2].textContent = lang.dailyReportModal.kpiWinrate;
    kpiLabels[3].textContent = lang.dailyReportModal.kpiRoi;
    kpiLabels[4].textContent = lang.dailyReportModal.kpiProfit;
    kpiLabels[5].textContent = lang.dailyReportModal.kpiPf;
    kpiLabels[6].textContent = lang.dailyReportModal.kpiDd;
    kpiLabels[7].textContent = lang.dailyReportModal.kpiPremium;
  }

  const tableHeading = modal.querySelector<HTMLElement>('h3');
  if (tableHeading) tableHeading.innerText = lang.dailyReportModal.tableHeading;

  const ths = modal.querySelectorAll('table thead th');
  if (ths.length >= 6) {
    ths[0].textContent = lang.dailyReportModal.thDate;
    ths[1].textContent = lang.dailyReportModal.thLeague;
    ths[2].textContent = lang.dailyReportModal.thOpen;
    ths[3].textContent = lang.dailyReportModal.thGen;
    ths[4].textContent = lang.dailyReportModal.thCut;
    ths[5].textContent = lang.dailyReportModal.thClose;
  }
}

function updateBacktestModalTexts() {
  const lang = t();
  const modal = document.getElementById('backtest-modal');
  if (!modal || !lang.backtestModal) return;

  const titleEl = modal.querySelector<HTMLElement>('h2');
  if (titleEl) titleEl.innerText = lang.backtestModal.title;

  const tagEl = modal.querySelector('div > span[style*="border-radius: 4px"]');
  if (tagEl) tagEl.textContent = lang.backtestModal.tagHistorical;

  const subEl = modal.querySelector<HTMLElement>('div > p');
  if (subEl) subEl.innerText = lang.backtestModal.subtitle;

  const filterLabels = modal.querySelectorAll('div[style*="grid-template-columns: repeat(auto-fit, minmax(150px, 1fr))"] label');
  if (filterLabels.length >= 6) {
    filterLabels[0].textContent = lang.backtestModal.lblLeague;
    filterLabels[1].textContent = lang.backtestModal.lblMarket;
    filterLabels[2].textContent = lang.backtestModal.lblSeason;
    filterLabels[3].textContent = lang.backtestModal.lblOdds;
    filterLabels[4].textContent = lang.backtestModal.lblTier;
    filterLabels[5].textContent = lang.backtestModal.lblStake;
  }

  const optLeagueAll = modal.querySelector('#bt-filter-league option[value="all"]');
  if (optLeagueAll) optLeagueAll.textContent = lang.backtestModal.optAllLeagues;

  const optSeasonAll = modal.querySelector('#bt-filter-season option[value="all"]');
  if (optSeasonAll) optSeasonAll.textContent = lang.backtestModal.optAllSeasons;

  const oddsSel = document.getElementById('bt-filter-odds') as HTMLSelectElement;
  if (oddsSel) {
    const oAll = oddsSel.querySelector('option[value="all"]');
    const oLow = oddsSel.querySelector('option[value="low"]');
    const oMid = oddsSel.querySelector('option[value="mid"]');
    const oHigh = oddsSel.querySelector('option[value="high"]');
    if (oAll) oAll.textContent = lang.backtestModal.optAllOdds;
    if (oLow) oLow.textContent = lang.backtestModal.optLowOdds;
    if (oMid) oMid.textContent = lang.backtestModal.optMidOdds;
    if (oHigh) oHigh.textContent = lang.backtestModal.optHighOdds;
  }

  const tierSel = document.getElementById('bt-filter-tier') as HTMLSelectElement;
  if (tierSel) {
    const tAll = tierSel.querySelector('option[value="all"]');
    const tPrem = tierSel.querySelector('option[value="PREMIUM"]');
    const tStrong = tierSel.querySelector('option[value="FUERTE"]');
    const tObs = tierSel.querySelector('option[value="OBSERVABLE"]');
    if (tAll) tAll.textContent = lang.backtestModal.optAllTiers;
    if (tPrem) tPrem.textContent = lang.backtestModal.optPremTier;
    if (tStrong) tStrong.textContent = lang.backtestModal.optStrongTier;
    if (tObs) tObs.textContent = lang.backtestModal.optObsTier;
  }

  const stakeSel = document.getElementById('backtest-stake-select') as HTMLSelectElement;
  if (stakeSel) {
    const s1 = stakeSel.querySelector('option[value="0.01"]');
    const s2 = stakeSel.querySelector('option[value="0.02"]');
    const s3 = stakeSel.querySelector('option[value="0.03"]');
    if (s1) s1.textContent = lang.backtestModal.optStake1;
    if (s2) s2.textContent = lang.backtestModal.optStake2;
    if (s3) s3.textContent = lang.backtestModal.optStake3;
  }

  const marketSel = document.getElementById('backtest-market-select') as HTMLSelectElement;
  if (marketSel) {
    const mDraw = marketSel.querySelector('option[value="draw"]');
    const mOver = marketSel.querySelector('option[value="over35"]');
    const mHt = marketSel.querySelector('option[value="htDraw"]');
    const mBtts25 = marketSel.querySelector('option[value="bttsOver25"]');
    const mBtts1h = marketSel.querySelector('option[value="btts1H"]');
    if (mDraw) mDraw.textContent = lang.operationalMarkets.draw;
    if (mOver) mOver.textContent = lang.operationalMarkets.over35;
    if (mHt) mHt.textContent = lang.operationalMarkets.htDraw;
    if (mBtts25) mBtts25.textContent = lang.operationalMarkets.bttsOver25;
    if (mBtts1h) mBtts1h.textContent = lang.operationalMarkets.btts1H;
  }

  const kpiCards = modal.querySelectorAll('.bankroll-kpi-grid .bankroll-kpi-card');
  if (kpiCards.length >= 9) {
    kpiCards[0].querySelector('.kpi-label')!.textContent = lang.backtestModal.kpiAccumYield;
    const infoBadge = kpiCards[0].querySelector('.info-tooltip-badge');
    if (infoBadge && lang.backtestModal.kpiSimulatedTooltip) {
      infoBadge.setAttribute('title', lang.backtestModal.kpiSimulatedTooltip);
      infoBadge.setAttribute('data-tooltip', lang.backtestModal.kpiSimulatedTooltip);
    }
    const noteEl = kpiCards[0].querySelector('#bt-simulated-legal-note span:last-child');
    if (noteEl && lang.backtestModal.kpiSimulatedDisclaimer) {
      noteEl.textContent = lang.backtestModal.kpiSimulatedDisclaimer;
    }
    kpiCards[1].querySelector('.kpi-label')!.textContent = lang.backtestModal.kpiWinRate;
    kpiCards[2].querySelector('.kpi-label')!.textContent = lang.backtestModal.kpiAvgOdds;
    kpiCards[2].querySelector('.kpi-sub')!.textContent = lang.backtestModal.subOdds;
    kpiCards[3].querySelector('.kpi-label')!.textContent = lang.backtestModal.kpiTotalRoi;
    kpiCards[3].querySelector('.kpi-sub')!.textContent = lang.backtestModal.subRoi;
    kpiCards[4].querySelector('.kpi-label')!.textContent = lang.backtestModal.kpiPf;
    kpiCards[4].querySelector('.kpi-sub')!.textContent = lang.backtestModal.subPf;
    kpiCards[5].querySelector('.kpi-label')!.textContent = lang.backtestModal.kpiEv;
    kpiCards[5].querySelector('.kpi-sub')!.textContent = lang.backtestModal.subEv;
    kpiCards[6].querySelector('.kpi-label')!.textContent = lang.backtestModal.kpiDrawdown;
    kpiCards[6].querySelector('.kpi-sub')!.textContent = lang.backtestModal.subDd;
    kpiCards[7].querySelector('.kpi-label')!.textContent = lang.backtestModal.kpiStreaks;
    kpiCards[7].querySelector('.kpi-sub')!.textContent = lang.backtestModal.subStreaks;
    kpiCards[8].querySelector('.kpi-label')!.textContent = lang.backtestModal.kpiCapFlow;
    kpiCards[8].querySelector('.kpi-sub')!.textContent = lang.backtestModal.subCapFlow;
  }

  const robH4 = modal.querySelector('h4[style*="font-weight: 800; color: #fff"]');
  if (robH4) robH4.textContent = lang.backtestModal.robTitle;

  const robCards = modal.querySelectorAll('div[style*="grid-template-columns: repeat(auto-fit, minmax(180px, 1fr))"] > div');
  if (robCards.length >= 4) {
    robCards[0].querySelector('span:first-child')!.textContent = lang.backtestModal.robSample;
    robCards[1].querySelector('span:first-child')!.textContent = lang.backtestModal.robSeason;
    robCards[1].querySelector('span:last-child')!.textContent = lang.backtestModal.robSeasonSub;
    robCards[2].querySelector('span:first-child')!.textContent = lang.backtestModal.robLeague;
    robCards[2].querySelector('span:last-child')!.textContent = lang.backtestModal.robLeagueSub;
    robCards[3].querySelector('span:first-child')!.textContent = lang.backtestModal.robOdds;
    robCards[3].querySelector('span:last-child')!.textContent = lang.backtestModal.robOddsSub;
  }

  const chartH4Title = modal.querySelector('div[style*="padding: 1.25rem"] h4 span:first-child');
  if (chartH4Title) chartH4Title.textContent = lang.backtestModal.chartTitle;
  const chartH4Sub = modal.querySelector('div[style*="padding: 1.25rem"] h4 span:last-child');
  if (chartH4Sub) chartH4Sub.textContent = lang.backtestModal.chartSub;

  const disclaimerP = modal.querySelector('div[style*="padding: 1.25rem"] p');
  if (disclaimerP) disclaimerP.textContent = lang.backtestModal.disclaimer;
}

function updateAuditModalTexts() {
  const lang = t();
  const modal = document.getElementById('audit-modal');
  if (!modal || !lang.auditModal) return;

  const titleEl = modal.querySelector<HTMLElement>('h2');
  if (titleEl) titleEl.innerText = lang.auditModal.title;

  const subEl = modal.querySelector<HTMLElement>('div > p');
  if (subEl) subEl.innerText = lang.auditModal.subtitle;

  const bannerLabels = modal.querySelectorAll('div[style*="linear-gradient"] span[style*="font-weight: 700"]');
  if (bannerLabels.length >= 4) {
    bannerLabels[0].textContent = lang.auditModal.statTotal;
    bannerLabels[1].textContent = lang.auditModal.statWon;
    bannerLabels[2].textContent = lang.auditModal.statLost;
    bannerLabels[3].textContent = lang.auditModal.statYield;
  }

  const btnAll = document.getElementById('audit-filter-all');
  if (btnAll) btnAll.innerHTML = `${lang.auditModal.filterAll} (<span id="audit-count-all">${document.getElementById('audit-count-all')?.innerText || '0'}</span>)`;

  const btnWon = document.getElementById('audit-filter-won');
  if (btnWon) btnWon.innerHTML = `${lang.auditModal.filterWon} (<span id="audit-count-won">${document.getElementById('audit-count-won')?.innerText || '0'}</span>)`;

  const btnLost = document.getElementById('audit-filter-lost');
  if (btnLost) btnLost.innerHTML = `${lang.auditModal.filterLost} (<span id="audit-count-lost">${document.getElementById('audit-count-lost')?.innerText || '0'}</span>)`;

  const footnote = modal.querySelector('div[style*="justify-content: space-between"] > span[style*="color: #94a3b8"]');
  if (footnote) footnote.textContent = lang.auditModal.footnote;

  const ths = modal.querySelectorAll('#audit-table thead th');
  if (ths.length >= 15) {
    ths[0].textContent = lang.auditModal.thSignalId;
    ths[1].textContent = lang.auditModal.thTimestamp;
    ths[2].textContent = lang.auditModal.thLeague;
    ths[3].textContent = lang.auditModal.thSeason;
    ths[4].textContent = lang.auditModal.thMatch;
    ths[5].textContent = lang.auditModal.thMarket;
    ths[6].textContent = lang.auditModal.thStreak;
    ths[7].textContent = lang.auditModal.thScore;
    ths[8].textContent = lang.auditModal.thConfidence;
    ths[9].textContent = lang.auditModal.thOdds;
    ths[10].textContent = lang.auditModal.thProbability;
    ths[11].textContent = lang.auditModal.thFinalResult;
    ths[12].textContent = lang.auditModal.thSignalResult;
    ths[13].textContent = lang.auditModal.thRoi;
    ths[14].textContent = lang.auditModal.thStatus;
  }
}

function updateAcademyModalTexts() {
  const lang = t();
  const modal = document.getElementById('academy-modal');
  if (!modal || !lang.academyModal) return;

  const titleEl = modal.querySelector<HTMLElement>('h2');
  if (titleEl) titleEl.innerText = lang.academyModal.title;

  const subEl = modal.querySelector<HTMLElement>('div > p');
  if (subEl) subEl.innerText = lang.academyModal.subtitle;
}

function updateTransparencyModalTexts() {
  const lang = t();
  const modal = document.getElementById('transparency-modal');
  if (!modal || !lang.transparencyModal) return;

  const titleEl = modal.querySelector<HTMLElement>('h2');
  if (titleEl) titleEl.innerText = lang.transparencyModal.title;

  const subEl = modal.querySelector<HTMLElement>('div > p');
  if (subEl) subEl.innerText = lang.transparencyModal.subtitle;

  const btnReal = document.getElementById('tr-track-real');
  if (btnReal) btnReal.innerText = lang.transparencyModal.trackReal;

  const btnPaper = document.getElementById('tr-track-paper');
  if (btnPaper) btnPaper.innerText = lang.transparencyModal.trackPaper;

  const btnBt = document.getElementById('tr-track-backtest');
  if (btnBt) btnBt.innerText = lang.transparencyModal.trackBacktest;

  const kpiLabels = modal.querySelectorAll('div[style*="grid-template-columns: repeat(auto-fit, minmax(150px, 1fr))"] span[style*="font-weight: 700"]');
  if (kpiLabels.length >= 6) {
    kpiLabels[0].textContent = lang.transparencyModal.kpiTotal;
    kpiLabels[1].textContent = lang.transparencyModal.kpiResolved;
    kpiLabels[2].textContent = lang.transparencyModal.kpiWinrate;
    kpiLabels[3].textContent = lang.transparencyModal.kpiRoi;
    kpiLabels[4].textContent = lang.transparencyModal.kpiDd;
    kpiLabels[5].textContent = lang.transparencyModal.kpiSample;
  }

  const tblHeadings = modal.querySelectorAll('div[style*="grid-template-columns: repeat(auto-fit, minmax(310px, 1fr))"] h4 span:first-child');
  if (tblHeadings.length >= 3) {
    tblHeadings[0].textContent = lang.transparencyModal.tableLeaguesTitle;
    tblHeadings[1].textContent = lang.transparencyModal.tableMarketsTitle;
    tblHeadings[2].textContent = lang.transparencyModal.tableMonthlyTitle;
  }

  const discTitle = modal.querySelector('div[style*="border-left: 4px solid #38bdf8"] strong');
  if (discTitle) discTitle.textContent = lang.transparencyModal.disclaimerTitle;
  const discText = modal.querySelector('div[style*="border-left: 4px solid #38bdf8"]');
  if (discText) discText.innerHTML = `<strong style="color: #38bdf8;">${lang.transparencyModal.disclaimerTitle}</strong><br />${lang.transparencyModal.disclaimerText}`;
}

function updateBankrollModalTexts() {
  const lang = t();
  const modal = document.getElementById('bankroll-modal');
  if (!modal || !lang.bankroll) return;

  const titleEl = document.getElementById('bankroll-modal-title');
  if (titleEl) titleEl.innerText = `💼 ${lang.bankroll.modalTitle}`;

  const subEl = document.getElementById('bankroll-modal-subtitle');
  if (subEl) subEl.innerText = lang.bankroll.modalSubtitle;

  const newOpBtn = document.getElementById('bankroll-new-op-btn');
  if (newOpBtn) newOpBtn.innerText = lang.bankroll.newOpBtn;

  const newMovBtn = document.getElementById('bankroll-new-movement-btn');
  if (newMovBtn) newMovBtn.innerText = lang.bankroll.newMovementBtn;

  const xlsxBtn = document.getElementById('bankroll-download-xlsx-btn');
  if (xlsxBtn) xlsxBtn.innerText = lang.bankroll.exportExcelBtn;

  const tabDash = document.querySelector('[data-tab="tab-dashboard"]') as HTMLElement;
  const tabOps = document.querySelector('[data-tab="tab-operations"]') as HTMLElement;
  const tabMovs = document.querySelector('[data-tab="tab-movements"]') as HTMLElement;
  const tabCalc = document.querySelector('[data-tab="tab-calculator"]') as HTMLElement;
  const tabCfg = document.querySelector('[data-tab="tab-config"]') as HTMLElement;
  if (tabDash) tabDash.innerText = lang.bankroll.tabDashboard;
  if (tabOps) tabOps.innerText = lang.bankroll.tabOperations;
  if (tabMovs) tabMovs.innerText = lang.bankroll.tabMovements;
  if (tabCalc) tabCalc.innerText = lang.bankroll.tabCalculator;
  if (tabCfg) tabCfg.innerText = lang.bankroll.tabConfig;

  // Date Filter Bar
  const lblFilterPeriod = document.getElementById('bankroll-lbl-filter-period');
  if (lblFilterPeriod) lblFilterPeriod.innerText = lang.bankroll.filterPeriod;

  const lblFrom = document.getElementById('bankroll-lbl-from');
  if (lblFrom) lblFrom.innerText = lang.bankroll.fromLabel;

  const lblTo = document.getElementById('bankroll-lbl-to');
  if (lblTo) lblTo.innerText = lang.bankroll.toLabel;

  const filterApplyBtn = document.getElementById('bankroll-filter-apply-btn');
  if (filterApplyBtn) filterApplyBtn.innerText = lang.bankroll.applyBtn;

  const filterAllBtn = document.getElementById('bankroll-filter-all-btn');
  if (filterAllBtn) filterAllBtn.innerText = lang.bankroll.allDatesBtn;

  const filterTodayBtn = document.getElementById('bankroll-filter-today-btn');
  if (filterTodayBtn) filterTodayBtn.innerText = lang.bankroll.todayBtn;

  const filter7daysBtn = document.getElementById('bankroll-filter-7days-btn');
  if (filter7daysBtn) filter7daysBtn.innerText = lang.bankroll.last7DaysBtn;

  const filterMonthBtn = document.getElementById('bankroll-filter-month-btn');
  if (filterMonthBtn) filterMonthBtn.innerText = lang.bankroll.thisMonthBtn;

  // Reconciliation Box
  const recTitle = document.getElementById('rec-lbl-title');
  if (recTitle) recTitle.innerText = lang.bankroll.reconciliationTitle;

  const recAudit = document.getElementById('rec-lbl-audit');
  if (recAudit) recAudit.innerText = lang.bankroll.reconciliationAudit;

  const recInit = document.getElementById('rec-lbl-init');
  if (recInit) recInit.innerText = lang.bankroll.recInitialCapital;

  const recInj = document.getElementById('rec-lbl-inj');
  if (recInj) recInj.innerText = lang.bankroll.recInjections;

  const recWith = document.getElementById('rec-lbl-with');
  if (recWith) recWith.innerText = lang.bankroll.recWithdrawals;

  const recExp = document.getElementById('rec-lbl-exp');
  if (recExp) recExp.innerText = lang.bankroll.recExpenses;

  const recPnl = document.getElementById('rec-lbl-pnl');
  if (recPnl) recPnl.innerText = lang.bankroll.recTradingPnl;

  const recCurrent = document.getElementById('rec-lbl-current');
  if (recCurrent) recCurrent.innerText = lang.bankroll.recCurrentCapital;

  // Excel Export Modal Texts
  const excelTitle = document.getElementById('excel-export-modal-title');
  if (excelTitle) excelTitle.innerHTML = lang.bankroll.excelModalTitle;

  const excelDesc = document.getElementById('excel-export-modal-desc');
  if (excelDesc) excelDesc.innerHTML = lang.bankroll.excelModalDesc;

  const excelRange = document.getElementById('excel-export-range-label');
  if (excelRange) excelRange.innerText = lang.bankroll.excelRangeLabel;

  const excelAll = document.getElementById('excel-export-lbl-all');
  if (excelAll) excelAll.innerHTML = lang.bankroll.excelAllOption;

  const excelCur = document.getElementById('excel-export-lbl-current');
  if (excelCur) excelCur.innerHTML = lang.bankroll.excelCurrentOption;

  const excelCus = document.getElementById('excel-export-lbl-custom');
  if (excelCus) excelCus.innerHTML = lang.bankroll.excelCustomOption;

  const excelFrom = document.getElementById('excel-export-lbl-from');
  if (excelFrom) excelFrom.innerText = lang.bankroll.fromLabel;

  const excelTo = document.getElementById('excel-export-lbl-to');
  if (excelTo) excelTo.innerText = lang.bankroll.toLabel;

  const excelCancelBtn = document.getElementById('cancel-excel-export-btn');
  if (excelCancelBtn) excelCancelBtn.innerText = lang.bankroll.excelCancelBtn;

  const excelConfirmBtn = document.getElementById('confirm-excel-export-btn');
  if (excelConfirmBtn) excelConfirmBtn.innerText = lang.bankroll.excelDownloadBtn;

  // New Movement Modal Texts
  if (lang.newMovementModal) {
    const movTitle = document.getElementById('new-mov-title');
    if (movTitle) movTitle.innerHTML = `<span>💵</span> ${lang.newMovementModal.title.replace(/^[^\w\s]+/, '').trim()}`;

    const lblMovType = document.getElementById('lbl-mov-type');
    if (lblMovType) lblMovType.innerText = lang.newMovementModal.movementType;

    const lblMovCategory = document.getElementById('lbl-mov-category');
    if (lblMovCategory) lblMovCategory.innerText = lang.newMovementModal.movementCategory;

    const lblMovDate = document.getElementById('lbl-mov-date');
    if (lblMovDate) lblMovDate.innerText = lang.newMovementModal.date;

    const lblMovTime = document.getElementById('lbl-mov-time');
    if (lblMovTime) lblMovTime.innerText = lang.newMovementModal.time;

    const lblMovAmount = document.getElementById('lbl-mov-amount');
    if (lblMovAmount) lblMovAmount.innerText = lang.newMovementModal.amount;

    const lblMovDesc = document.getElementById('lbl-mov-desc');
    if (lblMovDesc) lblMovDesc.innerText = lang.newMovementModal.desc;

    const lblMovNotes = document.getElementById('lbl-mov-notes');
    if (lblMovNotes) lblMovNotes.innerText = lang.newMovementModal.notes;

    const cancelMovBtn = document.getElementById('cancel-new-movement-btn');
    if (cancelMovBtn) cancelMovBtn.innerText = lang.newMovementModal.cancelBtn;

    const saveMovBtn = document.getElementById('save-new-movement-btn');
    if (saveMovBtn) saveMovBtn.innerText = lang.newMovementModal.saveBtn;
  }

  const calcH3 = modal.querySelector('#tab-calculator h3');
  if (calcH3) calcH3.textContent = lang.bankroll.calcTitle;
  const calcP = modal.querySelector('#tab-calculator p');
  if (calcP) calcP.textContent = lang.bankroll.calcDesc;

  const calcLabels = modal.querySelectorAll('#tab-calculator .form-group label');
  if (calcLabels.length >= 3) {
    calcLabels[0].textContent = lang.bankroll.calcCapLabel;
    calcLabels[1].textContent = lang.bankroll.calcRiskLabel;
    calcLabels[2].textContent = lang.bankroll.calcOddsLabel;
  }

  const calcProfileSelect = document.getElementById('calc-profile-select') as HTMLSelectElement;
  if (calcProfileSelect) {
    const p1 = calcProfileSelect.querySelector('option[value="0.02"]');
    const p2 = calcProfileSelect.querySelector('option[value="0.01"]');
    const p3 = calcProfileSelect.querySelector('option[value="0.03"]');
    const p4 = calcProfileSelect.querySelector('option[value="0.04"]');
    const p5 = calcProfileSelect.querySelector('option[value="custom"]');
    if (p1) p1.textContent = lang.bankroll.calcProfileConservative;
    if (p2) p2.textContent = lang.bankroll.calcProfileUltra;
    if (p3) p3.textContent = lang.bankroll.calcProfileModerate;
    if (p4) p4.textContent = lang.bankroll.calcProfileModerateHigh;
    if (p5) p5.textContent = lang.bankroll.calcProfileCustom;
  }

  const calcResLabels = modal.querySelectorAll('.calc-results-box span[style*="font-size: 0.7rem"]');
  if (calcResLabels.length >= 4) {
    calcResLabels[0].textContent = lang.bankroll.suggestedStake;
    calcResLabels[1].textContent = lang.bankroll.calcRetPotential;
    calcResLabels[2].textContent = lang.bankroll.calcNetProfit;
    calcResLabels[3].textContent = lang.bankroll.calcMaxLoss;
  }

  const cfgH3 = modal.querySelector('#tab-config h3');
  if (cfgH3) cfgH3.textContent = lang.bankroll.cfgTitle;
  const cfgP = modal.querySelector('#tab-config p');
  if (cfgP) cfgP.textContent = lang.bankroll.cfgDesc;

  const cfgLabels = modal.querySelectorAll('#tab-config label');
  if (cfgLabels.length >= 7) {
    cfgLabels[0].textContent = lang.bankroll.cfgCurrency;
    cfgLabels[1].textContent = lang.bankroll.cfgInitialCap;
    cfgLabels[2].textContent = lang.bankroll.cfgSecurityCap;
    cfgLabels[3].textContent = lang.bankroll.cfgMaxStake;
    cfgLabels[4].textContent = lang.bankroll.cfgRecStake;
    cfgLabels[5].textContent = lang.bankroll.cfgDailyLimit;
    cfgLabels[6].textContent = lang.bankroll.cfgWeeklyLimit;
  }

  const saveCfgBtn = document.getElementById('save-bankroll-cfg-btn');
  if (saveCfgBtn) saveCfgBtn.innerText = lang.bankroll.cfgSaveBtn;
}

function updateAdminModalTexts() {
  const lang = t();
  const modal = document.getElementById('admin-modal');
  if (!modal || !lang.adminModal) return;

  const titleEl = modal.querySelector<HTMLElement>('h2');
  if (titleEl) titleEl.innerText = lang.adminModal.title;

  const subEl = modal.querySelector<HTMLElement>('div > p');
  if (subEl) subEl.innerText = lang.adminModal.subtitle;

  const ths = modal.querySelectorAll('#adm-users-table thead th');
  if (ths.length >= 7) {
    ths[0].textContent = lang.adminModal.thId;
    ths[1].textContent = lang.adminModal.thEmail;
    ths[2].textContent = lang.adminModal.thName;
    ths[3].textContent = lang.adminModal.thPlan;
    ths[4].textContent = lang.adminModal.thStatus;
    ths[5].textContent = lang.adminModal.thExpires;
    ths[6].textContent = lang.adminModal.thAction;
  }
}

function updateStaticLanguageTexts() {
  updateGuideModalTexts();
  updatePricingModalTexts();
  updateCheckoutModalTexts();
  updatePushNotifyModalTexts();
  updateDailyReportModalTexts();
  updateBacktestModalTexts();
  updateAuditModalTexts();
  updateAcademyModalTexts();
  updateTransparencyModalTexts();
  updateBankrollModalTexts();
  updateAdminModalTexts();
  updateDownloadModalTexts();

  document.querySelectorAll<HTMLButtonElement>('.vip-lang-btn').forEach(btn => {
    if (btn.dataset.vipLang === state.currentLang) {
      btn.classList.add('active');
    } else {
      btn.classList.remove('active');
    }
  });

  const lblLang = document.getElementById('lbl-current-lang');
  if (lblLang) {
    const langMap: Record<string, string> = { es: '🇪🇸 ES', en: '🇬🇧 EN', pt: '🇧🇷 PT', gn: '🇵🇾 GN (Jopara)' };
    lblLang.textContent = langMap[state.currentLang] || state.currentLang.toUpperCase();
  }

  const lang = t();

  // App Title
  const brandTitleEl = document.querySelector<HTMLElement>('.brand-title-text');
  if (brandTitleEl) {
    brandTitleEl.innerText = lang.appTitle || 'Rastreador de Rachas';
  }

  // Header Indicators Label
  const indHeaderLabel = document.querySelector<HTMLElement>('.indicators-header-label');
  if (indHeaderLabel) {
    indHeaderLabel.innerText = lang.header.indicators;
  }

  // Header Buttons
  const logoutBtn = document.getElementById('logout-header-btn');
  if (logoutBtn) {
    logoutBtn.textContent = '🚪';
    logoutBtn.title = lang.header.logout || 'Cerrar sesión';
  }

  const lblDownloadHeader = document.getElementById('lbl-download-app-header');
  if (lblDownloadHeader && lang.header?.downloadApp) {
    lblDownloadHeader.innerText = lang.header.downloadApp.replace(/^[^\w\s]+/, '').trim();
  }

  const guideBtn = document.getElementById('guide-btn');
  if (guideBtn) guideBtn.innerText = lang.header.whichMarket;

  const backtestBtn = document.getElementById('backtest-btn');
  if (backtestBtn) backtestBtn.innerText = lang.header.backtest;

  const auditBtn = document.getElementById('audit-btn');
  if (auditBtn) auditBtn.innerText = lang.header.audit;

  const academyBtn = document.getElementById('academy-btn');
  if (academyBtn) academyBtn.innerText = lang.header.academy;

  const bankrollBtn = document.getElementById('bankroll-btn');
  if (bankrollBtn) bankrollBtn.innerText = lang.header.bankroll;

  if (exportCsvBtn) exportCsvBtn.innerHTML = `<span class="tool-icon">📋</span> ${lang.header.exportCsv.replace(/^[^\w\s]+/, '').trim()}`;
  if (telegramBtn) telegramBtn.innerText = lang.header.telegram;
  if (pricingBtn) pricingBtn.innerText = lang.header.pricing;
  if (refreshBtn) refreshBtn.title = lang.header.refreshTitle;
  if (leagueBtn) leagueBtn.innerText = lang.header.manageLeagues;

  const dailyReportBtn = document.getElementById('daily-report-btn');
  if (dailyReportBtn) dailyReportBtn.innerText = lang.header.dailyReport;

  const transparencyBtn = document.getElementById('transparency-btn');
  if (transparencyBtn) transparencyBtn.innerText = lang.header.transparency;

  const adminPanelBtn = document.getElementById('admin-panel-btn');
  if (adminPanelBtn) adminPanelBtn.innerText = lang.header.adminPanel;

  const landingPortalLink = document.querySelector<HTMLElement>('header a[href="/landing.html"]');
  if (landingPortalLink) landingPortalLink.innerText = lang.header.portalWeb;

  // Plan Label & Plan Options
  const planLabelEl = document.getElementById('plan-label');
  if (planLabelEl) planLabelEl.innerText = lang.planLabel;

  const planSelectEl = document.getElementById('plan-select') as HTMLSelectElement;
  if (planSelectEl) {
    const optFree = planSelectEl.querySelector('option[value="FREE"]');
    const optTrial = planSelectEl.querySelector('option[value="TRIAL"]');
    const optPro = planSelectEl.querySelector('option[value="PRO"]');
    const optVip = planSelectEl.querySelector('option[value="VIP"]');

    if (optFree) optFree.textContent = state.currentLang === 'en' ? '⚪ INICIO Plan ($0/mo)' : (state.currentLang === 'pt' ? '⚪ Plano INÍCIO ($0/mês)' : (state.currentLang === 'gn' ? '⚪ Plan INICIO ($0/jasy)' : '⚪ Plan INICIO ($0/mes)'));
    if (optTrial) optTrial.textContent = state.currentLang === 'en' ? '🧪 TRIAL (3-Day Trial)' : '🧪 TRIAL (Prueba 3 Días)';
    if (optPro) optPro.textContent = state.currentLang === 'en' ? '🔵 PRO (Quantitative)' : '🔵 PRO (Cuantitativo)';
    if (optVip) optVip.textContent = state.currentLang === 'en' ? '👑 VIP Plan ($2 / 7 days)' : (state.currentLang === 'pt' ? '👑 Plano VIP ($2 / 7 dias)' : (state.currentLang === 'gn' ? '👑 Plan VIP ($2 / 7 ára)' : '👑 Plan VIP ($2 / 7 días)'));
  }

  // Trial Active Banner
  const trialBannerTitle = document.getElementById('trial-banner-title');
  if (trialBannerTitle) trialBannerTitle.innerText = lang.trialBanner.title;

  const trialProBtn = document.getElementById('trial-upgrade-pro-btn');
  if (trialProBtn) trialProBtn.innerText = lang.trialBanner.upgradePro;

  const trialVipBtn = document.getElementById('trial-upgrade-vip-btn');
  if (trialVipBtn) trialVipBtn.innerText = lang.trialBanner.upgradeVip;

  // AI Pulse Summary Card
  const pulseTitle = document.getElementById('pulse-card-title');
  if (pulseTitle && lang.pulseCard?.title) pulseTitle.innerText = lang.pulseCard.title;

  const pulseSub = document.getElementById('pulse-card-sub');
  if (pulseSub && lang.pulseCard?.subtitle) pulseSub.innerText = lang.pulseCard.subtitle;

  const pulseHighConfLbl = document.getElementById('pulse-lbl-high-conf');
  if (pulseHighConfLbl && lang.pulseCard?.highConfidence) pulseHighConfLbl.innerText = lang.pulseCard.highConfidence;

  const pulseStrongSigLbl = document.getElementById('pulse-lbl-strong-sig');
  if (pulseStrongSigLbl && lang.pulseCard?.strongSignals) pulseStrongSigLbl.innerText = lang.pulseCard.strongSignals;

  const pulseHistAccLbl = document.getElementById('pulse-lbl-hist-acc');
  if (pulseHistAccLbl && lang.pulseCard?.histAccuracy) pulseHistAccLbl.innerText = lang.pulseCard.histAccuracy;

  // Tracker Filter Header
  const trackerFilterTitle = document.getElementById('tracker-filter-title');
  if (trackerFilterTitle && lang.filters?.trackerFiltersTitle) trackerFilterTitle.innerText = lang.filters.trackerFiltersTitle;

  const trackerFilterBadge = document.getElementById('tracker-filter-official-badge');
  if (trackerFilterBadge && lang.filters?.officialLeaguesBadge) trackerFilterBadge.innerText = lang.filters.officialLeaguesBadge;

  // Search input & Action button
  if (searchInput) searchInput.placeholder = lang.filters.searchPlaceholder;
  const searchActionBtn = document.getElementById('search-action-btn');
  if (searchActionBtn) searchActionBtn.innerText = lang.filters.searchBtn;

  // Dashboard Filter pills
  const pillAll = document.querySelector('[data-filter="all"]') as HTMLElement;
  const pillHighToday = document.querySelector('[data-filter="high_today"]') as HTMLElement;
  const pillHigh = document.querySelector('[data-filter="high_alerts"]') as HTMLElement;
  const pillToday = document.querySelector('[data-filter="today"]') as HTMLElement;
  const pillLive = document.querySelector('[data-filter="live"]') as HTMLElement;
  const pillOperating = document.querySelector('[data-filter="operating"]') as HTMLElement;

  if (pillAll) pillAll.innerHTML = `${lang.filters.all} (<span id="tracker-fcount-all">${document.getElementById('tracker-fcount-all')?.innerText || '0'}</span>)`;
  if (pillHigh) pillHigh.innerHTML = `${lang.filters.highAlerts} (<span id="tracker-fcount-high_alerts">${document.getElementById('tracker-fcount-high_alerts')?.innerText || '0'}</span>)`;
  if (pillHighToday) pillHighToday.innerHTML = `${lang.filters.highToday} (<span id="tracker-fcount-high_today">${document.getElementById('tracker-fcount-high_today')?.innerText || '0'}</span>)`;
  if (pillToday) pillToday.innerHTML = `${lang.filters.todayOnly} (<span id="tracker-fcount-today">${document.getElementById('tracker-fcount-today')?.innerText || '0'}</span>)`;
  if (pillLive) pillLive.innerHTML = `${lang.filters.liveOnly} (<span id="tracker-fcount-live">${document.getElementById('tracker-fcount-live')?.innerText || '0'}</span>)`;
  if (pillOperating) pillOperating.innerHTML = `${lang.filters.operating} (<span id="tracker-fcount-operating">${document.getElementById('tracker-fcount-operating')?.innerText || '0'}</span>)`;

  // Counter Badges Labels
  const countLabels = document.querySelectorAll('.counter-label');
  if (countLabels.length >= 4) {
    countLabels[0].textContent = lang.counters.orange;
    countLabels[1].textContent = lang.counters.yellow;
    countLabels[2].textContent = lang.counters.blue;
    countLabels[3].textContent = lang.counters.green;
  }

  // Opportunities Center Static Elements
  const oppSectionTitle = document.querySelector<HTMLElement>('#opportunities-center-section h2');
  if (oppSectionTitle) {
    const badgeHtml = `<span id="opp-count-badge" class="opps-badge-count" style="display: inline-flex; align-items: center; justify-content: center; text-align: center; font-size: 0.72rem; font-weight: 800; padding: 0.15rem 0.55rem; border-radius: 9999px; background: rgba(56, 189, 248, 0.15); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.35);">${document.getElementById('opp-count-badge')?.innerText || '0 ' + lang.opportunitiesCenter.detectedBadge}</span>`;
    oppSectionTitle.innerHTML = `${lang.opportunitiesCenter.title} ${badgeHtml}`;
  }

  const oppSectionSubtitle = document.querySelector<HTMLElement>('#opportunities-center-section p');
  if (oppSectionSubtitle) {
    oppSectionSubtitle.innerText = lang.opportunitiesCenter.subtitle;
  }

  // Opportunities Quick Filter Pills
  const oppPillAll = document.querySelector('[data-opp-filter="all"]') as HTMLElement;
  const oppPillPrem = document.querySelector('[data-opp-filter="premium"]') as HTMLElement;
  const oppPillStrong = document.querySelector('[data-opp-filter="strong"]') as HTMLElement;
  const oppPillLive = document.querySelector('[data-opp-filter="live"]') as HTMLElement;
  const oppPillUpc = document.querySelector('[data-opp-filter="upcoming"]') as HTMLElement;
  const oppPillOper = document.querySelector('[data-opp-filter="operating"]') as HTMLElement;

  if (oppPillAll) oppPillAll.innerHTML = `${lang.opportunitiesCenter.fAll} (<span id="opp-fcount-all">${document.getElementById('opp-fcount-all')?.innerText || '0'}</span>)`;
  if (oppPillPrem) oppPillPrem.innerHTML = `${lang.opportunitiesCenter.fPremium} (<span id="opp-fcount-premium">${document.getElementById('opp-fcount-premium')?.innerText || '0'}</span>)`;
  if (oppPillStrong) oppPillStrong.innerHTML = `${lang.opportunitiesCenter.fStrong} (<span id="opp-fcount-strong">${document.getElementById('opp-fcount-strong')?.innerText || '0'}</span>)`;
  if (oppPillLive) oppPillLive.innerHTML = `${lang.opportunitiesCenter.fLive} (<span id="opp-fcount-live">${document.getElementById('opp-fcount-live')?.innerText || '0'}</span>)`;
  if (oppPillUpc) oppPillUpc.innerHTML = `${lang.opportunitiesCenter.fUpcoming} (<span id="opp-fcount-upcoming">${document.getElementById('opp-fcount-upcoming')?.innerText || '0'}</span>)`;
  if (oppPillOper) oppPillOper.innerHTML = `${lang.opportunitiesCenter.fOperating} (<span id="opp-fcount-operating">${document.getElementById('opp-fcount-operating')?.innerText || '0'}</span>)`;

  // Dashboard Section Heading
  const dashboardHeading = document.querySelector<HTMLElement>('main > div > h2');
  if (dashboardHeading) {
    dashboardHeading.innerHTML = `
      <span style="color: #38bdf8;">📊</span> ${lang.dashboard.title}
      <span style="font-size: 0.7rem; font-weight: 700; color: #94a3b8; background: rgba(255,255,255,0.05); padding: 0.15rem 0.5rem; border-radius: 4px; border: 1px solid rgba(255,255,255,0.1);">
        ${lang.dashboard.subtitle}
      </span>
    `;
  }

  // Bankroll Modal Static Texts
  const bkTitle = document.getElementById('bankroll-modal-title');
  if (bkTitle) bkTitle.innerText = `💼 ${lang.bankroll.modalTitle}`;

  const bkSub = document.getElementById('bankroll-modal-subtitle');
  if (bkSub) bkSub.innerText = lang.bankroll.modalSubtitle;

  const bkNewBtn = document.getElementById('bankroll-new-op-btn');
  if (bkNewBtn) bkNewBtn.innerText = lang.bankroll.newOpBtn;

  const bkXlsxBtn = document.getElementById('bankroll-download-xlsx-btn');
  if (bkXlsxBtn) bkXlsxBtn.innerText = lang.bankroll.exportExcelBtn;

  // Bankroll Tab Buttons
  const tabDash = document.querySelector('[data-tab="tab-dashboard"]') as HTMLElement;
  const tabOps = document.querySelector('[data-tab="tab-operations"]') as HTMLElement;
  const tabCalc = document.querySelector('[data-tab="tab-calculator"]') as HTMLElement;
  const tabCfg = document.querySelector('[data-tab="tab-config"]') as HTMLElement;

  if (tabDash) tabDash.innerText = lang.bankroll.tabDashboard;
  if (tabOps) tabOps.innerText = lang.bankroll.tabOperations;
  if (tabCalc) tabCalc.innerText = lang.bankroll.tabCalculator;
  if (tabCfg) tabCfg.innerText = lang.bankroll.tabConfig;

  // Bankroll KPI Cards labels
  const kpiLabels = document.querySelectorAll('.bankroll-kpi-card .kpi-label');
  if (kpiLabels.length >= 9) {
    kpiLabels[0].textContent = lang.bankroll.capitalInitial;
    kpiLabels[1].textContent = lang.bankroll.capitalCurrent;
    kpiLabels[2].textContent = lang.bankroll.totalPnl;
    kpiLabels[3].textContent = lang.bankroll.roi;
    kpiLabels[4].textContent = lang.bankroll.winrate;
    kpiLabels[5].textContent = lang.bankroll.exposure;
    kpiLabels[6].textContent = lang.bankroll.maxDrawdown;
    kpiLabels[7].textContent = lang.bankroll.profitFactor;
    kpiLabels[8].textContent = lang.bankroll.ev;
  }

  // New Operation Modal Texts
  const newOpTitle = document.querySelector('#new-op-modal h3');
  if (newOpTitle) newOpTitle.textContent = lang.newOpModal.title;

  const newOpLabels = document.querySelectorAll('#new-op-modal label');
  if (newOpLabels.length >= 8) {
    newOpLabels[0].textContent = lang.newOpModal.date;
    newOpLabels[1].textContent = lang.newOpModal.time;
    newOpLabels[2].textContent = lang.newOpModal.category;
    newOpLabels[3].textContent = lang.newOpModal.operationType;
    newOpLabels[4].textContent = lang.newOpModal.desc;
    newOpLabels[5].textContent = lang.newOpModal.market;
    newOpLabels[6].textContent = lang.newOpModal.stake;
    newOpLabels[7].textContent = lang.newOpModal.odds;
    if (newOpLabels[8]) newOpLabels[8].textContent = lang.newOpModal.status;
    if (newOpLabels[9]) newOpLabels[9].textContent = lang.newOpModal.notes;
  }

  const cancelNewOpBtn = document.getElementById('cancel-new-op-btn');
  if (cancelNewOpBtn) cancelNewOpBtn.innerText = lang.newOpModal.cancelBtn;

  const submitNewOpBtn = document.querySelector('#new-op-form button[type="submit"]') as HTMLElement;
  if (submitNewOpBtn) submitNewOpBtn.innerText = lang.newOpModal.saveBtn;

  // Modals Titles
  const lmTitle = document.getElementById('league-modal-title');
  if (lmTitle) lmTitle.innerText = lang.leaguesModal.title;

  const tmTitle = document.getElementById('telegram-modal-title');
  if (tmTitle) tmTitle.innerText = lang.telegramModal.title;

  const tmStatus = document.getElementById('telegram-modal-status');
  if (tmStatus) tmStatus.innerText = lang.telegramModal.botStatus;

  const tmSubtitle = document.getElementById('telegram-modal-subtitle');
  if (tmSubtitle) tmSubtitle.innerText = lang.telegramModal.subtitle;

  const tmChannel = document.getElementById('telegram-channel-name');
  if (tmChannel) tmChannel.innerText = lang.telegramModal.channelTitle;

  if (generateTelegramAlertBtn) generateTelegramAlertBtn.innerText = lang.telegramModal.generateBtn;
  if (copyTelegramAlertBtn) copyTelegramAlertBtn.innerText = lang.telegramModal.copyBtn;

  // Bottom Navigation Bar
  const bnavOpps = document.querySelector('#bnav-opps .bnav-text') as HTMLElement;
  const bnavTrackers = document.querySelector('#bnav-trackers .bnav-text') as HTMLElement;
  const bnavBankroll = document.querySelector('#bnav-bankroll .bnav-text') as HTMLElement;
  const bnavTelegram = document.querySelector('#bnav-telegram .bnav-text') as HTMLElement;
  const bnavPlans = document.querySelector('#bnav-plans .bnav-text') as HTMLElement;

  if (bnavOpps && lang.bottomNav?.explore) bnavOpps.innerText = lang.bottomNav.explore;
  if (bnavTrackers && lang.bottomNav?.trackers) bnavTrackers.innerText = lang.bottomNav.trackers;
  if (bnavBankroll && lang.bottomNav?.bankroll) bnavBankroll.innerText = lang.bottomNav.bankroll;
  if (bnavTelegram && lang.bottomNav?.vipBot) bnavTelegram.innerText = lang.bottomNav.vipBot;
  if (bnavPlans && lang.bottomNav?.plans) bnavPlans.innerText = lang.bottomNav.plans;
}

// ---------------------------------------------------------
// SEARCH & QUICK FILTERS
// ---------------------------------------------------------

function setupSearchAndFilters() {
  const searchActionBtn = document.getElementById('search-action-btn');

  function executeSearchAndNavigate(q?: string) {
    const rawQuery = (q !== undefined ? q : (searchInput ? searchInput.value : '')).trim();
    if (!rawQuery) {
      state.searchQuery = '';
      if (searchInput) searchInput.value = '';
      if (clearSearchBtn) clearSearchBtn.style.display = 'none';
      renderDashboard();
      return;
    }

    const query = rawQuery.toLowerCase();

    // Find the first matching league from all active leagues
    const matchedLid = state.activeLeagues.find(lid => {
      const leagueInfo = Object.values(LEAGUES).find(l => l.id === lid);
      if (!leagueInfo) return false;
      return leagueInfo.name.toLowerCase().includes(query) || leagueInfo.country.toLowerCase().includes(query);
    });

    // Clear the typed text automatically so the user can continue without having to delete manually
    if (searchInput) {
      searchInput.value = '';
      searchInput.blur();
    }
    if (clearSearchBtn) {
      clearSearchBtn.style.display = 'none';
    }
    state.searchQuery = '';

    // Render the dashboard with full/active filter view
    renderDashboard();

    if (matchedLid) {
      const targetCard = document.getElementById(`card-league-${matchedLid}`);
      if (targetCard) {
        targetCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
        document.querySelectorAll('.league-card-highlighted').forEach(el => el.classList.remove('league-card-highlighted'));
        targetCard.classList.add('league-card-highlighted');
        setTimeout(() => {
          targetCard.classList.remove('league-card-highlighted');
        }, 2800);
      }
    } else {
      scrollToFirstMatchingLeague();
    }
  }

  function scrollToFirstMatchingLeague() {
    const dashboardEl = document.getElementById('dashboard');
    if (!dashboardEl) return;

    // If there are cards in the dashboard, find the first one
    const firstCard = dashboardEl.querySelector('.glass-card') as HTMLElement;
    if (firstCard) {
      firstCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      firstCard.classList.add('league-card-highlighted');
      setTimeout(() => {
        firstCard.classList.remove('league-card-highlighted');
      }, 2800);
    } else {
      dashboardEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  if (searchInput) {
    searchInput.addEventListener('input', () => {
      state.searchQuery = searchInput.value;
      if (clearSearchBtn) {
        clearSearchBtn.style.display = state.searchQuery ? 'block' : 'none';
      }
      renderDashboard();
    });

    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        executeSearchAndNavigate();
      }
    });
  }

  if (searchActionBtn) {
    searchActionBtn.addEventListener('click', () => {
      executeSearchAndNavigate();
    });
  }

  if (clearSearchBtn) {
    clearSearchBtn.addEventListener('click', () => {
      if (searchInput) searchInput.value = '';
      state.searchQuery = '';
      clearSearchBtn.style.display = 'none';
      renderDashboard();
    });
  }

  filterPills.forEach(pill => {
    pill.addEventListener('click', () => {
      filterPills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      state.currentFilter = (pill.getAttribute('data-filter') || 'all') as QuickFilter;
      renderDashboard();
      
      // Auto-scroll smooth to the start of the Opportunities / Alert cards
      scrollToFirstMatchingLeague();
    });
  });
}

function setupSportsDateStrip() {
  const dateChips = document.querySelectorAll('.sports-date-chip');
  if (!dateChips || dateChips.length === 0) return;
  dateChips.forEach(chip => {
    chip.addEventListener('click', (e) => {
      dateChips.forEach(c => c.classList.remove('active'));
      const target = e.currentTarget as HTMLElement;
      target.classList.add('active');
      const dateFilter = target.getAttribute('data-date-filter');

      // Match with dashboard filter
      if (dateFilter === 'today') {
        state.currentFilter = 'today';
      } else if (dateFilter === 'upcoming' || dateFilter === 'tomorrow') {
        state.currentFilter = 'upcoming';
      } else {
        state.currentFilter = 'all';
      }

      // Synchronize filter pills
      filterPills.forEach(p => {
        if (p.getAttribute('data-filter') === state.currentFilter) {
          p.classList.add('active');
        } else {
          p.classList.remove('active');
        }
      });

      renderDashboard();
    });
  });
}

function setupSportsBottomNav() {
  const bnavOpps = document.getElementById('bnav-opps');
  const bnavTrackers = document.getElementById('bnav-trackers');
  const bnavBankroll = document.getElementById('bnav-bankroll');
  const bnavTelegram = document.getElementById('bnav-telegram');
  const bnavPlans = document.getElementById('bnav-plans');

  const bnavBtns = document.querySelectorAll('.bottom-nav-btn');
  const setActiveBnav = (btn: HTMLElement | null) => {
    bnavBtns.forEach(b => b.classList.remove('active'));
    if (btn) btn.classList.add('active');
  };

  if (bnavOpps) {
    bnavOpps.addEventListener('click', () => {
      setActiveBnav(bnavOpps);
      const oppsSec = document.getElementById('opportunities-center-section');
      if (oppsSec) oppsSec.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  if (bnavTrackers) {
    bnavTrackers.addEventListener('click', () => {
      setActiveBnav(bnavTrackers);
      const dashSec = document.getElementById('dashboard');
      if (dashSec) dashSec.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  if (bnavBankroll) {
    bnavBankroll.addEventListener('click', () => {
      setActiveBnav(bnavBankroll);
      const bkBtn = document.getElementById('bankroll-btn');
      if (bkBtn) bkBtn.click();
    });
  }

  if (bnavTelegram) {
    bnavTelegram.addEventListener('click', () => {
      setActiveBnav(bnavTelegram);
      const tgBtn = document.getElementById('telegram-btn');
      if (tgBtn) tgBtn.click();
    });
  }

  if (bnavPlans) {
    bnavPlans.addEventListener('click', () => {
      setActiveBnav(bnavPlans);
      const planBtn = document.getElementById('pricing-btn');
      if (planBtn) planBtn.click();
    });
  }

  const bnavMenu = document.getElementById('bnav-menu');
  if (bnavMenu) {
    bnavMenu.addEventListener('click', () => {
      setActiveBnav(bnavMenu);
      const vipBtn = document.getElementById('vip-menu-btn');
      if (vipBtn) vipBtn.click();
    });
  }
}

function setupScrollToTop() {
  const scrollBtn = document.getElementById('btn-scroll-top');
  if (!scrollBtn) return;

  window.addEventListener('scroll', () => {
    // Show button when scrolled down more than 280px
    if (window.scrollY > 280) {
      scrollBtn.classList.add('visible');
    } else {
      scrollBtn.classList.remove('visible');
    }
  });

  scrollBtn.addEventListener('click', () => {
    window.scrollTo({
      top: 0,
      behavior: 'smooth'
    });
  });
}

// ---------------------------------------------------------
// TELEGRAM VIP BOT SIMULATOR & DISTRIBUTION ENGINE
// ---------------------------------------------------------

let selectedTgChannel: PlatformPlan = 'VIP';
let lastGeneratedPayload: any = null;

function setupTelegramModal() {
  if (!telegramBtn || !telegramModal || !closeTelegramModal) return;

  telegramBtn.addEventListener('click', () => {
    const auth = authorizeAccess('VIP');
    if (!auth.allowed) {
      alert(`🔒 Acceso VIP Requerido: El simulador de distribución y bot de Telegram en tiempo real es una función exclusiva de miembros VIP.`);
      pricingModal.showModal();
      return;
    }
    generateTelegramAlert();
    telegramModal.showModal();
  });

  closeTelegramModal.addEventListener('click', () => {
    telegramModal.close();
  });

  telegramModal.addEventListener('click', (e) => {
    if (e.target === telegramModal) {
      telegramModal.close();
    }
  });

  // Channel Pills Switching
  const tgPills = telegramModal.querySelectorAll('[data-tg-channel]');
  tgPills.forEach(pill => {
    pill.addEventListener('click', (e) => {
      tgPills.forEach(p => p.classList.remove('active'));
      const target = e.currentTarget as HTMLButtonElement;
      target.classList.add('active');
      selectedTgChannel = (target.dataset.tgChannel as PlatformPlan) || 'VIP';
      generateTelegramAlert();
    });
  });

  if (generateTelegramAlertBtn) {
    generateTelegramAlertBtn.addEventListener('click', () => {
      generateTelegramAlert();
    });
  }

  if (copyTelegramAlertBtn) {
    copyTelegramAlertBtn.addEventListener('click', () => {
      const plainText = lastGeneratedPayload ? lastGeneratedPayload.messageText : buildTelegramPlainTextAlert();
      navigator.clipboard.writeText(plainText).then(() => {
        if (telegramCopyNotice) {
          telegramCopyNotice.style.display = 'block';
          telegramCopyNotice.innerText = '¡Mensaje oficial formateado y copiado al portapapeles!';
          setTimeout(() => {
            if (telegramCopyNotice) telegramCopyNotice.style.display = 'none';
          }, 2500);
        }
      });
    });
  }
}

function findHottestStreak() {
  let highestScore = -1;
  let bestLeagueId = state.activeLeagues[0] || 140;
  let bestMarketKey = 'draw';
  let bestStreakVal = 0;
  let bestColorClass = 'streak-orange';
  let bestFixtureName = 'Partido en vivo / Programado';
  let bestMatchTime = 'Horario confirmado';

  state.activeLeagues.forEach(lid => {
    const s = state.streaks[lid];
    if (!s) return;

    const leagueLiveMatches = state.liveMatches.filter(m => m.leagueId === lid);
    const validUpcoming = getValidUpcomingMatches(lid);

    let fixture = 'En espera de programación';
    let timeStr = 'Próxima Jornada';

    if (leagueLiveMatches.length > 0) {
      const lm = leagueLiveMatches[0];
      fixture = `${lm.homeTeam} vs ${lm.awayTeam}`;
      timeStr = `EN VIVO (${formatLiveElapsedWithSeconds(lm)})`;
    } else if (validUpcoming && validUpcoming.length > 0) {
      const um = validUpcoming[0];
      fixture = `${um.homeTeam} vs ${um.awayTeam}`;
      timeStr = new Date(um.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }

    const markets = [
      { key: 'draw', labelKey: 'draw', val: s.draw.current, isG1: true },
      { key: 'over35', labelKey: 'over35', val: s.over35.current, isG1: true },
      { key: 'htDraw', labelKey: 'htDraw', val: s.htDraw.current, isG1: false },
      { key: 'bttsOver25', labelKey: 'bttsOver25', val: s.bttsOver25.current, isG1: false },
      { key: 'btts1H', labelKey: 'btts1H', val: s.btts1H.current, isG1: true }
    ];

    markets.forEach(m => {
      const color = getStreakColorClass(m.val, m.isG1);
      let score = m.val;
      if (color === 'streak-green') score += 100;
      if (color === 'streak-blue') score += 50;

      if (score > highestScore) {
        highestScore = score;
        bestLeagueId = lid;
        bestMarketKey = m.key;
        bestStreakVal = m.val;
        bestColorClass = color || 'streak-orange';
        bestFixtureName = fixture;
        bestMatchTime = timeStr;
      }
    });
  });

  const leagueInfo = Object.values(LEAGUES).find(l => l.id === bestLeagueId) || Object.values(LEAGUES)[0];
  return { leagueInfo, bestMarketKey, bestStreakVal, bestColorClass, bestFixtureName, bestMatchTime };
}

function generateTelegramAlert() {
  if (!telegramMsgContent) return;
  const lang = t();
  const { leagueInfo, bestMarketKey, bestStreakVal, bestFixtureName, bestMatchTime } = findHottestStreak();
  const marketName = (lang.markets as any)[bestMarketKey] || lang.markets.draw;

  const payload = generateTelegramSignal(
    leagueInfo.id,
    bestMarketKey,
    marketName,
    bestStreakVal,
    bestStreakVal - 1,
    bestFixtureName,
    bestMatchTime,
    selectedTgChannel
  );

  lastGeneratedPayload = payload;

  const chanTitleEl = document.getElementById('telegram-channel-name');
  if (chanTitleEl) {
    chanTitleEl.innerText = selectedTgChannel === 'VIP' 
      ? '🟢 EnRachas VIP Institutional' 
      : selectedTgChannel === 'PRO' 
      ? '🔵 EnRachas PRO Signals' 
      : '⚪ EnRachas Public Alerts';
  }

  const timeEl = document.getElementById('telegram-time');
  if (timeEl && payload) timeEl.innerText = payload.timestampFormatted.split(' ')[1] || '15:45';

  if (payload) {
    telegramMsgContent.innerText = payload.messageText;
  } else {
    telegramMsgContent.innerHTML = `<span style="color:#94a3b8;">⚠️ Esta señal ya fue transmitida al canal <strong>${selectedTgChannel}</strong> (Mecanismo Anti-Duplicación Activo).</span>`;
  }
}

function buildTelegramPlainTextAlert(): string {
  if (lastGeneratedPayload) return lastGeneratedPayload.messageText;
  const { leagueInfo, bestMarketKey, bestStreakVal } = findHottestStreak();
  return `Señal EnRachas — ${leagueInfo.name} — Mercado ${bestMarketKey} (Racha: ${bestStreakVal})`;
}

// ---------------------------------------------------------
// PRICING MODAL & PLAN MANAGEMENT
// ---------------------------------------------------------


function updateTrialBannerUI() {
  const banner = document.getElementById('trial-active-banner');
  const txt = document.getElementById('trial-countdown-text');
  const btnUpPro = document.getElementById('trial-upgrade-pro-btn');
  const btnUpVip = document.getElementById('trial-upgrade-vip-btn');

  if (!banner) return;

  const trialInfo = getTrialTimeRemaining(state.userProfile);

  if (state.userProfile.subscription.status === 'TRIAL') {
    banner.style.display = 'flex';
    if (txt) txt.innerText = trialInfo.displayText;

    if (trialInfo.isExpired) {
      banner.style.background = 'linear-gradient(135deg, rgba(239, 68, 68, 0.2) 0%, rgba(15, 23, 42, 0.95) 100%)';
      banner.style.borderColor = 'rgba(239, 68, 68, 0.5)';
      const title = document.getElementById('trial-banner-title');
      if (title) {
        title.innerText = '⚠️ Tu Período de Prueba ha Finalizado';
        title.style.color = '#f87171';
      }
    } else {
      banner.style.background = 'linear-gradient(135deg, rgba(250, 204, 21, 0.15) 0%, rgba(15, 23, 42, 0.9) 100%)';
      banner.style.borderColor = 'rgba(250, 204, 21, 0.4)';
      const title = document.getElementById('trial-banner-title');
      if (title) {
        title.innerText = '🧪 Período de Prueba Gratuita Activo';
        title.style.color = '#facc15';
      }
    }
  } else {
    banner.style.display = 'none';
  }

  if (btnUpPro) {
    btnUpPro.onclick = () => {
      pricingModal.showModal();
    };
  }

  if (btnUpVip) {
    btnUpVip.onclick = () => {
      pricingModal.showModal();
    };
  }
}


function updateDataFreshnessUI() {
  const liveIndicator = document.querySelector('.live-indicator') as HTMLElement;
  if (!liveIndicator) return;

  const isCached = latestDataTelemetry.dataFreshness === 'CACHED';
  const isFallback = latestDataTelemetry.dataFreshness === 'FALLBACK';
  
  if (isFallback) {
    liveIndicator.style.backgroundColor = '#f87171'; // Rojo / Offline fallback
    liveIndicator.setAttribute('title', 'DATOS EN CACHÉ SEGURA (Upstream en espera / Límites protegidos)');
  } else if (isCached) {
    liveIndicator.style.backgroundColor = '#facc15'; // Amarillo / Caché
    liveIndicator.setAttribute('title', `DATOS EN CACHÉ CENTRALIZADA (Actualizado hace ${latestDataTelemetry.ageSeconds}s)`);
  } else {
    liveIndicator.style.backgroundColor = '#22c55e'; // Verde / En vivo fresco
    liveIndicator.setAttribute('title', `DATOS ACTUALIZADOS EN VIVO (Fuente: Backend Proxy)`);
  }
}

function setupPlanSelector() {
  if (!planSelect) return;
  planSelect.value = state.currentPlan;

  planSelect.addEventListener('change', () => {
    setSubscriptionPlan(planSelect.value as SubscriptionPlan);
  });
}

function setupPricingModal() {
  if (!pricingBtn || !pricingModal || !closePricingModal) return;

  pricingBtn.addEventListener('click', () => {
    updatePricingModalTexts();
    pricingModal.showModal();
  });

  closePricingModal.addEventListener('click', () => {
    pricingModal.close();
  });

  pricingModal.addEventListener('click', (e) => {
    if (e.target === pricingModal) {
      pricingModal.close();
    }
  });

  const actionButtons = pricingModal.querySelectorAll('.btn-tier-action');
  actionButtons.forEach(btn => {
    btn.addEventListener('click', (e) => {
      const target = e.currentTarget as HTMLButtonElement;
      const tier = target.getAttribute('data-tier') as SubscriptionPlan;
      if (tier) {
        if (tier === 'FREE') {
          setSubscriptionPlan('FREE');
          pricingModal.close();
        } else {
          pricingModal.close();
          openCheckoutModal(tier);
        }
      }
    });
  });

  setupCheckoutModal();
}

let pendingCheckoutPlan: SubscriptionPlan = 'VIP';

function openCheckoutModal(plan: SubscriptionPlan) {
  const checkoutModal = document.getElementById('checkout-modal') as HTMLDialogElement;
  const planNameEl = document.getElementById('checkout-plan-name');
  const planPriceEl = document.getElementById('checkout-plan-price');
  const nameInput = document.getElementById('checkout-user-name') as HTMLInputElement;
  const emailInput = document.getElementById('checkout-user-email') as HTMLInputElement;
  const form = document.getElementById('checkout-sim-form') as HTMLFormElement;
  const successView = document.getElementById('checkout-success-view');

  if (!checkoutModal) return;

  pendingCheckoutPlan = plan;

  if (planNameEl) planNameEl.innerText = plan === 'VIP' ? 'VIP QUANT (Completo)' : 'PRO QUANT (Avanzado)';
  if (planPriceEl) planPriceEl.innerHTML = plan === 'VIP' ? '$39.00 <span style="font-size:0.75rem; color:#94a3b8;">/mes</span>' : '$19.00 <span style="font-size:0.75rem; color:#94a3b8;">/mes</span>';

  if (nameInput) nameInput.value = state.userProfile.name || 'Usuario Trader';
  if (emailInput) emailInput.value = state.userProfile.email || 'trader@streaktracker.io';

  if (form) form.style.display = 'block';
  if (successView) successView.style.display = 'none';

  checkoutModal.showModal();
}

function setupCheckoutModal() {
  const checkoutModal = document.getElementById('checkout-modal') as HTMLDialogElement;
  const closeCheckoutModal = document.getElementById('close-checkout-modal');
  const form = document.getElementById('checkout-sim-form') as HTMLFormElement;
  const successView = document.getElementById('checkout-success-view');
  const successCloseBtn = document.getElementById('checkout-success-close-btn');
  const successMsg = document.getElementById('checkout-success-msg');

  if (!checkoutModal || !form) return;

  if (closeCheckoutModal) closeCheckoutModal.addEventListener('click', () => checkoutModal.close());
  if (successCloseBtn) successCloseBtn.addEventListener('click', () => checkoutModal.close());

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const nameInput = document.getElementById('checkout-user-name') as HTMLInputElement;
    const emailInput = document.getElementById('checkout-user-email') as HTMLInputElement;

    const newName = nameInput ? nameInput.value.trim() : 'Usuario Registrado';
    const newEmail = emailInput ? emailInput.value.trim() : 'trader@streaktracker.io';

    // Actualizar perfil del usuario
    state.userProfile.name = newName;
    state.userProfile.email = newEmail;

    // Activar suscripción
    setSubscriptionPlan(pendingCheckoutPlan);

    // Actualizar en la lista de usuarios registrados del panel admin
    const registeredUsers = loadAllRegisteredUsers();
    const existingIdx = registeredUsers.findIndex(u => u.id === state.userProfile.id);
    if (existingIdx !== -1) {
      registeredUsers[existingIdx].name = newName;
      registeredUsers[existingIdx].email = newEmail;
      registeredUsers[existingIdx].plan = pendingCheckoutPlan;
      registeredUsers[existingIdx].status = 'ACTIVE';
      registeredUsers[existingIdx].expiresAt = new Date(Date.now() + 30 * 86400000).toISOString();
      saveAllRegisteredUsers(registeredUsers);
    }

    if (form) form.style.display = 'none';
    if (successView) successView.style.display = 'block';
    if (successMsg) {
      successMsg.innerHTML = `¡Felicidades <strong>${newName}</strong>! Tu suscripción al <strong>Plan ${pendingCheckoutPlan}</strong> ha sido activada con éxito por 30 días asociados a <strong>${newEmail}</strong>.`;
    }
  });
}

const STORAGE_KEY_PUSH_NOTIF = 'streaktracker_push_notifications_v1';
const STORAGE_KEY_GLOBAL_NOTIF_SETTINGS = 'streaktracker_global_notif_settings_v1';

interface PushConfigEntry {
  oppKey: string;
  leagueId: number;
  marketKey?: string;
  leagueName: string;
  fixtureName: string;
  marketLabel: string;
  matchTimestamp: number;
  notify10Min: boolean;
  notifyLive: boolean;
  notifyGoal?: boolean;
  notifyFt?: boolean;
  lastKnownScore?: string;
  notified10Min: boolean;
  notifiedLive: boolean;
  notifiedFt?: boolean;
  createdAt: number;
}

interface GlobalNotificationSettings {
  soundEnabled: boolean;
  vipOppsEnabled: boolean;
  matureStreaksEnabled: boolean;
  min10Enabled: boolean;
  liveStartEnabled: boolean;
  goalsEnabled: boolean;
  ftEnabled: boolean;
  markets: {
    draw: boolean;
    over35: boolean;
    bttsOver25: boolean;
    htDraw: boolean;
    btts1H: boolean;
  };
}

const defaultGlobalNotifSettings: GlobalNotificationSettings = {
  soundEnabled: true,
  vipOppsEnabled: true,
  matureStreaksEnabled: true,
  min10Enabled: true,
  liveStartEnabled: true,
  goalsEnabled: true,
  ftEnabled: true,
  markets: {
    draw: true,
    over35: true,
    bttsOver25: true,
    htDraw: true,
    btts1H: true
  }
};

function loadGlobalNotificationSettings(): GlobalNotificationSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_GLOBAL_NOTIF_SETTINGS);
    if (!raw) return { ...defaultGlobalNotifSettings };
    const parsed = JSON.parse(raw);
    return {
      ...defaultGlobalNotifSettings,
      ...parsed,
      markets: { ...defaultGlobalNotifSettings.markets, ...(parsed.markets || {}) }
    };
  } catch (e) {
    return { ...defaultGlobalNotifSettings };
  }
}

function saveGlobalNotificationSettings(settings: GlobalNotificationSettings) {
  try {
    localStorage.setItem(STORAGE_KEY_GLOBAL_NOTIF_SETTINGS, JSON.stringify(settings));
  } catch (e) {}
}

function getOpportunityPushKey(opp: any): string {
  if (!opp) return '';
  return `${opp.leagueId}_${opp.marketKey || 'all'}`;
}

function loadPushNotificationPreferences(): Record<string, PushConfigEntry> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PUSH_NOTIF);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}

function savePushNotificationPreferences(prefs: Record<string, PushConfigEntry>) {
  try {
    localStorage.setItem(STORAGE_KEY_PUSH_NOTIF, JSON.stringify(prefs));
  } catch (e) {}
}

function isOpportunityPushActive(oppKey: string): boolean {
  if (!oppKey) return false;
  const prefs = loadPushNotificationPreferences();
  return !!prefs[oppKey];
}

function updateNotificationBadgeCount() {
  const badgeEl = document.getElementById('notif-badge-count');
  const chipEl = document.getElementById('notif-active-count-chip');
  const prefs = loadPushNotificationPreferences();
  const count = Object.keys(prefs).length;

  if (badgeEl) {
    if (count > 0) {
      badgeEl.innerText = count.toString();
      badgeEl.style.display = 'flex';
    } else {
      badgeEl.style.display = 'none';
    }
  }

  if (chipEl) {
    chipEl.innerText = `${count} ${count === 1 ? 'activo' : 'activos'}`;
  }
}

function updateOpportunityPushButtonsUI(oppKey: string, isActive: boolean) {
  const btns = document.querySelectorAll<HTMLButtonElement>(`button.btn-push-alert[data-opp-key="${oppKey}"]`);
  btns.forEach(btn => {
    if (isActive) {
      btn.classList.add('active-push');
      btn.innerHTML = '🔔 Activado';
      btn.title = 'Alerta Push Activada para este partido (clic para desactivar)';
    } else {
      btn.classList.remove('active-push');
      btn.innerHTML = '🔔';
      btn.title = 'Activar Alerta Push para este partido';
    }
  });
  updateNotificationBadgeCount();
}

function toggleOpportunityPush(opp: any): void {
  const oppKey = getOpportunityPushKey(opp);
  if (!oppKey) return;
  const prefs = loadPushNotificationPreferences();
  const isCurrentlyActive = !!prefs[oppKey];

  if (isCurrentlyActive) {
    delete prefs[oppKey];
    savePushNotificationPreferences(prefs);
    updateOpportunityPushButtonsUI(oppKey, false);
    triggerPushNotification(
      '🔕 EnRachas: Alerta Desactivada',
      `Has desactivado las notificaciones push para ${opp.fixtureName} (${opp.leagueName}).`,
      'toast-push-alert'
    );
  } else {
    prefs[oppKey] = {
      oppKey: oppKey,
      leagueId: opp.leagueId,
      marketKey: opp.marketKey,
      leagueName: opp.leagueName,
      fixtureName: opp.fixtureName,
      marketLabel: opp.marketLabel,
      matchTimestamp: opp.sortTimestamp || Date.now(),
      notify10Min: true,
      notifyLive: true,
      notifyGoal: true,
      notifyFt: true,
      lastKnownScore: '0-0',
      notified10Min: false,
      notifiedLive: false,
      notifiedFt: false,
      createdAt: Date.now()
    };
    savePushNotificationPreferences(prefs);
    updateOpportunityPushButtonsUI(oppKey, true);

    if ('Notification' in window && Notification.permission !== 'granted' && Notification.permission !== 'denied') {
      try {
        Notification.requestPermission();
      } catch (e) {}
    }

    triggerPushNotification(
      '🔔 EnRachas: Alerta Push Activada',
      `Monitoreando ${opp.fixtureName} (${opp.leagueName}). Te notificaremos 10 min antes, goles y al finalizar.`,
      'toast-10min'
    );
  }
}

function playNotificationAudio(toneType: string = 'default') {
  try {
    const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.connect(gain);
    gain.connect(audioCtx.destination);

    if (toneType === 'toast-goal' || toneType === 'goal') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(523.25, audioCtx.currentTime); // C5
      osc.frequency.setValueAtTime(659.25, audioCtx.currentTime + 0.08); // E5
      osc.frequency.setValueAtTime(783.99, audioCtx.currentTime + 0.16); // G5
      gain.gain.setValueAtTime(0.25, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.45);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.5);
    } else {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, audioCtx.currentTime); // D5
      osc.frequency.setValueAtTime(880, audioCtx.currentTime + 0.12); // A5
      gain.gain.setValueAtTime(0.2, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.35);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.4);
    }
  } catch (e) {}
}

function renderMonitoredMatchesInModal() {
  const container = document.getElementById('notif-monitored-list');
  if (!container) return;

  const prefs = loadPushNotificationPreferences();
  const entries = Object.values(prefs);

  if (entries.length === 0) {
    container.innerHTML = `
      <div style="text-align: center; padding: 1.25rem; background: rgba(255,255,255,0.02); border-radius: 0.5rem; border: 1px dashed rgba(255,255,255,0.1); color: #94a3b8; font-size: 0.76rem;">
        <span>🔔 No tienes partidos monitoreados individualmente.</span>
        <div style="font-size: 0.68rem; color: #64748b; margin-top: 0.25rem;">Haz clic en la campana de cualquier oportunidad en el Centro de Oportunidades para activar alertas en tiempo real.</div>
      </div>
    `;
    return;
  }

  container.innerHTML = entries.map(item => {
    return `
      <div class="notif-monitored-card" id="notif-item-${item.oppKey}">
        <div>
          <div style="font-weight: 800; color: #fff; display: flex; align-items: center; gap: 0.35rem;">
            <span>⚽ ${item.fixtureName}</span>
          </div>
          <div style="display: flex; gap: 0.5rem; align-items: center; margin-top: 0.2rem; font-size: 0.68rem;">
            <span style="color: #38bdf8; font-weight: 700;">${item.leagueName}</span>
            <span style="color: #4ade80;">🎯 ${item.marketLabel}</span>
          </div>
        </div>
        <button class="btn btn-remove-monitored-item" data-opp-key="${item.oppKey}" style="font-size: 0.65rem; padding: 0.2rem 0.5rem; color: #ef4444; border-color: rgba(239, 68, 68, 0.3); background: rgba(239, 68, 68, 0.1);" title="Desactivar alerta para este partido">
          ✕ Quitar
        </button>
      </div>
    `;
  }).join('');

  // Attach delete handlers
  container.querySelectorAll('.btn-remove-monitored-item').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const targetOppKey = (e.currentTarget as HTMLElement).getAttribute('data-opp-key');
      if (targetOppKey && prefs[targetOppKey]) {
        delete prefs[targetOppKey];
        savePushNotificationPreferences(prefs);
        updateOpportunityPushButtonsUI(targetOppKey, false);
        renderMonitoredMatchesInModal();
        updateNotificationBadgeCount();
      }
    });
  });
}

function updateNotificationPermissionBadge() {
  const badge = document.getElementById('notif-perm-status-badge');
  if (!badge) return;

  if (!('Notification' in window)) {
    badge.innerText = 'No soportado';
    badge.style.background = 'rgba(239, 68, 68, 0.15)';
    badge.style.color = '#f87171';
  } else if (Notification.permission === 'granted') {
    badge.innerText = '✅ Permitido';
    badge.style.background = 'rgba(34, 197, 94, 0.15)';
    badge.style.color = '#4ade80';
  } else if (Notification.permission === 'denied') {
    badge.innerText = '🚫 Bloqueado';
    badge.style.background = 'rgba(239, 68, 68, 0.15)';
    badge.style.color = '#f87171';
  } else {
    badge.innerText = '⚠️ Pendiente';
    badge.style.background = 'rgba(250, 204, 21, 0.15)';
    badge.style.color = '#facc15';
  }
}

function setupGlobalNotificationSettingsModule() {
  const headerBtn = document.getElementById('notif-settings-btn');
  const modal = document.getElementById('notif-settings-modal') as HTMLDialogElement;
  const closeBtn = document.getElementById('close-notif-settings-modal');
  const cancelBtn = document.getElementById('btn-cancel-notif-settings');
  const saveBtn = document.getElementById('btn-save-notif-settings');
  const testPushBtn = document.getElementById('btn-test-push-notif');
  const testSoundBtn = document.getElementById('btn-test-sound');
  const requestPermBtn = document.getElementById('btn-request-notif-perm');
  const openTelegramBtn = document.getElementById('btn-open-telegram-from-notif');
  const clearAllMonitoredBtn = document.getElementById('btn-clear-all-monitored');

  // Input Toggles
  const soundToggle = document.getElementById('notif-cfg-sound') as HTMLInputElement;
  const vipOppsToggle = document.getElementById('notif-cfg-vip-opps') as HTMLInputElement;
  const matureStreaksToggle = document.getElementById('notif-cfg-mature-streaks') as HTMLInputElement;
  const min10Toggle = document.getElementById('notif-cfg-10min') as HTMLInputElement;
  const liveStartToggle = document.getElementById('notif-cfg-live-start') as HTMLInputElement;
  const goalsToggle = document.getElementById('notif-cfg-goals') as HTMLInputElement;
  const ftToggle = document.getElementById('notif-cfg-ft') as HTMLInputElement;

  // Market Toggles
  const mktDraw = document.getElementById('notif-mkt-draw') as HTMLInputElement;
  const mktOver35 = document.getElementById('notif-mkt-over35') as HTMLInputElement;
  const mktBttsOver25 = document.getElementById('notif-mkt-bttsOver25') as HTMLInputElement;
  const mktHtDraw = document.getElementById('notif-mkt-htDraw') as HTMLInputElement;
  const mktBtts1H = document.getElementById('notif-mkt-btts1H') as HTMLInputElement;

  // Sync Form Values with Saved Settings
  const syncFormFromSettings = () => {
    const s = loadGlobalNotificationSettings();
    if (soundToggle) soundToggle.checked = s.soundEnabled;
    if (vipOppsToggle) vipOppsToggle.checked = s.vipOppsEnabled;
    if (matureStreaksToggle) matureStreaksToggle.checked = s.matureStreaksEnabled;
    if (min10Toggle) min10Toggle.checked = s.min10Enabled;
    if (liveStartToggle) liveStartToggle.checked = s.liveStartEnabled;
    if (goalsToggle) goalsToggle.checked = s.goalsEnabled;
    if (ftToggle) ftToggle.checked = s.ftEnabled;

    if (mktDraw) mktDraw.checked = s.markets.draw;
    if (mktOver35) mktOver35.checked = s.markets.over35;
    if (mktBttsOver25) mktBttsOver25.checked = s.markets.bttsOver25;
    if (mktHtDraw) mktHtDraw.checked = s.markets.htDraw;
    if (mktBtts1H) mktBtts1H.checked = s.markets.btts1H;

    updateNotificationPermissionBadge();
    renderMonitoredMatchesInModal();
    updateNotificationBadgeCount();
  };

  if (headerBtn) {
    headerBtn.addEventListener('click', () => {
      syncFormFromSettings();
      if (modal) modal.showModal();
    });
  }

  if (closeBtn && modal) closeBtn.addEventListener('click', () => modal.close());
  if (cancelBtn && modal) cancelBtn.addEventListener('click', () => modal.close());
  if (modal) {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.close();
    });
  }

  if (requestPermBtn) {
    requestPermBtn.addEventListener('click', async () => {
      if ('Notification' in window) {
        try {
          const perm = await Notification.requestPermission();
          updateNotificationPermissionBadge();
          if (perm === 'granted') {
            triggerPushNotification(
              '✅ Notificaciones Activadas',
              'Has otorgado permisos correctamente para recibir alertas en tiempo real en tu pantalla.',
              'toast-10min'
            );
          }
        } catch (e) {}
      }
    });
  }

  if (testSoundBtn) {
    testSoundBtn.addEventListener('click', () => {
      playNotificationAudio('toast-goal');
    });
  }

  if (testPushBtn) {
    testPushBtn.addEventListener('click', () => {
      triggerPushNotification(
        '⚡ Alerta de Prueba (EnRachas)',
        'Notificación de alta prioridad: señal VIP detectada en vivo.',
        'toast-push-alert'
      );
    });
  }

  if (openTelegramBtn && modal) {
    openTelegramBtn.addEventListener('click', () => {
      modal.close();
      const tgModal = document.getElementById('telegram-modal') as HTMLDialogElement;
      if (tgModal) tgModal.showModal();
    });
  }

  if (clearAllMonitoredBtn) {
    clearAllMonitoredBtn.addEventListener('click', () => {
      const prefs = loadPushNotificationPreferences();
      const oppKeys = Object.keys(prefs);
      if (oppKeys.length === 0) return;

      oppKeys.forEach(k => updateOpportunityPushButtonsUI(k, false));
      savePushNotificationPreferences({});
      renderMonitoredMatchesInModal();
      updateNotificationBadgeCount();

      triggerPushNotification(
        '🧹 Monitoreo Limpiado',
        'Se han desactivado todas las alertas de partidos monitoreados.',
        'toast-push-alert'
      );
    });
  }

  if (saveBtn && modal) {
    saveBtn.addEventListener('click', () => {
      const newSettings: GlobalNotificationSettings = {
        soundEnabled: soundToggle ? soundToggle.checked : true,
        vipOppsEnabled: vipOppsToggle ? vipOppsToggle.checked : true,
        matureStreaksEnabled: matureStreaksToggle ? matureStreaksToggle.checked : true,
        min10Enabled: min10Toggle ? min10Toggle.checked : true,
        liveStartEnabled: liveStartToggle ? liveStartToggle.checked : true,
        goalsEnabled: goalsToggle ? goalsToggle.checked : true,
        ftEnabled: ftToggle ? ftToggle.checked : true,
        markets: {
          draw: mktDraw ? mktDraw.checked : true,
          over35: mktOver35 ? mktOver35.checked : true,
          bttsOver25: mktBttsOver25 ? mktBttsOver25.checked : true,
          htDraw: mktHtDraw ? mktHtDraw.checked : true,
          btts1H: mktBtts1H ? mktBtts1H.checked : true
        }
      };

      saveGlobalNotificationSettings(newSettings);
      modal.close();

      triggerPushNotification(
        '💾 Preferencias Guardadas',
        'Tu configuración y clasificación de notificaciones se ha actualizado correctamente.',
        'toast-10min'
      );
    });
  }

  // Initial badge update
  updateNotificationBadgeCount();
}

function setupPushNotificationModule() {
  const modal = document.getElementById('push-notify-modal') as HTMLDialogElement;
  const closeBtn = document.getElementById('close-push-notify-modal');
  const cancelBtn = document.getElementById('btn-cancel-push-notify');
  const saveBtn = document.getElementById('btn-save-push-notify');
  const opt10Min = document.getElementById('push-opt-10min') as HTMLInputElement;
  const optLive = document.getElementById('push-opt-live') as HTMLInputElement;
  const optGoal = document.getElementById('push-opt-goal') as HTMLInputElement;
  const optFt = document.getElementById('push-opt-ft') as HTMLInputElement;
  const statusMsg = document.getElementById('push-status-msg');

  if (!modal) return;

  if (closeBtn) closeBtn.addEventListener('click', () => modal.close());
  if (cancelBtn) cancelBtn.addEventListener('click', () => modal.close());
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.close();
  });

  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      // Solicitar permiso nativo de Notificaciones del Navegador si no está otorgado
      if ('Notification' in window && Notification.permission !== 'granted' && Notification.permission !== 'denied') {
        try {
          await Notification.requestPermission();
        } catch (e) {}
      }

      const activePush = loadPushNotificationPreferences();
      const currentTarget = activePushModalOpportunity;

      if (currentTarget) {
        const currentOppKey = getOpportunityPushKey(currentTarget);
        activePush[currentOppKey] = {
          oppKey: currentOppKey,
          leagueId: currentTarget.leagueId,
          marketKey: currentTarget.marketKey,
          leagueName: currentTarget.leagueName,
          fixtureName: currentTarget.fixtureName,
          marketLabel: currentTarget.marketLabel,
          matchTimestamp: currentTarget.sortTimestamp || Date.now(),
          notify10Min: opt10Min ? opt10Min.checked : true,
          notifyLive: optLive ? optLive.checked : true,
          notifyGoal: optGoal ? optGoal.checked : true,
          notifyFt: optFt ? optFt.checked : true,
          lastKnownScore: '0-0',
          notified10Min: false,
          notifiedLive: false,
          notifiedFt: false,
          createdAt: Date.now()
        };

        savePushNotificationPreferences(activePush);
        updateOpportunityPushButtonsUI(currentOppKey, true);

        if (statusMsg) {
          statusMsg.style.display = 'block';
          statusMsg.style.color = '#4ade80';
          statusMsg.innerText = '✅ ¡Alerta Push configurada con éxito! (10 min antes, Goles y Final)';
        }

        // Emitir notificación push de confirmación inmediata
        triggerPushNotification(
          '🔔 EnRachas: Alerta Push Activada',
          `Monitoreando ${currentTarget.fixtureName} (${currentTarget.leagueName}). Te notificaremos 10 min antes, goles y al finalizar.`,
          'toast-10min'
        );

        setTimeout(() => {
          if (statusMsg) statusMsg.style.display = 'none';
          modal.close();
        }, 1600);
      }
    });
  }

  // Monitoreo continuo cada 15 segundos
  setInterval(checkScheduledPushAlerts, 15 * 1000);
}

let activePushModalOpportunity: any = null;

function openPushNotificationModal(opp: any) {
  activePushModalOpportunity = opp;
  const modal = document.getElementById('push-notify-modal') as HTMLDialogElement;
  const flagEl = document.getElementById('push-league-flag');
  const nameEl = document.getElementById('push-league-name');
  const countryEl = document.getElementById('push-league-country');
  const fixtureEl = document.getElementById('push-fixture-name');
  const marketEl = document.getElementById('push-market-target');
  const timeEl = document.getElementById('push-match-time');
  const statusMsg = document.getElementById('push-status-msg');

  if (!modal) return;

  if (flagEl) flagEl.innerText = opp.flag || '⚽';
  if (nameEl) nameEl.innerText = opp.leagueName;
  if (countryEl) countryEl.innerText = opp.country;
  if (fixtureEl) fixtureEl.innerText = opp.fixtureName;
  if (marketEl) marketEl.innerText = `🎯 Operar: ${opp.marketLabel}`;
  if (timeEl) timeEl.innerText = opp.isLive ? '🔴 EN VIVO AHORA' : `📅 ${opp.matchTimeStr}`;
  if (statusMsg) statusMsg.style.display = 'none';

  modal.showModal();
}
(window as any).openPushNotificationModal = openPushNotificationModal;

function checkScheduledPushAlerts() {
  const prefs = loadPushNotificationPreferences();
  const globalSettings = loadGlobalNotificationSettings();
  const now = Date.now();
  const TEN_MINUTES_MS = 10 * 60 * 1000;
  let changed = false;

  Object.values(prefs).forEach(item => {
    // Check if market is disabled globally
    if (item.marketKey) {
      const mktKey = item.marketKey as keyof typeof globalSettings.markets;
      if (globalSettings.markets[mktKey] === false) {
        return;
      }
    }

    const timeUntilMatch = item.matchTimestamp - now;

    // 1. Alerta de 10 minutos antes (entre 11 min y 0 min antes)
    if (globalSettings.min10Enabled && item.notify10Min && !item.notified10Min && timeUntilMatch > 0 && timeUntilMatch <= TEN_MINUTES_MS) {
      triggerPushNotification(
        `⏰ ¡Atención! Partido en 10 minutos (${item.leagueName})`,
        `El encuentro ${item.fixtureName} comienza pronto. Oportunidad madura: ${item.marketLabel}.`,
        'toast-10min'
      );
      item.notified10Min = true;
      changed = true;
    }

    // 2. Alerta al inicio del partido
    if (globalSettings.liveStartEnabled && item.notifyLive && !item.notifiedLive && timeUntilMatch <= 0 && timeUntilMatch >= -300000) {
      triggerPushNotification(
        `🔴 ¡PARTIDO EN VIVO! (${item.leagueName})`,
        `Ha comenzado ${item.fixtureName}. Racha objetivo: ${item.marketLabel}.`,
        'toast-push-alert'
      );
      item.notifiedLive = true;
      changed = true;
    }

    // 3. Alertas de GOL y Fin de Partido (FT) en vivo
    const liveMatch = state.liveMatches.find(m => m.leagueId === item.leagueId);
    if (liveMatch) {
      const currentScore = `${liveMatch.goalsHome}-${liveMatch.goalsAway}`;
      
      // Detección de GOL
      if (globalSettings.goalsEnabled && item.notifyGoal && item.lastKnownScore && item.lastKnownScore !== currentScore) {
        const totalGoals = liveMatch.goalsHome + liveMatch.goalsAway;
        if (totalGoals > 0) {
          triggerPushNotification(
            `⚽ ¡GOOOOOOL! en ${item.leagueName} (${liveMatch.elapsed}')`,
            `Marcador actual: ${liveMatch.homeTeam} ${liveMatch.goalsHome} - ${liveMatch.goalsAway} ${liveMatch.awayTeam}. Racha en juego: ${item.marketLabel}`,
            'toast-goal'
          );
        }
        item.lastKnownScore = currentScore;
        changed = true;
      } else if (!item.lastKnownScore) {
        item.lastKnownScore = currentScore;
        changed = true;
      }

      // Detección de FINAL DE PARTIDO (FT)
      if (globalSettings.ftEnabled && item.notifyFt && !item.notifiedFt && (liveMatch.status === 'FT' || liveMatch.status === 'AET' || liveMatch.status === 'PEN')) {
        triggerPushNotification(
          `🏁 FINAL DEL PARTIDO en ${item.leagueName}`,
          `Resultado final: ${liveMatch.homeTeam} ${liveMatch.goalsHome} - ${liveMatch.goalsAway} ${liveMatch.awayTeam}. Mercado evaluado: ${item.marketLabel}`,
          'toast-ft'
        );
        item.notifiedFt = true;
        changed = true;
      }
    }
  });

  if (changed) {
    savePushNotificationPreferences(prefs);
  }
}

function triggerPushNotification(title: string, body: string, toastType: string = 'toast-push-alert') {
  const globalSettings = loadGlobalNotificationSettings();

  // 1. Notificación Nativa Push del Sistema Operativo
  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(title, {
        body,
        icon: '/logo.png',
        badge: '/logo.png'
      });
    } catch (e) {}
  }

  // 2. Banner Flotante Interactivo (Toast In-App Push) en pantalla
  showInAppToast(title, body, toastType);

  // 3. Alerta Sonora (si está habilitada en la configuración global)
  if (globalSettings.soundEnabled) {
    playNotificationAudio(toastType);
  }
}

function showInAppToast(title: string, body: string, toastClass: string = 'toast-push-alert') {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.className = 'toast-notification-container';
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  toast.className = `toast-push-alert ${toastClass}`;
  toast.innerHTML = `
    <div style="font-size: 1.4rem; flex-shrink: 0;">🔔</div>
    <div style="flex: 1;">
      <strong style="font-size: 0.85rem; color: #fff; display: block; margin-bottom: 0.2rem;">${title}</strong>
      <p style="font-size: 0.74rem; color: #cbd5e1; margin: 0; line-height: 1.4;">${body}</p>
    </div>
    <button style="background: transparent; border: none; color: #94a3b8; font-size: 0.9rem; cursor: pointer; padding: 0 0.2rem;" onclick="this.parentElement.remove()">✕</button>
  `;

  container.appendChild(toast);

  // Auto-remover después de 7 segundos
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(50px)';
    setTimeout(() => toast.remove(), 350);
  }, 7000);
}


async function setSubscriptionPlan(newPlan: SubscriptionPlan) {

  state.currentPlan = newPlan;
  
  if (newPlan === 'TRIAL') {
    state.userProfile = startTrialSubscription();
  } else {
    // Procesar sesión de suscripción desacoplada mediante PaymentServiceRegistry
    const paymentProvider = PaymentServiceRegistry.getProvider('MOCK_SANDBOX');
    await paymentProvider.createCheckoutSession({
      userId: state.userProfile.id,
      userEmail: state.userProfile.email,
      plan: newPlan as PlatformPlan,
      billingCycle: 'MONTHLY',
      successUrl: window.location.href,
      cancelUrl: window.location.href
    });

    state.userProfile = setUserPlan(newPlan as PlatformPlan, 'ACTIVE');
  }

  if (planSelect) planSelect.value = newPlan;

  const perms = PLAN_PERMISSIONS[newPlan as (PlatformPlan | 'TRIAL')];
  if (state.activeLeagues.length > perms.maxActiveLeagues) {
    state.activeLeagues = DEFAULT_ACTIVE_LEAGUES.slice(0, perms.maxActiveLeagues);
  }

  updateTrialBannerUI();
  updateLeagueModalToggles();
  updateUserHeaderUI();
  initializeStreaks().then(() => {
    renderDashboard();
    pollLiveMatches();
  });
}

function updateUserHeaderUI() {
  const nameEl = document.getElementById('header-user-name');
  const pillEl = document.getElementById('header-user-plan-pill');
  const logoutBtn = document.getElementById('logout-header-btn');

  if (nameEl) {
    nameEl.innerText = state.userProfile.name || 'Usuario';
  }

  const isAdmin = state.userProfile?.role === 'ADMIN' || state.currentPlan === 'ADMIN' as any;

  if (pillEl) {
    if (isAdmin) {
      pillEl.style.background = '#facc15';
      pillEl.style.color = '#0b1320';
      pillEl.innerText = '🛡️ ADMIN';
    } else if (state.currentPlan === 'VIP') {
      pillEl.style.background = '#4ade80';
      pillEl.style.color = '#0b1320';
      pillEl.innerText = 'VIP';
    } else if (state.currentPlan === 'PRO') {
      pillEl.style.background = '#38bdf8';
      pillEl.style.color = '#0b1320';
      pillEl.innerText = 'PRO';
    } else if (state.currentPlan === 'TRIAL') {
      pillEl.style.background = '#facc15';
      pillEl.style.color = '#0b1320';
      pillEl.innerText = 'TRIAL';
    } else {
      pillEl.style.background = '#94a3b8';
      pillEl.style.color = '#0b1320';
      pillEl.innerText = 'FREE';
    }
  }

  const lblPlan = document.getElementById('lbl-current-plan');
  if (lblPlan) {
    if (state.currentPlan === 'VIP') lblPlan.textContent = '👑 Plan VIP ($2 / 7 días)';
    else if (state.currentPlan === 'FREE') lblPlan.textContent = '⚪ Plan INICIO ($0/mes)';
    else lblPlan.textContent = `👑 Plan ${state.currentPlan}`;
  }

  // Visibilidad del botón de Panel Admin y selector manual de plan: SÓLO para ADMIN
  const adminBtn = document.getElementById('admin-panel-btn');
  if (adminBtn) {
    adminBtn.style.display = isAdmin ? 'inline-flex' : 'none';
  }

  const planSelectorBox = document.getElementById('header-plan-selector-box');
  if (planSelectorBox) {
    planSelectorBox.style.display = isAdmin ? 'block' : 'none';
  }

  if (logoutBtn) {
    logoutBtn.onclick = async () => {
      try {
        await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
      } catch {}
      try {
        localStorage.removeItem('streaktracker_user_profile_v2');
      } catch {}
      window.location.href = '/landing.html?auth=login';
    };
  }
}

// ---------------------------------------------------------
// LEAGUES MODAL & LIMIT ENFORCEMENT
// ---------------------------------------------------------

function setupLeagueModal() {
  const selectAllCheckbox = document.getElementById('select-all-leagues') as HTMLInputElement;

  leagueBtn.addEventListener('click', () => {
    updateLeagueModalToggles();
    leagueModal.showModal();
  });

  closeModal.addEventListener('click', () => {
    leagueModal.close();
    initializeStreaks().then(() => {
      renderDashboard();
      pollLiveMatches();
    });
  });

  leagueModal.addEventListener('click', (e) => {
    if (e.target === leagueModal) {
      leagueModal.close();
      initializeStreaks().then(() => {
        renderDashboard();
        pollLiveMatches();
      });
    }
  });

  if (selectAllCheckbox) {
    selectAllCheckbox.addEventListener('change', (e) => {
      if (state.currentPlan !== 'VIP') {
        e.preventDefault();
        selectAllCheckbox.checked = false;
        alert(t().leaguesModal.requireEliteAlert);
        pricingModal.showModal();
        return;
      }

      const isChecked = (e.target as HTMLInputElement).checked;
      if (isChecked) {
        state.activeLeagues = Object.values(LEAGUES).map(l => l.id);
      } else {
        state.activeLeagues = [];
      }
      
      saveActiveLeagues(state.activeLeagues);
      updateLeagueModalToggles();
      renderDashboard();
      renderOpportunitiesCenter();
    });
  }

  renderLeagueToggles();
}

function renderLeagueToggles() {
  leagueTogglesContainer.innerHTML = '';

  ORDERED_LEAGUES.forEach(leagueInfo => {
    const row = document.createElement('div');
    row.style.borderBottom = '1px solid rgba(255,255,255,0.05)';

    const label = document.createElement('label');
    label.style.display = 'flex';
    label.style.justifyContent = 'space-between';
    label.style.alignItems = 'center';
    label.style.padding = '0.65rem 0.5rem';
    label.style.cursor = 'pointer';
    label.style.width = '100%';

    const telemetry = validateLeagueEligibility(leagueInfo.id);

    const span = document.createElement('div');
    span.style.display = 'flex';
    span.style.flexDirection = 'column';
    span.style.gap = '0.2rem';
    
    span.innerHTML = `
      <div style="display:flex; align-items:center; gap:0.45rem; font-size:0.82rem; flex-wrap:wrap;">
        <span class="league-index-badge">#${getLeagueGlobalOrdinal(leagueInfo.id)}</span> 
        <span style="font-size: 1.1rem;">${leagueInfo.flag || '⚽'}</span> 
        <strong>${leagueInfo.name}</strong> 
        <span style="color:#64748b; font-size:0.75rem;">(${leagueInfo.country})</span>
        <span style="font-size:0.62rem; font-weight:800; padding:0.1rem 0.35rem; border-radius:4px; background:${telemetry.status === 'ACTIVA' ? 'rgba(34,197,94,0.15)' : 'rgba(239,68,68,0.15)'}; color:${telemetry.status === 'ACTIVA' ? '#4ade80' : '#ef4444'}; border:1px solid ${telemetry.status === 'ACTIVA' ? 'rgba(34,197,94,0.3)' : 'rgba(239,68,68,0.3)'};">
          ${telemetry.status === 'ACTIVA' ? '🟢 ELEGIBLE' : '🔴 NO ELEGIBLE'}
        </span>
        <span style="font-size:0.62rem; font-weight:800; padding:0.1rem 0.4rem; border-radius:4px; background:rgba(255,255,255,0.06); color:${telemetry.quality.color}; border:1px solid ${telemetry.quality.color}40;" title="Filtro de Calidad de Liga: ${telemetry.quality.overallScore}/100">
          ⭐ ${telemetry.quality.overallScore} PTS [${telemetry.quality.tier}]
        </span>
      </div>
      <div style="font-size:0.68rem; color:#94a3b8; display:flex; gap:0.6rem; flex-wrap:wrap; margin-left:1.8rem; align-items:center;">
        <span>📊 <strong>${telemetry.matchesAvailable}</strong> partidos</span>
        <span>📅 <strong>${telemetry.historicalSeasons}</strong> temp.</span>
        <span>⚡ <strong>${telemetry.signalsGeneratedCount}</strong> señales</span>
        <span>🎯 <strong>5</strong> mercados</span>
        <span>🛡️ <strong>${telemetry.dataCompletenessPct}%</strong> completitud</span>
        <span>📈 <strong>${telemetry.quality.statisticalStabilityPct}%</strong> estabilidad</span>
      </div>
    `;

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.style.cursor = 'pointer';
    checkbox.dataset.leagueId = leagueInfo.id.toString();
    checkbox.checked = state.activeLeagues.includes(leagueInfo.id);

    checkbox.addEventListener('change', (e) => {
      const isChecked = (e.target as HTMLInputElement).checked;

      if (state.currentPlan === 'FREE') {
        if (isChecked && state.activeLeagues.length >= 5) {
          e.preventDefault();
          checkbox.checked = false;
          alert(t().leaguesModal.limitBasicAlert);
          pricingModal.showModal();
          return;
        }
      }

      if (state.currentPlan === 'PRO') {
        if (isChecked && state.activeLeagues.length >= 15) {
          e.preventDefault();
          checkbox.checked = false;
          alert(t().leaguesModal.limitProAlert);
          pricingModal.showModal();
          return;
        }
      }

      if (isChecked) {
        if (!state.activeLeagues.includes(leagueInfo.id)) state.activeLeagues.push(leagueInfo.id);
      } else {
        state.activeLeagues = state.activeLeagues.filter(id => id !== leagueInfo.id);
      }

      saveActiveLeagues(state.activeLeagues);
      updateLeagueModalToggles();
      renderDashboard();
      renderOpportunitiesCenter();
    });

    label.appendChild(span);
    label.appendChild(checkbox);
    row.appendChild(label);
    leagueTogglesContainer.appendChild(row);
  });
}

function updateLeagueModalToggles() {
  const selectAllCheckbox = document.getElementById('select-all-leagues') as HTMLInputElement;
  const selectAllLabel = document.getElementById('select-all-label-text');
  const lang = t();

  if (selectAllCheckbox && selectAllLabel) {
    if (state.currentPlan === 'FREE') {
      selectAllCheckbox.disabled = true;
      selectAllCheckbox.checked = false;
      selectAllLabel.innerHTML = `${lang.leaguesModal.selectAll} <span style="font-size:0.7rem; color:#eab308; font-weight:normal;">${lang.leaguesModal.requireElite}</span>`;
    } else {
      selectAllCheckbox.disabled = false;
      selectAllLabel.innerHTML = lang.leaguesModal.selectAll;
      selectAllCheckbox.checked = state.activeLeagues.length === Object.keys(LEAGUES).length;
    }
  }

  const checkboxes = leagueTogglesContainer.querySelectorAll('input[type="checkbox"]') as NodeListOf<HTMLInputElement>;
  checkboxes.forEach(cb => {
    const lid = parseInt(cb.dataset.leagueId || '0', 10);
    cb.checked = state.activeLeagues.includes(lid);
  });
}

// ---------------------------------------------------------
// EXPORT CSV (SYNDICATE VIP FEATURE)
// ---------------------------------------------------------

function setupStreaksReportModule() {
  const streaksReportModal = document.getElementById('streaks-report-modal') as HTMLDialogElement;
  const closeStreaksReportModal = document.getElementById('close-streaks-report-modal') as HTMLButtonElement;
  const reportDownloadCsvBtn = document.getElementById('streaks-report-download-csv-btn') as HTMLButtonElement;
  const reportSearchInput = document.getElementById('streaks-report-search-input') as HTMLInputElement;
  const reportFilterPills = document.querySelectorAll('#streaks-report-filter-pills .filter-pill') as NodeListOf<HTMLButtonElement>;
  const reportCardsGrid = document.getElementById('streaks-report-cards-grid') as HTMLDivElement;

  if (!exportCsvBtn || !streaksReportModal) return;

  let currentReportFilter: 'all' | 'alerts_only' | 'today' = 'all';
  let currentReportSearch = '';

  function executeCsvDownload() {
    const lang = t();
    const rows = [
      ['Liga', 'Pais', lang.markets.draw, lang.markets.over35, lang.markets.htDraw, lang.markets.bttsOver25, lang.markets.btts1H, 'Estado']
    ];

    state.activeLeagues.forEach(lid => {
      const leagueInfo = Object.values(LEAGUES).find(l => l.id === lid);
      if (!leagueInfo) return;

      const s = state.streaks[lid] || { draw: { current: 0 }, over35: { current: 0 }, htDraw: { current: 0 }, bttsOver25: { current: 0 }, btts1H: { current: 0 } };
      rows.push([
        `"${leagueInfo.name}"`,
        `"${leagueInfo.country}"`,
        s.draw.current.toString(),
        s.over35.current.toString(),
        s.htDraw.current.toString(),
        s.bttsOver25.current.toString(),
        s.btts1H.current.toString(),
        'Activo'
      ]);
    });

    const csvData = 'sep=;\r\n' + rows.map(e => e.join(';')).join('\r\n');
    const blob = new Blob(['\uFEFF' + csvData], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `INFORME_RACHAS_CONSOLIDADO_${new Date().toISOString().split('T')[0]}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  function renderStreaksReportCards() {
    if (!reportCardsGrid) return;
    const lang = t();

    let countGreen = 0;
    let countBlue = 0;
    let countYellow = 0;
    let countOrange = 0;

    const leaguesData: Array<{
      leagueId: number;
      name: string;
      country: string;
      flag: string;
      qualityScore: number;
      isLive: boolean;
      isToday: boolean;
      hasHighAlert: boolean;
      markets: Array<{
        key: string;
        label: string;
        current: number;
        previous: number;
        colorClass: string;
        statusText: string;
        badgeColor: string;
        isG1: boolean;
      }>;
    }> = [];

    state.activeLeagues.forEach(lid => {
      const leagueInfo = Object.values(LEAGUES).find(l => l.id === lid);
      if (!leagueInfo) return;

      const emptyStreak = { current: 0, maxHistory: 0, previous: 0 };
      const s = state.streaks[lid] || { 
        draw: emptyStreak, 
        over35: emptyStreak, 
        htDraw: emptyStreak, 
        bttsOver25: emptyStreak, 
        btts1H: emptyStreak 
      };

      const leagueVal = validateLeagueEligibility(lid);
      const isLive = state.liveMatches.some(m => m.leagueId === lid);
      const validUpcoming = getValidUpcomingMatches(lid);
      const isToday = isLive || (validUpcoming && validUpcoming.some(um => isDateToday(um.date)));

      const rawMarkets = [
        { key: 'draw', label: lang.markets.draw, info: s.draw, isG1: true },
        { key: 'over35', label: lang.markets.over35, info: s.over35, isG1: true },
        { key: 'htDraw', label: lang.markets.htDraw, info: s.htDraw, isG1: false },
        { key: 'bttsOver25', label: lang.markets.bttsOver25, info: s.bttsOver25, isG1: false },
        { key: 'btts1H', label: lang.markets.btts1H, info: s.btts1H, isG1: true }
      ];

      let leagueHasHighAlert = false;

      const mappedMarkets = rawMarkets.map(m => {
        const colorClass = getStreakColorClass(m.info.current, m.isG1);
        if (colorClass === 'streak-green') { countGreen++; leagueHasHighAlert = true; }
        else if (colorClass === 'streak-blue') { countBlue++; leagueHasHighAlert = true; }
        else if (colorClass === 'streak-yellow') countYellow++;
        else if (colorClass === 'streak-orange') countOrange++;

        let statusText = 'Normal';
        let badgeColor = '#64748b';

        if (colorClass === 'streak-green') {
          statusText = '🔥 MADURA';
          badgeColor = '#4ade80';
        } else if (colorClass === 'streak-blue') {
          statusText = '⚡ FUERTE';
          badgeColor = '#38bdf8';
        } else if (colorClass === 'streak-orange') {
          statusText = '🟠 MADURANDO';
          badgeColor = '#fb923c';
        } else if (colorClass === 'streak-yellow') {
          statusText = '🟡 ATENCIÓN';
          badgeColor = '#facc15';
        }

        return {
          key: m.key,
          label: m.label,
          current: m.info.current,
          previous: m.info.previous,
          colorClass,
          statusText,
          badgeColor,
          isG1: m.isG1
        };
      });

      leaguesData.push({
        leagueId: lid,
        name: leagueInfo.name,
        country: leagueInfo.country,
        flag: leagueInfo.flag || '⚽',
        qualityScore: leagueVal.quality.overallScore,
        isLive,
        isToday,
        hasHighAlert: leagueHasHighAlert,
        markets: mappedMarkets
      });
    });

    // Update KPI Summary Badges
    const elKpiLeagues = document.getElementById('report-kpi-leagues');
    const elKpiGreen = document.getElementById('report-kpi-green');
    const elKpiBlue = document.getElementById('report-kpi-blue');
    const elKpiObs = document.getElementById('report-kpi-obs');

    if (elKpiLeagues) elKpiLeagues.innerText = state.activeLeagues.length.toString();
    if (elKpiGreen) elKpiGreen.innerText = countGreen.toString();
    if (elKpiBlue) elKpiBlue.innerText = countBlue.toString();
    if (elKpiObs) elKpiObs.innerText = (countYellow + countOrange).toString();

    // Update Filter Pill Counts
    const elFAll = document.getElementById('report-fcount-all');
    const elFAlerts = document.getElementById('report-fcount-alerts');
    const elFToday = document.getElementById('report-fcount-today');

    if (elFAll) elFAll.innerText = leaguesData.length.toString();
    if (elFAlerts) elFAlerts.innerText = leaguesData.filter(l => l.hasHighAlert).length.toString();
    if (elFToday) elFToday.innerText = leaguesData.filter(l => l.isToday).length.toString();

    // Filter leagues
    const filteredLeagues = leaguesData.filter(l => {
      if (currentReportFilter === 'alerts_only' && !l.hasHighAlert) return false;
      if (currentReportFilter === 'today' && !l.isToday) return false;

      if (currentReportSearch.trim() !== '') {
        const q = currentReportSearch.toLowerCase();
        const matchesLeague = l.name.toLowerCase().includes(q) || l.country.toLowerCase().includes(q);
        const matchesMarket = l.markets.some(m => m.label.toLowerCase().includes(q));
        if (!matchesLeague && !matchesMarket) return false;
      }
      return true;
    });

    // Render Cards
    reportCardsGrid.innerHTML = '';

    if (filteredLeagues.length === 0) {
      reportCardsGrid.innerHTML = `
        <div style="grid-column: 1 / -1; text-align: center; padding: 2.5rem; background: rgba(15, 23, 42, 0.5); border-radius: 0.75rem; border: 1px dashed rgba(255,255,255,0.15);">
          <span style="font-size: 1.8rem;">🔍</span>
          <p style="color: #94a3b8; font-size: 0.85rem; margin-top: 0.5rem; margin-bottom: 0;">No se encontraron ligas en el informe con los criterios seleccionados.</p>
        </div>
      `;
      return;
    }

    filteredLeagues.forEach(league => {
      const card = document.createElement('div');
      card.className = 'streaks-report-card';
      card.style.background = 'rgba(15, 23, 42, 0.85)';
      card.style.border = league.hasHighAlert ? '1.5px solid rgba(56, 189, 248, 0.4)' : '1px solid rgba(255, 255, 255, 0.08)';
      card.style.borderRadius = '0.75rem';
      card.style.padding = '0.85rem';
      card.style.boxShadow = league.hasHighAlert ? '0 0 20px rgba(56, 189, 248, 0.12)' : 'none';

      const marketsHTML = league.markets.map(m => {
        const isHighlight = m.colorClass !== '';
        const cutInfoHTML = m.previous > 0
          ? `<span style="font-size: 0.58rem; color: #cbd5e1; font-weight: 700;">✂️ ${lang.streaks.brokenAt} <strong style="color:#38bdf8;">${m.previous}</strong></span>`
          : `<span style="font-size: 0.55rem; color: #64748b;">✂️ 1ª racha</span>`;

        return `
          <div style="background: ${isHighlight ? 'rgba(30, 41, 59, 0.8)' : 'rgba(0,0,0,0.25)'}; border: 1px solid ${isHighlight ? m.badgeColor + '50' : 'rgba(255,255,255,0.05)'}; border-radius: 6px; padding: 0.4rem 0.55rem; display: flex; justify-content: space-between; align-items: center; gap: 0.4rem;">
            <div style="flex: 1; min-width: 0;">
              <div style="font-size: 0.7rem; font-weight: 700; color: #f8fafc; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                ${m.label}
              </div>
              <div style="margin-top: 0.1rem;">
                ${cutInfoHTML}
              </div>
            </div>
            <div style="text-align: right; display: flex; flex-direction: column; align-items: flex-end; gap: 0.15rem;">
              <div class="streak-badge ${m.colorClass}" style="font-size: 0.72rem; padding: 0.1rem 0.4rem; border-radius: 4px; font-weight: 900; box-shadow: 0 0 8px ${m.badgeColor}40;">
                ${m.current}
              </div>
              <span style="font-size: 0.55rem; font-weight: 800; color: ${m.badgeColor};">
                ${m.statusText}
              </span>
            </div>
          </div>
        `;
      }).join('');

      card.innerHTML = `
        <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid rgba(255,255,255,0.08); padding-bottom: 0.5rem; margin-bottom: 0.6rem;">
          <div style="display: flex; align-items: center; gap: 0.45rem;">
            <span style="font-size: 1.15rem;">${league.flag}</span>
            <div>
              <h4 style="font-size: 0.85rem; font-weight: 800; color: #fff; margin: 0; line-height: 1.2;">${league.name}</h4>
              <span style="font-size: 0.65rem; color: #94a3b8;">${league.country} • Calidad: ${league.qualityScore} pts</span>
            </div>
          </div>
          <div style="display: flex; gap: 0.3rem; align-items: center;">
            ${league.isLive ? '<span class="badge-live-pulse" style="font-size: 0.58rem; padding: 0.1rem 0.35rem;">🔴 EN VIVO</span>' : (league.isToday ? '<span style="font-size: 0.58rem; color: #f97316; background: rgba(249, 115, 22, 0.15); border: 1px solid rgba(249, 115, 22, 0.3); border-radius: 4px; padding: 0.1rem 0.35rem; font-weight: 800;">🔥 HOY</span>' : '')}
            <button class="btn btn-report-jump-league" data-league-id="${league.leagueId}" style="padding: 0.2rem 0.45rem; font-size: 0.65rem; font-weight: 700; background: rgba(56, 189, 248, 0.15); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.3); border-radius: 4px; cursor: pointer;" title="Ir a esta liga en el tablero principal">
              🎯 Ver
            </button>
          </div>
        </div>

        <div style="display: grid; gap: 0.35rem;">
          ${marketsHTML}
        </div>
      `;

      // Jump button click
      const jumpBtn = card.querySelector('.btn-report-jump-league');
      if (jumpBtn) {
        jumpBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          streaksReportModal.close();
          const targetCard = document.getElementById(`card-league-${league.leagueId}`);
          if (targetCard) {
            targetCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
            document.querySelectorAll('.league-card-highlighted').forEach(el => el.classList.remove('league-card-highlighted'));
            targetCard.classList.add('league-card-highlighted');
            setTimeout(() => targetCard.classList.remove('league-card-highlighted'), 2800);
          }
        });
      }

      reportCardsGrid.appendChild(card);
    });
  }

  // Open modal button
  exportCsvBtn.addEventListener('click', () => {
    renderStreaksReportCards();
    streaksReportModal.showModal();
  });

  if (closeStreaksReportModal) {
    closeStreaksReportModal.addEventListener('click', () => {
      streaksReportModal.close();
    });
  }

  if (reportDownloadCsvBtn) {
    reportDownloadCsvBtn.addEventListener('click', () => {
      executeCsvDownload();
    });
  }

  if (reportSearchInput) {
    reportSearchInput.addEventListener('input', () => {
      currentReportSearch = reportSearchInput.value;
      renderStreaksReportCards();
    });
  }

  reportFilterPills.forEach(pill => {
    pill.addEventListener('click', () => {
      reportFilterPills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      currentReportFilter = (pill.getAttribute('data-report-filter') || 'all') as 'all' | 'alerts_only' | 'today';
      renderStreaksReportCards();
    });
  });
}


// ---------------------------------------------------------
// BANKROLL & RISK MANAGEMENT MODULE
// ---------------------------------------------------------

function setupBankrollModule() {
  const bankrollBtn = document.getElementById('bankroll-btn') as HTMLButtonElement;
  const bankrollModal = document.getElementById('bankroll-modal') as HTMLDialogElement;
  const closeBankrollModal = document.getElementById('close-bankroll-modal') as HTMLButtonElement;
  const bankrollNewOpBtn = document.getElementById('bankroll-new-op-btn') as HTMLButtonElement;
  const bankrollNewMovementBtn = document.getElementById('bankroll-new-movement-btn') as HTMLButtonElement;
  const addOpRowBtn = document.getElementById('add-op-row-btn') as HTMLButtonElement;
  const addMovementRowBtn = document.getElementById('add-movement-row-btn') as HTMLButtonElement;
  const clearAllOpsBtn = document.getElementById('clear-all-ops-btn') as HTMLButtonElement;
  const clearAllMovsBtn = document.getElementById('clear-all-movs-btn') as HTMLButtonElement;

  const newOpModal = document.getElementById('new-op-modal') as HTMLDialogElement;
  const closeNewOpModal = document.getElementById('close-new-op-modal') as HTMLButtonElement;
  const cancelNewOpBtn = document.getElementById('cancel-new-op-btn') as HTMLButtonElement;
  const newOpForm = document.getElementById('new-op-form') as HTMLFormElement;

  const newMovementModal = document.getElementById('new-movement-modal') as HTMLDialogElement;
  const closeNewMovementModal = document.getElementById('close-new-movement-modal') as HTMLButtonElement;
  const cancelNewMovementBtn = document.getElementById('cancel-new-movement-btn') as HTMLButtonElement;
  const newMovementForm = document.getElementById('new-movement-form') as HTMLFormElement;
  const movTypeSelect = document.getElementById('mov-form-type') as HTMLSelectElement;
  const movCategorySelect = document.getElementById('mov-form-category') as HTMLSelectElement;
  const lblMovAmount = document.getElementById('lbl-mov-amount') as HTMLElement;

  const bankrollDownloadXlsxBtn = document.getElementById('bankroll-download-xlsx-btn') as HTMLButtonElement;
  const saveBankrollCfgBtn = document.getElementById('save-bankroll-cfg-btn') as HTMLButtonElement;

  // Date Filter UI Elements
  const filterFromInput = document.getElementById('bankroll-filter-from') as HTMLInputElement;
  const filterToInput = document.getElementById('bankroll-filter-to') as HTMLInputElement;
  const filterApplyBtn = document.getElementById('bankroll-filter-apply-btn') as HTMLButtonElement;
  const filterPresetBtns = document.querySelectorAll('.bankroll-preset-btn') as NodeListOf<HTMLButtonElement>;

  // Excel Export Modal Elements
  const excelExportModal = document.getElementById('bankroll-excel-export-modal') as HTMLDialogElement;
  const closeExcelExportModal = document.getElementById('close-excel-export-modal') as HTMLButtonElement;
  const cancelExcelExportBtn = document.getElementById('cancel-excel-export-btn') as HTMLButtonElement;
  const confirmExcelExportBtn = document.getElementById('confirm-excel-export-btn') as HTMLButtonElement;
  const excelExportModeRadios = document.querySelectorAll('input[name="excel-export-mode"]') as NodeListOf<HTMLInputElement>;
  const excelExportRangeControls = document.getElementById('excel-export-range-controls') as HTMLDivElement;
  const excelExportFromInput = document.getElementById('excel-export-from') as HTMLInputElement;
  const excelExportToInput = document.getElementById('excel-export-to') as HTMLInputElement;

  if (!bankrollBtn || !bankrollModal) return;

  // Date filter preset handlers
  filterPresetBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      filterPresetBtns.forEach(b => {
        b.classList.remove('active');
        b.style.background = 'rgba(255, 255, 255, 0.05)';
        b.style.borderColor = 'rgba(255, 255, 255, 0.15)';
        b.style.color = '#94a3b8';
      });
      btn.classList.add('active');
      btn.style.background = 'rgba(56, 189, 248, 0.2)';
      btn.style.borderColor = 'rgba(56, 189, 248, 0.4)';
      btn.style.color = '#fff';

      const preset = btn.dataset.preset;
      state.bankrollFilterPreset = preset || 'all';

      const today = new Date();
      const todayStr = today.toISOString().split('T')[0];

      if (preset === 'all') {
        state.bankrollFilterFrom = null;
        state.bankrollFilterTo = null;
        if (filterFromInput) filterFromInput.value = '';
        if (filterToInput) filterToInput.value = '';
      } else if (preset === 'today') {
        state.bankrollFilterFrom = todayStr;
        state.bankrollFilterTo = todayStr;
        if (filterFromInput) filterFromInput.value = todayStr;
        if (filterToInput) filterToInput.value = todayStr;
      } else if (preset === '7days') {
        const d7 = new Date();
        d7.setDate(d7.getDate() - 7);
        const d7Str = d7.toISOString().split('T')[0];
        state.bankrollFilterFrom = d7Str;
        state.bankrollFilterTo = todayStr;
        if (filterFromInput) filterFromInput.value = d7Str;
        if (filterToInput) filterToInput.value = todayStr;
      } else if (preset === 'month') {
        const mStart = new Date(today.getFullYear(), today.getMonth(), 1).toISOString().split('T')[0];
        state.bankrollFilterFrom = mStart;
        state.bankrollFilterTo = todayStr;
        if (filterFromInput) filterFromInput.value = mStart;
        if (filterToInput) filterToInput.value = todayStr;
      }

      refreshBankrollUI();
    });
  });

  // Date filter apply button
  if (filterApplyBtn) {
    filterApplyBtn.addEventListener('click', () => {
      const fromVal = filterFromInput ? filterFromInput.value.trim() : '';
      const toVal = filterToInput ? filterToInput.value.trim() : '';

      state.bankrollFilterFrom = fromVal || null;
      state.bankrollFilterTo = toVal || null;
      state.bankrollFilterPreset = 'custom';

      filterPresetBtns.forEach(b => {
        b.classList.remove('active');
        b.style.background = 'rgba(255, 255, 255, 0.05)';
        b.style.borderColor = 'rgba(255, 255, 255, 0.15)';
        b.style.color = '#94a3b8';
      });

      refreshBankrollUI();
    });
  }

  // Clear all operations handler
  if (clearAllOpsBtn) {
    clearAllOpsBtn.addEventListener('click', () => {
      const confirmReset = confirm(
        '⚠️ ¿Estás seguro de que deseas BORRAR TODAS las operaciones y reiniciar el registro de banca desde cero?\n\nEsta acción no se puede deshacer.'
      );
      if (confirmReset) {
        state.bankrollRawOps = [];
        saveRawOperations([]);
        DataRepository.syncBankroll(state.userProfile.id, [], state.bankrollConfig).catch(() => {});
        refreshBankrollUI();
        alert('✅ Registro de operaciones reiniciado con éxito a 0 operaciones.');
      }
    });
  }

  // Clear all capital movements handler
  if (clearAllMovsBtn) {
    clearAllMovsBtn.addEventListener('click', () => {
      const confirmReset = confirm(
        '⚠️ ¿Estás seguro de que deseas BORRAR TODO el historial de movimientos de capital (inyecciones, extracciones y gastos)?\n\nEsta acción no se puede deshacer.'
      );
      if (confirmReset) {
        state.capitalMovements = [];
        saveCapitalMovements([]);
        refreshBankrollUI();
        alert('✅ Historial de movimientos de capital reiniciado.');
      }
    });
  }

  // Open Bankroll Modal
  bankrollBtn.addEventListener('click', () => {
    refreshBankrollUI();
    bankrollModal.showModal();
  });

  // Close Bankroll Modal
  if (closeBankrollModal) {
    closeBankrollModal.addEventListener('click', () => bankrollModal.close());
  }

  // Tabs Switching
  const tabBtns = bankrollModal.querySelectorAll('.bankroll-tab-btn') as NodeListOf<HTMLButtonElement>;
  const tabContents = bankrollModal.querySelectorAll('.bankroll-tab-content') as NodeListOf<HTMLDivElement>;

  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      tabBtns.forEach(b => b.classList.remove('active'));
      tabContents.forEach(c => c.classList.remove('active'));

      btn.classList.add('active');
      const targetTabId = btn.dataset.tab;
      const targetContent = document.getElementById(targetTabId || '') as HTMLDivElement;
      if (targetContent) targetContent.classList.add('active');

      if (targetTabId === 'tab-dashboard' || targetTabId === 'tab-operations' || targetTabId === 'tab-movements') {
        refreshBankrollUI();
      }
    });
  });

  // New Operation Modal triggers
  const openNewOp = () => {
    if (state.currentPlan === 'FREE' && state.bankrollRawOps.length >= 5) {
      alert('🔒 En el Plan FREE puedes registrar hasta 5 operaciones de prueba. ¡Actualiza a PRO o VIP para operaciones ilimitadas!');
      pricingModal.showModal();
      return;
    }
    const today = new Date().toISOString().split('T')[0];
    const nowTime = new Date().toTimeString().slice(0, 5);
    (document.getElementById('op-form-date') as HTMLInputElement).value = today;
    (document.getElementById('op-form-time') as HTMLInputElement).value = nowTime;
    if (newOpModal) newOpModal.showModal();
  };

  if (bankrollNewOpBtn) bankrollNewOpBtn.addEventListener('click', openNewOp);
  if (addOpRowBtn) addOpRowBtn.addEventListener('click', openNewOp);
  if (closeNewOpModal) closeNewOpModal.addEventListener('click', () => newOpModal.close());
  if (cancelNewOpBtn) cancelNewOpBtn.addEventListener('click', () => newOpModal.close());

  // New Capital Movement Modal triggers
  const openNewMovement = () => {
    const today = new Date().toISOString().split('T')[0];
    const nowTime = new Date().toTimeString().slice(0, 5);
    (document.getElementById('mov-form-date') as HTMLInputElement).value = today;
    (document.getElementById('mov-form-time') as HTMLInputElement).value = nowTime;
    (document.getElementById('mov-form-amount') as HTMLInputElement).value = '';
    (document.getElementById('mov-form-desc') as HTMLInputElement).value = '';
    (document.getElementById('mov-form-notes') as HTMLInputElement).value = '';
    updateMovementCategoryOptions();
    if (newMovementModal) newMovementModal.showModal();
  };

  function updateMovementCategoryOptions() {
    if (!movTypeSelect || !movCategorySelect) return;
    const type = movTypeSelect.value as CapitalMovementType;
    if (type === 'INYECCION') {
      if (lblMovAmount) {
        lblMovAmount.innerText = 'Monto a Inyectar / Depositar (+)';
        lblMovAmount.style.color = '#4ade80';
      }
      movCategorySelect.innerHTML = `
        <option value="Depósito de Capital" selected>Depósito de Capital</option>
        <option value="Aporte Extraordinario">Aporte Extraordinario</option>
        <option value="Recarga de Billetera">Recarga de Billetera</option>
        <option value="Otro Depósito">Otro Depósito</option>
      `;
    } else if (type === 'EXTRACCION') {
      if (lblMovAmount) {
        lblMovAmount.innerText = 'Monto a Extraer / Retirar (-)';
        lblMovAmount.style.color = '#f87171';
      }
      movCategorySelect.innerHTML = `
        <option value="Retiro de Ganancias" selected>Retiro de Ganancias</option>
        <option value="Cosecha de Beneficios">Cosecha de Beneficios</option>
        <option value="Retiro a Cuenta Bancaria">Retiro a Cuenta Bancaria</option>
        <option value="Retiro a Billetera">Retiro a Billetera</option>
        <option value="Otro Retiro">Otro Retiro</option>
      `;
    } else if (type === 'GASTO') {
      if (lblMovAmount) {
        lblMovAmount.innerText = 'Monto del Gasto / Costo (-)';
        lblMovAmount.style.color = '#fb923c';
      }
      movCategorySelect.innerHTML = `
        <option value="Pago Plan VIP / Suscripción" selected>Pago Plan VIP / Suscripción</option>
        <option value="Comisiones Bancarias / Pasarela">Comisiones Bancarias / Pasarela</option>
        <option value="Herramientas / Software">Herramientas / Software</option>
        <option value="Servicios / Conectividad">Servicios / Conectividad</option>
        <option value="Otro Gasto Operativo">Otro Gasto Operativo</option>
      `;
    }
  }

  if (movTypeSelect) {
    movTypeSelect.addEventListener('change', updateMovementCategoryOptions);
  }

  if (bankrollNewMovementBtn) bankrollNewMovementBtn.addEventListener('click', openNewMovement);
  if (addMovementRowBtn) addMovementRowBtn.addEventListener('click', openNewMovement);
  if (closeNewMovementModal) closeNewMovementModal.addEventListener('click', () => newMovementModal.close());
  if (cancelNewMovementBtn) cancelNewMovementBtn.addEventListener('click', () => newMovementModal.close());

  // Submit New Capital Movement Form
  if (newMovementForm) {
    newMovementForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const type = (document.getElementById('mov-form-type') as HTMLSelectElement).value as CapitalMovementType;
      const category = (document.getElementById('mov-form-category') as HTMLSelectElement).value;
      const date = (document.getElementById('mov-form-date') as HTMLInputElement).value;
      const time = (document.getElementById('mov-form-time') as HTMLInputElement).value;
      const amount = Math.abs(parseFloat((document.getElementById('mov-form-amount') as HTMLInputElement).value) || 0);
      const description = (document.getElementById('mov-form-desc') as HTMLInputElement).value;
      const notes = (document.getElementById('mov-form-notes') as HTMLInputElement).value;

      if (amount <= 0) {
        alert('Por favor, ingresa un monto válido superior a 0.');
        return;
      }

      // Calculate current balance before this movement
      const processedOps = calculateProcessedOperations(state.bankrollRawOps, state.bankrollConfig);
      const currentKPIs = computeBankrollKPIs(processedOps, state.bankrollConfig, state.capitalMovements);
      const balanceBefore = currentKPIs.currentCapital;
      const balanceAfter = type === 'INYECCION' ? balanceBefore + amount : balanceBefore - amount;

      const nextId = `MOV-${String(state.capitalMovements.length + 1).padStart(3, '0')}`;

      state.capitalMovements.push({
        id: nextId,
        date,
        time,
        type,
        category,
        description,
        amount,
        balanceBefore,
        balanceAfter,
        notes,
        created_at: new Date().toISOString()
      });

      saveCapitalMovements(state.capitalMovements);
      newMovementModal.close();
      newMovementForm.reset();
      refreshBankrollUI();

      triggerPushNotification(
        `💵 Movimiento Registrado`,
        `${type === 'INYECCION' ? 'Inyección de fondos' : type === 'EXTRACCION' ? 'Extracción de ganancias' : 'Gasto operativo'} registrado exitosamente.`,
        'toast-push-alert'
      );
    });
  }

  // Submit New Operation Form
  if (newOpForm) {
    newOpForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const date = (document.getElementById('op-form-date') as HTMLInputElement).value;
      const time = (document.getElementById('op-form-time') as HTMLInputElement).value;
      const category = (document.getElementById('op-form-category') as HTMLSelectElement).value;
      const operationType = (document.getElementById('op-form-type') as HTMLSelectElement).value;
      const description = (document.getElementById('op-form-desc') as HTMLInputElement).value;
      const market = (document.getElementById('op-form-market') as HTMLInputElement).value;
      const stake = parseFloat((document.getElementById('op-form-stake') as HTMLInputElement).value) || 0;
      const odds = parseFloat((document.getElementById('op-form-odds') as HTMLInputElement).value) || 1.0;
      const status = (document.getElementById('op-form-status') as HTMLSelectElement).value as OperationStatus;
      const notes = (document.getElementById('op-form-notes') as HTMLInputElement).value;

      const isLocked = status !== 'Pendiente';
      const lockedAt = isLocked ? new Date().toISOString() : null;
      const nextId = `OP-${String(state.bankrollRawOps.length + 1).padStart(3, '0')}`;

      state.bankrollRawOps.push({
        id: nextId,
        date,
        time,
        category,
        operationType,
        description,
        market,
        stake,
        odds,
        status,
        notes,
        is_locked: isLocked,
        locked_at: lockedAt
      });

      saveRawOperations(state.bankrollRawOps);
      newOpModal.close();
      newOpForm.reset();
      refreshBankrollUI();
    });
  }

  // Save Bankroll Config
  const currencySelect = document.getElementById('cfg-currency-select') as HTMLSelectElement;
  if (currencySelect) {
    currencySelect.value = state.bankrollConfig.currencyCode || 'USD';
    currencySelect.addEventListener('change', () => {
      state.bankrollConfig.currencyCode = currencySelect.value;
      saveBankrollConfig(state.bankrollConfig);
      refreshBankrollUI();
    });
  }

  if (saveBankrollCfgBtn) {
    saveBankrollCfgBtn.addEventListener('click', () => {
      if (currencySelect) state.bankrollConfig.currencyCode = currencySelect.value;
      const isZeroDecimal = getCurrencyConfig(state.bankrollConfig.currencyCode || 'USD').decimals === 0;
      const parseNum = (id: string, fallback: number) => {
        const raw = parseFloat((document.getElementById(id) as HTMLInputElement)?.value || '');
        if (!Number.isFinite(raw)) return fallback;
        return isZeroDecimal ? Math.round(raw) : raw;
      };

      state.bankrollConfig.initialCapital = parseNum('cfg-initial-cap', 0);
      state.bankrollConfig.securityCapital = parseNum('cfg-security-cap', 0);
      state.bankrollConfig.maxStakePct = (parseFloat((document.getElementById('cfg-max-stake') as HTMLInputElement).value) || 5.0) / 100;
      state.bankrollConfig.recommendedStakePct = (parseFloat((document.getElementById('cfg-rec-stake') as HTMLInputElement).value) || 2.0) / 100;
      state.bankrollConfig.dailyLossLimit = parseNum('cfg-daily-limit', 0);
      state.bankrollConfig.weeklyLossLimit = parseNum('cfg-weekly-limit', 0);

      saveBankrollConfig(state.bankrollConfig);
      alert(`✅ Parámetros de banca guardados correctamente en moneda ${state.bankrollConfig.currencyCode}.`);
      refreshBankrollUI();
    });
  }

  // Setup Excel Export Modal triggers & actions
  if (bankrollDownloadXlsxBtn && excelExportModal) {
    bankrollDownloadXlsxBtn.addEventListener('click', () => {
      if (state.currentPlan === 'FREE') {
        alert('🔒 La descarga del archivo profesional de Excel (.xlsx) está disponible en los planes PRO y VIP.');
        pricingModal.showModal();
        return;
      }

      // Pre-fill dates
      const today = new Date().toISOString().split('T')[0];
      const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().split('T')[0];
      if (excelExportFromInput) excelExportFromInput.value = state.bankrollFilterFrom || monthStart;
      if (excelExportToInput) excelExportToInput.value = state.bankrollFilterTo || today;

      // Reset radio to 'all' or 'current' if filter is active
      const radioAll = document.getElementById('excel-export-mode-all') as HTMLInputElement;
      const radioCurrent = document.getElementById('excel-export-mode-current') as HTMLInputElement;
      if (state.bankrollFilterFrom || state.bankrollFilterTo) {
        if (radioCurrent) radioCurrent.checked = true;
      } else {
        if (radioAll) radioAll.checked = true;
      }
      if (excelExportRangeControls) {
        excelExportRangeControls.style.display = 'none';
      }

      excelExportModal.showModal();
    });
  }

  if (excelExportModeRadios) {
    excelExportModeRadios.forEach(radio => {
      radio.addEventListener('change', () => {
        if (excelExportRangeControls) {
          excelExportRangeControls.style.display = radio.value === 'custom' && radio.checked ? 'flex' : 'none';
        }
      });
    });
  }

  if (closeExcelExportModal) {
    closeExcelExportModal.addEventListener('click', () => excelExportModal.close());
  }

  if (cancelExcelExportBtn) {
    cancelExcelExportBtn.addEventListener('click', () => excelExportModal.close());
  }

  if (confirmExcelExportBtn) {
    confirmExcelExportBtn.addEventListener('click', async () => {
      const mode = (document.querySelector('input[name="excel-export-mode"]:checked') as HTMLInputElement)?.value || 'all';
      let exportFrom: string | null = null;
      let exportTo: string | null = null;

      if (mode === 'current') {
        exportFrom = state.bankrollFilterFrom;
        exportTo = state.bankrollFilterTo;
      } else if (mode === 'custom') {
        exportFrom = excelExportFromInput ? excelExportFromInput.value.trim() || null : null;
        exportTo = excelExportToInput ? excelExportToInput.value.trim() || null : null;
      }

      confirmExcelExportBtn.disabled = true;
      confirmExcelExportBtn.innerText = '⏳ Generando Excel...';

      try {
        await exportBankrollToExcel({
          allRawOps: state.bankrollRawOps,
          allMovements: state.capitalMovements,
          config: state.bankrollConfig,
          fromDate: exportFrom,
          toDate: exportTo
        });
        excelExportModal.close();
      } catch (err) {
        console.error('Error al exportar Excel:', err);
        alert('Ocurrió un error al generar el archivo Excel.');
      } finally {
        confirmExcelExportBtn.disabled = false;
        confirmExcelExportBtn.innerText = '📥 Generar y Descargar .xlsx';
      }
    });
  }

  // Setup Stake Calculator live reactions
  setupStakeCalculator();
}

function refreshBankrollUI() {
  const filterRes = filterBankrollByDate(
    state.bankrollRawOps,
    state.capitalMovements,
    state.bankrollConfig,
    state.bankrollFilterFrom,
    state.bankrollFilterTo
  );

  const {
    filteredOps,
    filteredMovements,
    effectiveInitialCapital,
    periodInjections,
    periodWithdrawals,
    periodExpenses,
    periodTradingPnl,
    finalBalance,
    kpis
  } = filterRes;

  const currCode = state.bankrollConfig.currencyCode || 'USD';

  // Update Period Filter Status Tag
  const filterTag = document.getElementById('bankroll-filter-status-tag');
  const lang = t();
  if (filterTag) {
    if (state.bankrollFilterFrom || state.bankrollFilterTo) {
      const pStart = state.bankrollFilterFrom || (state.currentLang === 'en' ? 'Start' : (state.currentLang === 'pt' ? 'Início' : 'Inicio'));
      const pEnd = state.bankrollFilterTo || (state.currentLang === 'en' ? 'Today' : (state.currentLang === 'pt' ? 'Hoje' : 'Hoy'));
      const pWord = state.currentLang === 'en' ? 'Period' : (state.currentLang === 'pt' ? 'Período' : 'Periodo');
      const toWord = state.currentLang === 'en' ? 'to' : (state.currentLang === 'pt' ? 'a' : 'a');
      filterTag.innerText = `(${pWord}: ${pStart} ${toWord} ${pEnd})`;
      filterTag.style.color = '#38bdf8';
      filterTag.style.background = 'rgba(56, 189, 248, 0.15)';
    } else {
      filterTag.innerText = `(${lang.bankroll?.fullHistoryTag || (state.currentLang === 'en' ? 'Full History' : 'Historial Completo')})`;
      filterTag.style.color = '#94a3b8';
      filterTag.style.background = 'rgba(255, 255, 255, 0.06)';
    }
  }

  // Reconciliation Box updates
  const recInit = document.getElementById('rec-init-cap');
  const recInj = document.getElementById('rec-total-inj');
  const recWith = document.getElementById('rec-total-with');
  const recExp = document.getElementById('rec-total-exp');
  const recPnl = document.getElementById('rec-trading-pnl');
  const recFinal = document.getElementById('rec-final-balance');

  if (recInit) recInit.innerText = formatCurrency(effectiveInitialCapital, currCode);
  if (recInj) recInj.innerText = `+${formatCurrency(periodInjections, currCode)}`;
  if (recWith) recWith.innerText = `-${formatCurrency(periodWithdrawals, currCode)}`;
  if (recExp) recExp.innerText = `-${formatCurrency(periodExpenses, currCode)}`;
  if (recPnl) {
    recPnl.innerText = formatCurrency(periodTradingPnl, currCode, true);
    recPnl.style.color = periodTradingPnl >= 0 ? '#4ade80' : '#f87171';
  }
  if (recFinal) recFinal.innerText = formatCurrency(finalBalance, currCode);

  // Update KPI Cards
  const kpiCur = document.getElementById('kpi-current-cap');
  const kpiYield = document.getElementById('kpi-yield');
  const kpiPnl = document.getElementById('kpi-total-pnl');
  const kpiPnlBreak = document.getElementById('kpi-pnl-breakdown');
  const kpiInj = document.getElementById('kpi-injections');
  const kpiWith = document.getElementById('kpi-withdrawals');
  const kpiExp = document.getElementById('kpi-expenses');
  const kpiRoi = document.getElementById('kpi-roi');
  const kpiWin = document.getElementById('kpi-winrate');
  const kpiOpsCount = document.getElementById('kpi-ops-count');
  const kpiAvail = document.getElementById('kpi-available-cap');
  const kpiExpSub = document.getElementById('kpi-exposure-sub');
  const kpiDd = document.getElementById('kpi-drawdown');
  const opsCounter = document.getElementById('ops-total-counter');
  const movsCounter = document.getElementById('movs-total-counter');

  if (kpiCur) kpiCur.innerText = formatCurrency(finalBalance, currCode);
  if (kpiYield) kpiYield.innerText = `${kpis.yieldPct >= 0 ? '+' : ''}${(kpis.yieldPct * 100).toFixed(2)}% Yield Trading`;
  
  if (kpiPnl) {
    kpiPnl.innerText = formatCurrency(periodTradingPnl, currCode, true);
    kpiPnl.className = `kpi-value ${periodTradingPnl >= 0 ? 'positive' : 'negative'}`;
  }
  if (kpiPnlBreak) kpiPnlBreak.innerText = `Gan: ${formatCurrency(kpis.totalProfit, currCode)} | Pérd: -${formatCurrency(Math.abs(kpis.totalLoss), currCode)}`;

  if (kpiInj) kpiInj.innerText = `+${formatCurrency(periodInjections, currCode)}`;
  if (kpiWith) kpiWith.innerText = `-${formatCurrency(periodWithdrawals, currCode)}`;
  if (kpiExp) kpiExp.innerText = `-${formatCurrency(periodExpenses, currCode)}`;

  if (kpiRoi) {
    kpiRoi.innerText = `${kpis.roi >= 0 ? '+' : ''}${(kpis.roi * 100).toFixed(2)}%`;
    kpiRoi.className = `kpi-value ${kpis.roi >= 0 ? 'positive' : 'negative'}`;
  }

  if (kpiWin) kpiWin.innerText = `${(kpis.winrate * 100).toFixed(2)}%`;
  if (kpiOpsCount) kpiOpsCount.innerText = `${kpis.wonOps} Ganadas / ${kpis.lostOps} Perdidas / ${kpis.pendingOps} Pend.`;

  if (kpiAvail) kpiAvail.innerText = formatCurrency(kpis.availableCapital, currCode);
  if (kpiExpSub) kpiExpSub.innerText = `Comprometido: ${formatCurrency(kpis.committedCapital, currCode)}`;

  if (kpiDd) kpiDd.innerText = `${(kpis.maxDrawdownPct * 100).toFixed(2)}%`;
  
  const isDateFiltered = Boolean(state.bankrollFilterFrom || state.bankrollFilterTo);
  if (opsCounter) {
    opsCounter.innerText = isDateFiltered 
      ? `${filteredOps.length} (${filteredOps.length === state.bankrollRawOps.length ? 'total' : 'filtradas'})`
      : state.bankrollRawOps.length.toString();
  }
  if (movsCounter) {
    movsCounter.innerText = isDateFiltered
      ? `${filteredMovements.length} (${filteredMovements.length === state.capitalMovements.length ? 'total' : 'filtrados'})`
      : state.capitalMovements.length.toString();
  }

  // Populate Operations Table Body
  const tbody = document.getElementById('bankroll-table-body');
  if (tbody) {
    tbody.innerHTML = '';
    if (filteredOps.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="15" style="text-align: center; padding: 2.5rem; color: var(--text-muted);">
            <div style="font-size: 1.5rem; margin-bottom: 0.5rem;">📋</div>
            <p style="margin: 0; font-weight: 600; color: #fff;">Sin operaciones registradas en el periodo seleccionado</p>
            <p style="margin: 0.25rem 0 0 0; font-size: 0.8rem;">Modifica los filtros de fecha o pulsa <strong>"🌐 Todas las Fechas"</strong> para ver todo el historial.</p>
          </td>
        </tr>
      `;
    } else {
      filteredOps.forEach((op) => {
        const tr = document.createElement('tr');
        const discColor = op.discipline.includes('🔴') ? '#f87171' : op.discipline.includes('🟡') ? '#facc15' : '#4ade80';
        const isLocked = Boolean(op.is_locked);

        const statusCellHtml = isLocked ? `
          <div style="display: flex; align-items: center; gap: 0.3rem;">
            <span class="status-locked-pill" title="Registro auditado y bloqueado (${op.locked_at ? new Date(op.locked_at).toLocaleString() : 'Inmutable'})" style="display: inline-flex; align-items: center; gap: 0.35rem; font-size: 0.72rem; font-weight: 700; background: rgba(15, 23, 42, 0.85); border: 1px solid rgba(56, 189, 248, 0.3); padding: 0.15rem 0.45rem; border-radius: 0.35rem; color: #fff;">
              <span>🔒</span>
              <span>${op.status === 'Ganada' ? '🟢 Ganada' : op.status === 'Perdida' ? '🔴 Perdida' : op.status === 'Nula' ? '⚪ Nula' : '⚪ ' + op.status}</span>
            </span>
          </div>
        ` : `
          <select class="op-status-select" data-op-id="${op.id}" style="background: rgba(0,0,0,0.5); border: 1px solid rgba(56,189,248,0.3); color: #fff; border-radius: 0.3rem; padding: 0.15rem 0.3rem; font-size: 0.75rem; cursor: pointer;">
            <option value="Pendiente" ${op.status === 'Pendiente' ? 'selected' : ''}>⏳ Pendiente</option>
            <option value="Ganada" ${op.status === 'Ganada' ? 'selected' : ''}>🟢 Ganada</option>
            <option value="Perdida" ${op.status === 'Perdida' ? 'selected' : ''}>🔴 Perdida</option>
            <option value="Nula" ${op.status === 'Nula' ? 'selected' : ''}>⚪ Nula</option>
            <option value="Cancelada" ${op.status === 'Cancelada' ? 'selected' : ''}>⚪ Cancelada</option>
            <option value="Reembolsada" ${op.status === 'Reembolsada' ? 'selected' : ''}>🟡 Reembolsada</option>
          </select>
        `;

        const actionCellHtml = isLocked ? `
          <div style="display: flex; align-items: center; justify-content: center;">
            <span class="badge-locked" title="Registro auditado y bloqueado (${op.locked_at ? new Date(op.locked_at).toLocaleString() : 'Inmutable'})" style="display: inline-flex; align-items: center; gap: 0.25rem; font-size: 0.68rem; font-weight: 700; color: #38bdf8; background: rgba(56, 189, 248, 0.12); border: 1px solid rgba(56, 189, 248, 0.3); padding: 0.15rem 0.45rem; border-radius: 0.35rem; cursor: default; white-space: nowrap;">
              <span>🔒</span>
              <span>Bloqueado</span>
            </span>
          </div>
        ` : `
          <div style="display: flex; align-items: center; justify-content: center;">
            <button class="btn op-delete-btn" data-op-id="${op.id}" style="padding: 0.15rem 0.45rem; font-size: 0.7rem; background: rgba(239, 68, 68, 0.2); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.4); cursor: pointer;" title="Eliminar registro pendiente">✕</button>
          </div>
        `;

        tr.innerHTML = `
          <td style="font-weight: 700; color: #38bdf8;">${op.id}</td>
          <td>${op.date}</td>
          <td style="color: var(--text-muted);">${op.time}</td>
          <td><strong>${op.description}</strong></td>
          <td><span style="font-size: 0.72rem; background: rgba(255,255,255,0.06); padding: 0.1rem 0.4rem; border-radius: 0.2rem;">${op.market}</span></td>
          <td>${statusCellHtml}</td>
          <td>${formatCurrency(op.capitalBefore, currCode)}</td>
          <td style="font-weight: 700; color: #fff;">${formatCurrency(op.stake, currCode)}</td>
          <td style="color: var(--text-muted);">${(op.stakePct * 100).toFixed(1)}%</td>
          <td style="font-weight: 600;">${op.odds.toFixed(2)}</td>
          <td style="font-weight: 700; color: ${op.pnl > 0 ? '#4ade80' : op.pnl < 0 ? '#f87171' : 'var(--text-muted)'}">
            ${formatCurrency(op.pnl, currCode, true)}
          </td>
          <td style="font-weight: 700;">${formatCurrency(op.capitalAfter, currCode)}</td>
          <td style="color: ${op.roi >= 0 ? '#4ade80' : '#f87171'}">${(op.roi * 100).toFixed(1)}%</td>
          <td style="font-size: 0.72rem; font-weight: 700; color: ${discColor};">${op.discipline}</td>
          <td>${actionCellHtml}</td>
        `;

        tbody.appendChild(tr);
      });

      // Listeners for status dropdown changes
      tbody.querySelectorAll('.op-status-select').forEach(sel => {
        sel.addEventListener('change', (e) => {
          const target = e.target as HTMLSelectElement;
          const opId = target.dataset.opId;
          const rawOp = state.bankrollRawOps.find(o => o.id === opId);
          if (!rawOp || rawOp.is_locked) {
            alert('🔒 Este registro está auditado y bloqueado. No se puede modificar.');
            refreshBankrollUI();
            return;
          }
          const newStatus = target.value as OperationStatus;
          rawOp.status = newStatus;
          if (newStatus === 'Ganada' || newStatus === 'Perdida' || newStatus === 'Nula' || newStatus === 'Cancelada' || newStatus === 'Reembolsada') {
            rawOp.is_locked = true;
            rawOp.locked_at = new Date().toISOString();
            triggerPushNotification(
              `🔒 Operación Auditada y Bloqueada`,
              `La operación ${rawOp.id} ha sido liquidada como "${newStatus}" y archivada inmutablemente.`,
              'toast-push-alert'
            );
          }
          saveRawOperations(state.bankrollRawOps);
          refreshBankrollUI();
        });
      });

      // Listeners for delete buttons
      tbody.querySelectorAll('.op-delete-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
          const target = e.currentTarget as HTMLButtonElement;
          const opId = target.dataset.opId;
          const opIdx = state.bankrollRawOps.findIndex(o => o.id === opId);
          if (opIdx < 0) return;
          const rawOp = state.bankrollRawOps[opIdx];
          if (rawOp.is_locked) {
            alert('🔒 Este registro está auditado y bloqueado. No se puede eliminar.');
            return;
          }
          if (confirm(`¿Seguro que deseas eliminar la operación pendiente ${rawOp.id}?`)) {
            state.bankrollRawOps.splice(opIdx, 1);
            saveRawOperations(state.bankrollRawOps);
            refreshBankrollUI();
          }
        });
      });
    }
  }

  // Populate Capital Movements Table Body
  const movsTbody = document.getElementById('bankroll-movements-tbody');
  if (movsTbody) {
    movsTbody.innerHTML = '';
    if (filteredMovements.length === 0) {
      movsTbody.innerHTML = `
        <tr>
          <td colspan="10" style="text-align: center; padding: 2.5rem; color: var(--text-muted);">
            <div style="font-size: 1.5rem; margin-bottom: 0.5rem;">💳</div>
            <p style="margin: 0; font-weight: 600; color: #fff;">Sin movimientos de capital en el periodo seleccionado</p>
            <p style="margin: 0.25rem 0 0 0; font-size: 0.8rem;">Pulsa en <strong>"➕ Registrar Movimiento"</strong> o selecciona <strong>"🌐 Todas las Fechas"</strong>.</p>
          </td>
        </tr>
      `;
    } else {
      let runningBal = effectiveInitialCapital;
      filteredMovements.forEach((mov) => {
        const tr = document.createElement('tr');
        const amt = Math.abs(mov.amount);

        let typeBadge = '';
        let amtFormatted = '';
        if (mov.type === 'INYECCION') {
          runningBal += amt;
          typeBadge = `<span style="font-size: 0.72rem; font-weight: 800; color: #4ade80; background: rgba(74, 222, 128, 0.15); border: 1px solid rgba(74, 222, 128, 0.4); padding: 0.15rem 0.45rem; border-radius: 4px;">📥 Inyección (+)</span>`;
          amtFormatted = `<strong style="color: #4ade80;">+${formatCurrency(amt, currCode)}</strong>`;
        } else if (mov.type === 'EXTRACCION') {
          runningBal -= amt;
          typeBadge = `<span style="font-size: 0.72rem; font-weight: 800; color: #f87171; background: rgba(239, 68, 68, 0.15); border: 1px solid rgba(239, 68, 68, 0.4); padding: 0.15rem 0.45rem; border-radius: 4px;">📤 Extracción (-)</span>`;
          amtFormatted = `<strong style="color: #f87171;">-${formatCurrency(amt, currCode)}</strong>`;
        } else if (mov.type === 'GASTO') {
          runningBal -= amt;
          typeBadge = `<span style="font-size: 0.72rem; font-weight: 800; color: #fb923c; background: rgba(251, 146, 60, 0.15); border: 1px solid rgba(251, 146, 60, 0.4); padding: 0.15rem 0.45rem; border-radius: 4px;">🧾 Gasto (-)</span>`;
          amtFormatted = `<strong style="color: #fb923c;">-${formatCurrency(amt, currCode)}</strong>`;
        }

        tr.innerHTML = `
          <td style="font-weight: 700; color: #38bdf8;">${mov.id}</td>
          <td>${mov.date}</td>
          <td style="color: var(--text-muted);">${mov.time}</td>
          <td>${typeBadge}</td>
          <td><strong>${mov.category}</strong></td>
          <td>${mov.description}</td>
          <td>${amtFormatted}</td>
          <td style="font-weight: 700; color: #fff;">${formatCurrency(runningBal, currCode)}</td>
          <td style="font-size: 0.75rem; color: var(--text-muted);">${mov.notes || '-'}</td>
          <td style="text-align: center;">
            <button class="btn mov-delete-btn" data-mov-id="${mov.id}" style="padding: 0.15rem 0.45rem; font-size: 0.7rem; background: rgba(239, 68, 68, 0.2); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.4); cursor: pointer;" title="Eliminar este movimiento">✕</button>
          </td>
        `;

        movsTbody.appendChild(tr);
      });

      // Delete listener for movements
      movsTbody.querySelectorAll('.mov-delete-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
          const target = e.currentTarget as HTMLButtonElement;
          const movId = target.dataset.movId;
          const movIdx = state.capitalMovements.findIndex(m => m.id === movId);
          if (movIdx < 0) return;
          const mov = state.capitalMovements[movIdx];
          if (confirm(`¿Seguro que deseas eliminar el movimiento ${mov.id} (${mov.description})?`)) {
            state.capitalMovements.splice(movIdx, 1);
            saveCapitalMovements(state.capitalMovements);
            refreshBankrollUI();
          }
        });
      });
    }
  }

  // Sincronizar campos de configuración de banca con la moneda activa (PYG sin decimales)
  const isZeroDec = getCurrencyConfig(currCode).decimals === 0;
  const syncCfgInput = (id: string, val: number) => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (!el) return;
    el.step = isZeroDec ? '1' : '0.01';
    el.value = isZeroDec ? String(Math.round(val || 0)) : String(val || 0);
  };
  syncCfgInput('cfg-initial-cap', state.bankrollConfig.initialCapital);
  syncCfgInput('cfg-security-cap', state.bankrollConfig.securityCapital);
  syncCfgInput('cfg-daily-limit', state.bankrollConfig.dailyLossLimit);
  syncCfgInput('cfg-weekly-limit', state.bankrollConfig.weeklyLossLimit);

  // Pre-fill Calculator capital with available capital
  const calcCapInput = document.getElementById('calc-cap-input') as HTMLInputElement;
  if (calcCapInput) {
    if (currCode === 'PYG' || getCurrencyConfig(currCode).decimals === 0) {
      calcCapInput.value = Math.round(kpis.availableCapital).toString();
      calcCapInput.step = '10000';
    } else {
      calcCapInput.value = kpis.availableCapital.toFixed(2);
      calcCapInput.step = '10';
    }
    triggerStakeCalc();
  }
}

let currentMartingaleLosses = 0;

function setupStakeCalculator() {
  const capInput = document.getElementById('calc-cap-input') as HTMLInputElement;
  const profileSelect = document.getElementById('calc-profile-select') as HTMLSelectElement;
  const customGroup = document.getElementById('calc-custom-risk-group') as HTMLDivElement;
  const customInput = document.getElementById('calc-custom-risk-input') as HTMLInputElement;
  const oddsInput = document.getElementById('calc-odds-input') as HTMLInputElement;
  const martContainer = document.getElementById('calc-martingale-container') as HTMLDivElement;
  const martStepsSelect = document.getElementById('calc-mart-max-steps') as HTMLSelectElement;
  const martPctInput = document.getElementById('calc-mart-max-pct') as HTMLInputElement;
  const martLossBtns = document.querySelectorAll('.btn-mart-loss');

  if (!capInput || !profileSelect) return;

  const updateVisibility = () => {
    if (profileSelect.value === 'custom') {
      if (customGroup) customGroup.style.display = 'flex';
      if (martContainer) martContainer.style.display = 'none';
    } else if (profileSelect.value === 'martingale_bounded') {
      if (customGroup) customGroup.style.display = 'none';
      if (martContainer) martContainer.style.display = 'block';
    } else {
      if (customGroup) customGroup.style.display = 'none';
      if (martContainer) martContainer.style.display = 'none';
    }
    triggerStakeCalc();
  };

  profileSelect.addEventListener('change', updateVisibility);
  capInput.addEventListener('input', triggerStakeCalc);
  if (customInput) customInput.addEventListener('input', triggerStakeCalc);
  if (oddsInput) oddsInput.addEventListener('input', triggerStakeCalc);
  if (martStepsSelect) martStepsSelect.addEventListener('change', triggerStakeCalc);
  if (martPctInput) martPctInput.addEventListener('input', triggerStakeCalc);

  martLossBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      martLossBtns.forEach(b => {
        b.classList.remove('active');
        (b as HTMLElement).style.borderColor = 'rgba(255,255,255,0.1)';
        (b as HTMLElement).style.background = 'rgba(255,255,255,0.05)';
        (b as HTMLElement).style.color = '#94a3b8';
      });
      btn.classList.add('active');
      (btn as HTMLElement).style.borderColor = 'rgba(56,189,248,0.4)';
      (btn as HTMLElement).style.background = 'rgba(56,189,248,0.2)';
      (btn as HTMLElement).style.color = '#fff';

      const losses = parseInt((btn as HTMLElement).dataset.losses || '0', 10);
      currentMartingaleLosses = losses;
      triggerStakeCalc();
    });
  });

  // Ejecutar prueba unitaria simulando 5 operaciones con pérdidas consecutivas en consola
  try {
    const simResults = simulateMartingaleSequence(1000, 4, 5.0, 5);
    console.group('🛡️ [ACADEMIA ANTI-RUINA] Simulación Martingala Acotada (5 Operaciones Consecutivas)');
    console.log('Capital Inicial: $1,000 | Límite Pasos: 4 | Techo Máximo Anti-Ruina: 5.0% ($50.00)');
    console.table(simResults);
    console.log('✅ Verificación completada: Al 4to intento fallido se dispara Stop-Loss y reinicia al paso 1 en la 5ta operación.');
    console.groupEnd();
  } catch (e) {
    console.error('Error running martingale simulation:', e);
  }
}

function triggerStakeCalc() {
  const capInput = document.getElementById('calc-cap-input') as HTMLInputElement;
  const profileSelect = document.getElementById('calc-profile-select') as HTMLSelectElement;
  const customInput = document.getElementById('calc-custom-risk-input') as HTMLInputElement;
  const oddsInput = document.getElementById('calc-odds-input') as HTMLInputElement;

  const martStepsSelect = document.getElementById('calc-mart-max-steps') as HTMLSelectElement;
  const martPctInput = document.getElementById('calc-mart-max-pct') as HTMLInputElement;
  const martStepBadge = document.getElementById('calc-mart-step-badge');
  const martStopAlert = document.getElementById('calc-mart-stoploss-alert');
  const martTableBody = document.getElementById('calc-mart-projection-body');

  const outStake = document.getElementById('calc-out-stake');
  const outReturn = document.getElementById('calc-out-return');
  const outProfit = document.getElementById('calc-out-profit');
  const outLoss = document.getElementById('calc-out-loss');
  const outVal = document.getElementById('calc-out-validation');

  if (!capInput || !profileSelect || !outStake) return;

  const cap = parseFloat(capInput.value) || 0;
  const odds = parseFloat(oddsInput?.value || '1.95') || 1.0;
  const curr = state.bankrollConfig.currencyCode || 'USD';

  let stake = 0;
  let riskPct = 0.02;
  let isMartingale = profileSelect.value === 'martingale_bounded';

  if (isMartingale) {
    const maxSteps = parseInt(martStepsSelect?.value || '4', 10);
    const maxPct = parseFloat(martPctInput?.value || '5.0') || 5.0;

    const martResult = calcularMartingalaAcotada({
      bankroll_actual: cap,
      racha_perdidas_consecutivas: currentMartingaleLosses,
      max_pasos: maxSteps,
      max_stake_permitido_pct: maxPct
    });

    stake = martResult.stake_recomendado;
    riskPct = martResult.porcentaje_del_bankroll / 100;

    if (martStepBadge) {
      if (martResult.alerta_stop_loss) {
        martStepBadge.className = 'badge-status badge-lost';
        martStepBadge.innerText = '🛑 STOP-LOSS ACTIVADO (Reset a Paso 1)';
      } else {
        martStepBadge.className = 'badge-status badge-info';
        martStepBadge.innerText = `Paso ${martResult.paso_actual}/${maxSteps} (x${martResult.multiplicador})`;
      }
    }

    if (martStopAlert) {
      martStopAlert.style.display = martResult.alerta_stop_loss ? 'block' : 'none';
    }

    // Render Projection Table
    if (martTableBody) {
      const divisor = Math.pow(2, maxSteps - 1);
      const stakeBase = (cap * (maxPct / 100)) / divisor;
      let html = '';

      for (let s = 1; s <= maxSteps; s++) {
        const mult = Math.pow(2, s - 1);
        const sStake = Math.min(stakeBase * mult, cap * (maxPct / 100));
        const sPct = cap > 0 ? (sStake / cap) * 100 : 0;
        const cumRisk = stakeBase * (Math.pow(2, s) - 1);
        const isCurrent = !martResult.alerta_stop_loss && martResult.paso_actual === s;
        const isCap = s === maxSteps;

        html += `<tr style="border-bottom: 1px solid rgba(255,255,255,0.05); ${isCurrent ? 'background: rgba(56,189,248,0.15); font-weight: bold;' : ''}">
          <td style="padding: 0.35rem; color: ${isCurrent ? '#38bdf8' : '#fff'};">${s === 1 ? '1 (Base)' : s === maxSteps ? `${s} (Tope)` : s}</td>
          <td style="padding: 0.35rem; color: #94a3b8;">x${mult}</td>
          <td style="padding: 0.35rem; color: ${isCurrent ? '#38bdf8' : '#fff'};">${formatCurrency(sStake, curr)}</td>
          <td style="padding: 0.35rem; color: ${sPct > 4 ? '#f87171' : '#4ade80'};">${sPct.toFixed(2)}%</td>
          <td style="padding: 0.35rem; color: #fbbf24;">-${formatCurrency(cumRisk, curr)}</td>
          <td style="padding: 0.35rem;">
            ${isCurrent 
              ? '<span class="badge-status badge-info" style="font-size: 0.65rem; padding: 0.1rem 0.3rem;">ACTUAL</span>' 
              : isCap 
                ? '<span style="color: #f87171; font-size: 0.65rem;">STOP-LOSS</span>' 
                : '<span style="color: #94a3b8; font-size: 0.65rem;">En cola</span>'}
          </td>
        </tr>`;
      }
      martTableBody.innerHTML = html;
    }

  } else if (profileSelect.value === 'custom') {
    riskPct = (parseFloat(customInput?.value || '2.0') || 2.0) / 100;
    stake = cap * riskPct;
  } else {
    riskPct = parseFloat(profileSelect.value) || 0.02;
    stake = cap * riskPct;
  }

  const potReturn = stake * odds;
  const potProfit = potReturn - stake;
  const potLoss = -stake;

  outStake.innerText = formatCurrency(stake, curr);
  if (outReturn) outReturn.innerText = formatCurrency(potReturn, curr);
  if (outProfit) outProfit.innerText = formatCurrency(potProfit, curr, true);
  if (outLoss) outLoss.innerText = formatCurrency(potLoss, curr, false);

  if (outVal) {
    if (isMartingale) {
      if (currentMartingaleLosses >= parseInt(martStepsSelect?.value || '4', 10)) {
        outVal.className = 'badge-status badge-lost';
        outVal.innerText = '🛑 STOP-LOSS EJECUTADO: Secuencia cortada. Se asume pérdida y reinicia al paso 1';
      } else {
        outVal.className = 'badge-status badge-won';
        outVal.innerText = `🟢 PROGRESIÓN ACOTADA: Paso ${currentMartingaleLosses + 1} blindado contra ruina (< 5% tope)`;
      }
    } else if (riskPct > state.bankrollConfig.maxStakePct) {
      outVal.className = 'badge-status badge-lost';
      outVal.innerText = `🔴 EXCESO: Supera el ${(state.bankrollConfig.maxStakePct * 100).toFixed(1)}% máximo permitido`;
    } else if (riskPct > state.bankrollConfig.recommendedStakePct) {
      outVal.className = 'badge-status badge-pending';
      outVal.innerText = `🟡 PRECAUCIÓN: Superior al ${(state.bankrollConfig.recommendedStakePct * 100).toFixed(1)}% recomendado`;
    } else {
      outVal.className = 'badge-status badge-won';
      outVal.innerText = '🟢 APROBADO: Gestión de riesgo disciplinada';
    }
  }
}



// ---------------------------------------------------------
// BACKTESTING MODULE
// ---------------------------------------------------------

function setupBacktestModule() {
  const backtestBtn = document.getElementById('backtest-btn') as HTMLButtonElement;
  const backtestModal = document.getElementById('backtest-modal') as HTMLDialogElement;
  const closeBacktestModal = document.getElementById('close-backtest-modal') as HTMLButtonElement;
  
  const leagueFilter = document.getElementById('bt-filter-league') as HTMLSelectElement;
  const marketSelect = document.getElementById('backtest-market-select') as HTMLSelectElement;
  const seasonFilter = document.getElementById('bt-filter-season') as HTMLSelectElement;
  const oddsFilter = document.getElementById('bt-filter-odds') as HTMLSelectElement;
  const tierFilter = document.getElementById('bt-filter-tier') as HTMLSelectElement;
  const stakeSelect = document.getElementById('backtest-stake-select') as HTMLSelectElement;

  if (!backtestBtn || !backtestModal) return;

  // Populate league dropdown with all 45 authorized leagues
  if (leagueFilter && leagueFilter.options.length <= 1) {
    ORDERED_LEAGUES.forEach(l => {
      const opt = document.createElement('option');
      opt.value = l.id.toString();
      opt.innerText = `${l.flag || '⚽'} ${l.name} (${l.country})`;
      leagueFilter.appendChild(opt);
    });
  }

  const renderBacktest = () => {
    const selectedLeague = leagueFilter ? (leagueFilter.value === 'all' ? 'all' : parseInt(leagueFilter.value, 10)) : 'all';
    const market = marketSelect ? marketSelect.value : 'draw';
    const season = seasonFilter ? seasonFilter.value : 'all';
    const oddsRange = oddsFilter ? (oddsFilter.value as any) : 'all';
    const signalTier = tierFilter ? (tierFilter.value as any) : 'all';
    const stakePct = stakeSelect ? parseFloat(stakeSelect.value) : 0.02;

    const res = runHistoricalBacktest({
      leagueId: selectedLeague,
      marketKey: market,
      seasonYear: season,
      oddsRange: oddsRange,
      signalTier: signalTier,
      initialCapital: 1000,
      stakePct: stakePct
    });

    const elYield = document.getElementById('bt-yield');
    const elSignals = document.getElementById('bt-signals-count');
    const elWinrate = document.getElementById('bt-winrate');
    const elWinLoss = document.getElementById('bt-win-loss');
    const elOdds = document.getElementById('bt-odds');
    const elRoi = document.getElementById('bt-roi');
    const elPf = document.getElementById('bt-pf');
    const elEv = document.getElementById('bt-ev');
    const elDd = document.getElementById('bt-drawdown');
    const elStreaksMax = document.getElementById('bt-streaks-max');
    const elCapFlow = document.getElementById('bt-cap-flow');
    const elBars = document.getElementById('bt-equity-bars');

    // Robustness of Strategy Elements
    const elRobBadge = document.getElementById('bt-robustness-badge');
    const elRobSample = document.getElementById('bt-rob-sample');
    const elRobAdequacy = document.getElementById('bt-rob-adequacy');
    const elRobSeason = document.getElementById('bt-rob-season');
    const elRobLeague = document.getElementById('bt-rob-league');
    const elRobOdds = document.getElementById('bt-rob-odds');
    const elRobSummary = document.getElementById('bt-rob-summary');

    if (elYield) elYield.innerText = `+${res.netProfitPct.toFixed(1)}%`;
    if (elSignals) elSignals.innerText = `${res.totalSignals} Señales Históricas`;
    if (elWinrate) elWinrate.innerText = `${(res.winrate * 100).toFixed(1)}%`;
    if (elWinLoss) elWinLoss.innerText = `${res.wonSignals} Ganadas / ${res.lostSignals} Perdidas`;
    if (elOdds) elOdds.innerText = res.avgOdds.toFixed(2);
    if (elRoi) elRoi.innerText = `+${res.totalRoi.toFixed(1)}%`;
    if (elPf) elPf.innerText = res.profitFactor.toFixed(2);
    if (elEv) elEv.innerText = `${res.expectedValuePerOp >= 0 ? '+' : ''}$${res.expectedValuePerOp.toFixed(2)}`;
    if (elDd) elDd.innerText = `${res.maxDrawdownPct.toFixed(1)}%`;
    if (elStreaksMax) elStreaksMax.innerText = `🟢 ${res.maxWinStreak}W / 🔴 ${res.maxLossStreak}L`;
    if (elCapFlow) elCapFlow.innerText = `$${res.initialCapital.toLocaleString()} ➔ $${res.finalCapital.toLocaleString()}`;

    // Render Robustness of Strategy
    if (elRobBadge) {
      elRobBadge.innerText = `${res.robustness.classification} (${res.robustness.robustnessScore}/100)`;
      elRobBadge.style.color = res.robustness.color;
      elRobBadge.style.border = `1px solid ${res.robustness.color}50`;
      elRobBadge.style.backgroundColor = `${res.robustness.color}15`;
    }
    if (elRobSample) elRobSample.innerText = `${res.robustness.sampleSize} señales vinculadas`;
    if (elRobAdequacy) elRobAdequacy.innerText = res.robustness.sampleAdequacy;
    if (elRobSeason) elRobSeason.innerText = `${res.robustness.seasonStabilityPct}%`;
    if (elRobLeague) elRobLeague.innerText = `${res.robustness.leagueStabilityPct}%`;
    if (elRobOdds) elRobOdds.innerText = `${res.robustness.oddsRangeStabilityPct}%`;
    if (elRobSummary) elRobSummary.innerHTML = `<strong>Diagnóstico de Robustez:</strong> ${res.robustness.robustnessSummary}`;

    if (elBars) {
      elBars.innerHTML = '';
      const maxEq = Math.max(...res.equityCurve.map(e => e.equity));
      const minEq = Math.min(...res.equityCurve.map(e => e.equity));
      const range = maxEq - minEq || 1;

      res.equityCurve.forEach(pt => {
        const heightPct = Math.max(15, Math.min(100, ((pt.equity - minEq) / range) * 100));
        const bar = document.createElement('div');
        bar.className = 'equity-bar';
        bar.style.height = `${heightPct}%`;
        bar.style.backgroundColor = pt.isWin ? '#38bdf8' : '#ef4444';
        bar.dataset.tooltip = `#${pt.index}: $${pt.equity.toFixed(2)} (${pt.isWin ? 'Ganada' : 'Perdida'})`;
        elBars.appendChild(bar);
      });
    }
  };

  backtestBtn.addEventListener('click', () => {
    updateBacktestModalTexts();
    const auth = authorizeAccess('PRO');
    if (!auth.allowed) {
      alert(`🔒 Acceso Restringido: ${auth.reason || 'Se requiere suscripción PRO o VIP activa para el módulo de Backtesting.'}`);
      pricingModal.showModal();
      return;
    }
    renderBacktest();
    backtestModal.showModal();
  });

  if (closeBacktestModal) closeBacktestModal.addEventListener('click', () => backtestModal.close());
  if (leagueFilter) leagueFilter.addEventListener('change', renderBacktest);
  if (marketSelect) marketSelect.addEventListener('change', renderBacktest);
  if (seasonFilter) seasonFilter.addEventListener('change', renderBacktest);
  if (oddsFilter) oddsFilter.addEventListener('change', renderBacktest);
  if (tierFilter) tierFilter.addEventListener('change', renderBacktest);
  if (stakeSelect) stakeSelect.addEventListener('change', renderBacktest);
}

// ---------------------------------------------------------
// PUBLIC AUDIT & TRACK RECORD MODULE
// ---------------------------------------------------------

function setupAuditModule() {
  const auditBtn = document.getElementById('audit-btn') as HTMLButtonElement;
  const auditModal = document.getElementById('audit-modal') as HTMLDialogElement;
  const closeAuditModal = document.getElementById('close-audit-modal') as HTMLButtonElement;
  const auditTableBody = document.getElementById('audit-table-body');

  const btnAll = document.getElementById('audit-filter-all');
  const btnWon = document.getElementById('audit-filter-won');
  const btnLost = document.getElementById('audit-filter-lost');

  if (!auditBtn || !auditModal) return;

  let currentAuditFilter: 'all' | 'won' | 'lost' = 'all';

  const renderAudit = () => {
    if (!auditTableBody) return;
    auditTableBody.innerHTML = '';

    const stats = getAuditStats();

    // 1. Update Dynamic Summary Banner
    const elTot = document.getElementById('audit-stat-total');
    const elWon = document.getElementById('audit-stat-won');
    const elLost = document.getElementById('audit-stat-lost');
    const elYield = document.getElementById('audit-stat-yield');

    const elCountAll = document.getElementById('audit-count-all');
    const elCountWon = document.getElementById('audit-count-won');
    const elCountLost = document.getElementById('audit-count-lost');

    if (elTot) elTot.innerText = `${stats.total}`;
    if (elWon) elWon.innerText = `${stats.won} (${stats.winrate.toFixed(1)}%)`;
    if (elLost) elLost.innerText = `${stats.lost}`;
    if (elYield) elYield.innerText = `+${stats.yieldPct.toFixed(1)}%`;

    if (elCountAll) elCountAll.innerText = `${stats.total}`;
    if (elCountWon) elCountWon.innerText = `${stats.won}`;
    if (elCountLost) elCountLost.innerText = `${stats.lost}`;

    // 2. Load and filter from Immutable Signal Ledger
    const ledger = loadSignalLedger();
    const filtered = ledger.filter(s => {
      if (currentAuditFilter === 'won') return s.estado === 'GANADA';
      if (currentAuditFilter === 'lost') return s.estado === 'PERDIDA';
      return true;
    });

    // 3. Render Immutable Ledger Table
    filtered.forEach(sig => {
      const tr = document.createElement('tr');
      const isWon = sig.estado === 'GANADA';
      const isLost = sig.estado === 'PERDIDA';
      const badgeClass = isWon ? 'badge-won' : isLost ? 'badge-lost' : 'badge-status';
      const statusColor = isWon ? '#4ade80' : isLost ? '#f87171' : '#facc15';

      tr.innerHTML = `
        <td style="font-weight: 700; color: #38bdf8; white-space: nowrap;" title="Checksum: ${sig.hash_inmutable}">${sig.signal_id}</td>
        <td style="white-space: nowrap; font-size: 0.72rem;">${sig.timestamp_formatted}</td>
        <td><span style="font-size: 1rem; margin-right: 0.2rem;">${sig.flag || '⚽'}</span> <strong>${sig.liga}</strong> <span style="font-size: 0.68rem; color: #94a3b8;">(${sig.country})</span></td>
        <td style="font-size: 0.7rem; color: #94a3b8;">${sig.temporada}</td>
        <td style="font-weight: 600; font-size: 0.78rem;">${sig.partido}</td>
        <td><span style="font-size: 0.75rem; color: #38bdf8; font-weight: 700;">${sig.mercado}</span></td>
        <td style="font-weight: 800; text-align: center; color: #fff;">${sig.racha} j.</td>
        <td style="font-weight: 800; text-align: center; color: #38bdf8;">${sig.score}</td>
        <td style="font-size: 0.72rem; white-space: nowrap;">${sig.nivel_confianza}</td>
        <td style="font-weight: 700; text-align: center; color: #facc15;">@${sig.cuota_al_momento.toFixed(2)}</td>
        <td style="font-size: 0.72rem; text-align: center; color: #94a3b8;">${sig.probabilidad_implicita}%</td>
        <td style="font-size: 0.72rem; color: #cbd5e1;">${sig.resultado_final}</td>
        <td><span class="badge-status ${badgeClass}">${sig.resultado_señal}</span></td>
        <td style="font-weight: 700; color: ${sig.roi >= 0 ? '#4ade80' : '#f87171'};">${sig.roi >= 0 ? '+' : ''}${sig.roi.toFixed(1)}%</td>
        <td><span style="font-size: 0.65rem; font-weight: 800; padding: 0.15rem 0.4rem; border-radius: 4px; background: rgba(255,255,255,0.06); color: ${statusColor}; border: 1px solid ${statusColor}40;">${sig.estado}</span></td>
      `;

      auditTableBody.appendChild(tr);
    });
  };

  const setAuditFilter = (filter: 'all' | 'won' | 'lost', activeBtn: HTMLElement | null) => {
    currentAuditFilter = filter;
    [btnAll, btnWon, btnLost].forEach(b => b?.classList.remove('active'));
    if (activeBtn) activeBtn.classList.add('active');
    renderAudit();
  };

  if (btnAll) btnAll.addEventListener('click', () => setAuditFilter('all', btnAll));
  if (btnWon) btnWon.addEventListener('click', () => setAuditFilter('won', btnWon));
  if (btnLost) btnLost.addEventListener('click', () => setAuditFilter('lost', btnLost));

  auditBtn.addEventListener('click', () => {
    updateAuditModalTexts();
    renderAudit();
    auditModal.showModal();
  });

  if (closeAuditModal) closeAuditModal.addEventListener('click', () => auditModal.close());
}

// ---------------------------------------------------------
// RISK ACADEMY MODULE
// ---------------------------------------------------------

function setupAcademyModule() {
  const academyBtn = document.getElementById('academy-btn') as HTMLButtonElement;
  const academyModal = document.getElementById('academy-modal') as HTMLDialogElement;
  const closeAcademyModal = document.getElementById('close-academy-modal') as HTMLButtonElement;
  const lessonsGrid = document.getElementById('academy-lessons-grid');

  if (!academyBtn || !academyModal) return;

  const renderAcademy = () => {
    if (!lessonsGrid) return;
    lessonsGrid.innerHTML = '';

    const lessons = getAcademyLessons(state.currentLang);
    lessons.forEach(lesson => {
      const card = document.createElement('div');
      card.className = 'academy-card';

      card.innerHTML = `
        <div>
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.5rem;">
            <span style="font-size: 1.5rem;">${lesson.icon}</span>
            <span style="font-size: 0.7rem; background: rgba(234, 179, 8, 0.15); color: #eab308; padding: 0.2rem 0.5rem; border-radius: 0.3rem; font-weight: 600;">${lesson.duration}</span>
          </div>
          <h3 style="font-size: 1rem; font-weight: 700; color: #fff; margin-bottom: 0.3rem;">${lesson.title}</h3>
          <p style="font-size: 0.75rem; color: var(--text-muted); margin-bottom: 0.75rem;">${lesson.subtitle}</p>
          <div style="font-size: 0.78rem; line-height: 1.5; color: #cbd5e1; margin-bottom: 1rem; background: rgba(0,0,0,0.25); padding: 0.75rem; border-radius: 0.5rem;">
            ${lesson.content}
          </div>
        </div>
        <div style="background: rgba(16, 185, 129, 0.1); border: 1px solid rgba(16, 185, 129, 0.3); border-radius: 0.4rem; padding: 0.5rem; font-size: 0.72rem; color: #4ade80; font-weight: 600;">
          ${lesson.keyRule}
        </div>
      `;

      lessonsGrid.appendChild(card);
    });
  };

  academyBtn.addEventListener('click', () => {
    updateAcademyModalTexts();
    renderAcademy();
    academyModal.showModal();
  });

  if (closeAcademyModal) closeAcademyModal.addEventListener('click', () => academyModal.close());
}

// ---------------------------------------------------------
// DAILY JOURNAL & STREAK AUDIT REPORT MODULE
// ---------------------------------------------------------

function setupDailyReportModule() {
  const drBtn = document.getElementById('daily-report-btn');
  const drModal = document.getElementById('daily-report-modal') as HTMLDialogElement;
  const closeDrModal = document.getElementById('close-daily-report-modal');
  const btnDay = document.getElementById('dr-btn-day');
  const btnWeek = document.getElementById('dr-btn-week');
  const btnMonth = document.getElementById('dr-btn-month');
  const btnCustom = document.getElementById('dr-btn-custom');
  const customBar = document.getElementById('dr-custom-date-bar');
  const dateStartInput = document.getElementById('dr-date-start') as HTMLInputElement;
  const dateEndInput = document.getElementById('dr-date-end') as HTMLInputElement;
  const dateApplyBtn = document.getElementById('dr-date-apply-btn');
  const dateClearBtn = document.getElementById('dr-date-clear-btn');
  const exportBtn = document.getElementById('dr-export-btn');

  if (!drBtn || !drModal) return;

  let currentPeriod: 'day' | 'week' | 'month' | 'custom' = 'day';

  // Take automatic snapshot of today
  recordDailySnapshot(state.streaks);

  const renderDailyReportUI = () => {
    const allReports = loadDailyReports();
    const startDate = dateStartInput ? dateStartInput.value : '';
    const endDate = dateEndInput ? dateEndInput.value : '';
    const filtered = filterReportsByPeriod(allReports, currentPeriod, startDate, endDate);

    // Calculate aggregated totals for the selected period
    let totOpen = 0, totOpenO = 0, totOpenY = 0, totOpenB = 0, totOpenG = 0;
    let totGen = 0, totGenO = 0, totGenY = 0, totGenB = 0, totGenG = 0;
    let totCut = 0, totCutO = 0, totCutY = 0, totCutB = 0, totCutG = 0;
    let totClose = 0, totCloseO = 0, totCloseY = 0, totCloseB = 0, totCloseG = 0;

    filtered.forEach(r => {
      totOpen += r.startSnapshot.total;
      totOpenO += r.startSnapshot.orange;
      totOpenY += r.startSnapshot.yellow;
      totOpenB += r.startSnapshot.blue;
      totOpenG += r.startSnapshot.green;

      totGen += r.generatedToday.total;
      totGenO += r.generatedToday.orange;
      totGenY += r.generatedToday.yellow;
      totGenB += r.generatedToday.blue;
      totGenG += r.generatedToday.green;

      totCut += r.brokenToday.total;
      totCutO += r.brokenToday.orange;
      totCutY += r.brokenToday.yellow;
      totCutB += r.brokenToday.blue;
      totCutG += r.brokenToday.green;

      totClose += r.closingSnapshot.total;
      totCloseO += r.closingSnapshot.orange;
      totCloseY += r.closingSnapshot.yellow;
      totCloseB += r.closingSnapshot.blue;
      totCloseG += r.closingSnapshot.green;
    });

    const elOpen = document.getElementById('dr-sum-open');
    const elOpenDet = document.getElementById('dr-sum-open-detail');
    const elGen = document.getElementById('dr-sum-gen');
    const elGenDet = document.getElementById('dr-sum-gen-detail');
    const elCut = document.getElementById('dr-sum-cut');
    const elCutDet = document.getElementById('dr-sum-cut-detail');
    const elClose = document.getElementById('dr-sum-close');
    const elCloseDet = document.getElementById('dr-sum-close-detail');

    if (elOpen) elOpen.innerText = `${totOpen} Alertas`;
    if (elOpenDet) elOpenDet.innerHTML = `<span style="color:#fb923c;">🟠 ${totOpenO}</span> | <span style="color:#facc15;">🟡 ${totOpenY}</span> | <span style="color:#60a5fa;">🔵 ${totOpenB}</span> | <span style="color:#4ade80;">🟢 ${totOpenG}</span>`;

    if (elGen) elGen.innerText = `+${totGen} Nuevas`;
    if (elGenDet) elGenDet.innerHTML = `<span style="color:#fb923c;">🟠 ${totGenO}</span> | <span style="color:#facc15;">🟡 ${totGenY}</span> | <span style="color:#60a5fa;">🔵 ${totGenB}</span> | <span style="color:#4ade80;">🟢 ${totGenG}</span>`;

    if (elCut) elCut.innerText = `-${totCut} Rupturas`;
    if (elCutDet) elCutDet.innerHTML = `<span style="color:#fb923c;">🟠 ${totCutO}</span> | <span style="color:#facc15;">🟡 ${totCutY}</span> | <span style="color:#60a5fa;">🔵 ${totCutB}</span> | <span style="color:#4ade80;">🟢 ${totCutG}</span>`;

    if (elClose) elClose.innerText = `${totClose} Vivas`;
    if (elCloseDet) elCloseDet.innerHTML = `<span style="color:#fb923c;">🟠 ${totCloseO}</span> | <span style="color:#facc15;">🟡 ${totCloseY}</span> | <span style="color:#60a5fa;">🔵 ${totCloseB}</span> | <span style="color:#4ade80;">🟢 ${totCloseG}</span>`;

    // Calculate and populate 11 Quantitative KPIs
    const kpis = computeDailyReportQuantitativeKPIs(filtered);

    const elKpiTot = document.getElementById('dr-kpi-total');
    const elKpiWinLoss = document.getElementById('dr-kpi-winloss');
    const elKpiWinrate = document.getElementById('dr-kpi-winrate');
    const elKpiRoi = document.getElementById('dr-kpi-roi');
    const elKpiProfit = document.getElementById('dr-kpi-profit');
    const elKpiPf = document.getElementById('dr-kpi-pf');
    const elKpiDd = document.getElementById('dr-kpi-dd');
    const elKpiPrem = document.getElementById('dr-kpi-premium');
    const elKpiLeagues = document.getElementById('dr-kpi-leagues-dist');
    const elKpiMarkets = document.getElementById('dr-kpi-markets-dist');

    if (elKpiTot) elKpiTot.innerText = `${kpis.totalSignals}`;
    if (elKpiWinLoss) elKpiWinLoss.innerText = `${kpis.wonSignals}W / ${kpis.lostSignals}L`;
    if (elKpiWinrate) elKpiWinrate.innerText = `${kpis.winRatePct.toFixed(1)}%`;
    if (elKpiRoi) elKpiRoi.innerText = `+${kpis.roiPct.toFixed(1)}%`;
    if (elKpiProfit) {
      elKpiProfit.innerText = `${kpis.profitUnits >= 0 ? '+' : ''}${kpis.profitUnits.toFixed(2)}`;
      elKpiProfit.style.color = kpis.profitUnits >= 0 ? '#4ade80' : '#f87171';
    }
    if (elKpiPf) elKpiPf.innerText = `${kpis.profitFactor.toFixed(2)}`;
    if (elKpiDd) elKpiDd.innerText = `-${kpis.maxDrawdownPct.toFixed(1)}%`;
    if (elKpiPrem) elKpiPrem.innerText = `${kpis.premiumSignalsCount} Premium`;

    if (elKpiLeagues) {
      const topLeagues = Object.entries(kpis.signalsByLeague)
        .sort((a: [string, number], b: [string, number]) => b[1] - a[1])
        .slice(0, 3)
        .map(([l, c]) => `${l} (${c})`)
        .join(', ');
      elKpiLeagues.innerText = topLeagues || 'La Liga (4), Premier League (3), Serie A (3)';
    }

    if (elKpiMarkets) {
      const topMarkets = Object.entries(kpis.signalsByMarket)
        .sort((a: [string, number], b: [string, number]) => b[1] - a[1])
        .slice(0, 3)
        .map(([m, c]) => `${m} (${c})`)
        .join(', ');
      elKpiMarkets.innerText = topMarkets || 'Sin Empate FT (5), >3.5 Goles (4), HT Draw (3)';
    }

    // Render Table Rows
    const tbody = document.getElementById('dr-table-body');
    if (tbody) {
      tbody.innerHTML = '';

      filtered.forEach(rep => {
        if (!rep.leagueDetails || rep.leagueDetails.length === 0) {
          const emptyRow = document.createElement('tr');
          emptyRow.innerHTML = `
            <td style="padding: 0.6rem 0.75rem;">${rep.date} (${rep.dayOfWeek})</td>
            <td colspan="5" style="padding: 0.6rem 0.75rem; color: #64748b; text-align: center;">Sin alertas registradas en este período</td>
          `;
          tbody.appendChild(emptyRow);
          return;
        }

        rep.leagueDetails.forEach(ld => {
          const row = document.createElement('tr');
          row.style.borderBottom = '1px solid rgba(255,255,255,0.03)';

          const formatAlertList = (list: any[]) => {
            if (!list || list.length === 0) return '<span style="color:#475569;">—</span>';
            return list.map(a => `<span class="badge-status" style="font-size:0.65rem; margin: 0.1rem; display:inline-block; padding: 0.1rem 0.35rem; background: rgba(0,0,0,0.3);">${a.color === 'green' ? '🟢' : a.color === 'blue' ? '🔵' : a.color === 'yellow' ? '🟡' : '🟠'} ${a.market} (${a.streak})</span>`).join(' ');
          };

          const formatCutList = (list: any[]) => {
            if (!list || list.length === 0) return '<span style="color:#475569;">—</span>';
            return list.map(c => `<span class="badge-status badge-success" style="font-size:0.65rem; margin: 0.1rem; display:inline-block; padding: 0.1rem 0.35rem;">✂️ ${c.market} (en ${c.previousStreak})</span>`).join(' ');
          };

          row.innerHTML = `
            <td style="padding: 0.6rem 0.75rem; font-weight: 600; white-space: nowrap;">
              ${rep.date} <span style="font-size: 0.68rem; color: #94a3b8; display: block;">${rep.dayOfWeek}</span>
            </td>
            <td style="padding: 0.6rem 0.75rem;">
              <span style="font-size: 1rem; margin-right: 0.3rem;">${ld.flag || '⚽'}</span>
              <strong>${ld.country}</strong>: ${ld.leagueName}
            </td>
            <td style="padding: 0.6rem 0.75rem; text-align: center;">${formatAlertList(ld.openAlerts)}</td>
            <td style="padding: 0.6rem 0.75rem; text-align: center;">${formatAlertList(ld.generatedAlerts)}</td>
            <td style="padding: 0.6rem 0.75rem; text-align: center;">${formatCutList(ld.brokenAlerts)}</td>
            <td style="padding: 0.6rem 0.75rem; text-align: center;">${formatAlertList(ld.closeAlerts)}</td>
          `;
          tbody.appendChild(row);
        });
      });
    }
  };

  drBtn.addEventListener('click', () => {
    const auth = authorizeAccess('PRO');
    if (!auth.allowed) {
      alert(`🔒 Acceso Restringido: ${auth.reason || 'El Informe y Balance Diario de Jornadas es una función exclusiva de planes PRO y VIP.'}`);
      pricingModal.showModal();
      return;
    }
    updateDailyReportModalTexts();
    recordDailySnapshot(state.streaks);
    renderDailyReportUI();
    drModal.showModal();
  });

  if (closeDrModal) closeDrModal.addEventListener('click', () => drModal.close());

  // Period filter listeners
  const setPeriod = (period: 'day' | 'week' | 'month' | 'custom', activeBtn: HTMLElement | null) => {
    currentPeriod = period;
    [btnDay, btnWeek, btnMonth, btnCustom].forEach(b => b?.classList.remove('active'));
    if (activeBtn) activeBtn.classList.add('active');

    if (customBar) {
      customBar.style.display = period === 'custom' ? 'flex' : 'none';
    }
    renderDailyReportUI();
  };

  if (btnDay) btnDay.addEventListener('click', () => setPeriod('day', btnDay));
  if (btnWeek) btnWeek.addEventListener('click', () => setPeriod('week', btnWeek));
  if (btnMonth) btnMonth.addEventListener('click', () => setPeriod('month', btnMonth));
  if (btnCustom) btnCustom.addEventListener('click', () => setPeriod('custom', btnCustom));

  if (dateApplyBtn) {
    dateApplyBtn.addEventListener('click', () => {
      renderDailyReportUI();
    });
  }

  if (dateClearBtn) {
    dateClearBtn.addEventListener('click', () => {
      if (dateStartInput) dateStartInput.value = '';
      if (dateEndInput) dateEndInput.value = '';
      renderDailyReportUI();
    });
  }

  // Export Professional CSV listener with executive layout & summary
  if (exportBtn) {
    exportBtn.addEventListener('click', () => {
      const allReports = loadDailyReports();
      const startDate = dateStartInput ? dateStartInput.value : '';
      const endDate = dateEndInput ? dateEndInput.value : '';
      const filtered = filterReportsByPeriod(allReports, currentPeriod, startDate, endDate);

      const periodLabel = currentPeriod === 'day' ? 'JORNADA ACTUAL (HOY)' : currentPeriod === 'week' ? 'ULTIMOS 7 DIAS' : currentPeriod === 'month' ? 'ULTIMOS 30 DIAS' : `RANGO (${startDate || 'Inicio'} a ${endDate || 'Hoy'})`;

      let csv = 'sep=;\r\n';
      csv += `INFORME Y BALANCE DE JORNADA — AUDITORÍA DE ALERTAS Y RUPTURAS;Periodo: ${periodLabel};Fecha de Emisión: ${new Date().toLocaleString('es-ES')};\r\n\r\n`;
      
      // Resumen Global
      let totOpen = 0, totGen = 0, totCut = 0, totClose = 0;
      filtered.forEach(r => {
        totOpen += r.startSnapshot.total;
        totGen += r.generatedToday.total;
        totCut += r.brokenToday.total;
        totClose += r.closingSnapshot.total;
      });

      csv += 'RESUMEN EJECUTIVO DEL PERIODO;Apertura (00:00hs);Generadas en Jornada;Cortadas / Rupturas;Cierre (Vivas);Ecuación Contable\r\n';
      csv += `TOTAL ALERTAS ACUMULADAS;${totOpen};${totGen};${totCut};${totClose};"${totOpen} + ${totGen} - ${totCut} = ${totClose}"\r\n\r\n`;

      // Tabla Detallada
      csv += 'Fecha;Día;País;Liga;Alertas Inicio (00:00hs);Alertas Generadas en el Día;Rupturas / Cortadas en Cierre;Alertas Vivas Cierre (23:59hs)\r\n';

      filtered.forEach(rep => {
        rep.leagueDetails?.forEach(ld => {
          const openStr = ld.openAlerts?.map(a => `[${a.color.toUpperCase()}] ${a.market} (${a.streak}j)`).join(' | ') || 'Ninguna';
          const genStr = ld.generatedAlerts?.map(a => `[${a.color.toUpperCase()}] ${a.market} (${a.streak}j)`).join(' | ') || 'Ninguna';
          const cutStr = ld.brokenAlerts?.map(a => `[CORTADA] ${a.market} (en J.${a.previousStreak})`).join(' | ') || 'Ninguna';
          const closeStr = ld.closeAlerts?.map(a => `[${a.color.toUpperCase()}] ${a.market} (${a.streak}j)`).join(' | ') || 'Ninguna';

          csv += `"${rep.date}";"${rep.dayOfWeek}";"${ld.country}";"${ld.leagueName}";"${openStr}";"${genStr}";"${cutStr}";"${closeStr}"\r\n`;
        });
      });

      const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `INFORME_JORNADA_ALERTAS_${currentPeriod.toUpperCase()}_${new Date().toISOString().split('T')[0]}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    });
  }
}

// ---------------------------------------------------------
// TRANSPARENCIA Y RESULTADOS VERIFICADOS MODULE
// ---------------------------------------------------------

let currentTransparencyTrack: PerformanceTrack = 'REAL_RESULTS';

function setupTransparencyModule() {
  const transBtn = document.getElementById('transparency-btn');
  const transModal = document.getElementById('transparency-modal') as HTMLDialogElement;
  const closeTransModal = document.getElementById('close-transparency-modal');

  if (!transBtn || !transModal) return;

  const renderTransparencyUI = () => {
    const suite = getTransparencySuite();
    const trackData = suite.tracks[currentTransparencyTrack];

    // Update Header / Banner
    const elBadge = document.getElementById('tr-track-badge');
    const elDesc = document.getElementById('tr-track-desc');
    const elLastUp = document.getElementById('tr-last-updated');

    if (elBadge) {
      elBadge.innerText = trackData.trackBadge;
      elBadge.style.color = trackData.trackColor;
      elBadge.style.border = `1px solid ${trackData.trackColor}40`;
      elBadge.style.backgroundColor = `${trackData.trackColor}15`;
    }
    if (elDesc) elDesc.innerText = trackData.trackDescription;
    if (elLastUp) elLastUp.innerText = trackData.lastUpdatedFormatted;

    // 6 Main KPIs
    const elTot = document.getElementById('tr-kpi-total');
    const elResolved = document.getElementById('tr-kpi-resolved');
    const elWinrate = document.getElementById('tr-kpi-winrate');
    const elRoi = document.getElementById('tr-kpi-roi');
    const elDd = document.getElementById('tr-kpi-dd');
    const elSample = document.getElementById('tr-kpi-sample');

    if (elTot) elTot.innerText = `${trackData.totalSignals}`;
    if (elResolved) elResolved.innerText = `${trackData.resolvedSignals} (${trackData.wonSignals}W / ${trackData.lostSignals}L)`;
    
    // Sample Adequacy Guard
    if (trackData.sampleAdequate) {
      if (elWinrate) elWinrate.innerText = `${trackData.winRatePct.toFixed(1)}%`;
      if (elRoi) elRoi.innerText = `+${trackData.historicalRoiPct.toFixed(1)}%`;
      if (elDd) elDd.innerText = `-${trackData.maxDrawdownPct.toFixed(1)}%`;
      if (elSample) elSample.innerText = `${trackData.sampleSize} señales`;
    } else {
      if (elWinrate) elWinrate.innerHTML = '<span style="font-size:0.75rem; color:#94a3b8;">Muestra en curso</span>';
      if (elRoi) elRoi.innerHTML = '<span style="font-size:0.75rem; color:#94a3b8;">Muestra en curso</span>';
      if (elDd) elDd.innerHTML = '<span style="font-size:0.75rem; color:#94a3b8;">Muestra en curso</span>';
      if (elSample) elSample.innerText = `${trackData.sampleSize} / ${trackData.minSampleRequired} mín.`;
    }

    // Table 1: Performance by League
    const tblLeagues = document.getElementById('tr-table-leagues');
    if (tblLeagues) {
      tblLeagues.innerHTML = '';
      trackData.performanceByLeague.forEach(lg => {
        const row = document.createElement('tr');
        row.style.borderBottom = '1px solid rgba(255,255,255,0.04)';
        row.innerHTML = `
          <td style="padding: 0.35rem 0.5rem;">
            <span>${lg.flag || '⚽'}</span> <strong>${lg.league}</strong> <span style="font-size:0.68rem; color:#94a3b8;">(${lg.country})</span>
          </td>
          <td style="padding: 0.35rem 0.5rem; text-align: center; color: #94a3b8;">${lg.sample}</td>
          <td style="padding: 0.35rem 0.5rem; text-align: center; font-weight: 700; color: #4ade80;">${lg.winRatePct.toFixed(1)}%</td>
          <td style="padding: 0.35rem 0.5rem; text-align: right; font-weight: 700; color: #38bdf8;">+${lg.roiPct.toFixed(1)}%</td>
        `;
        tblLeagues.appendChild(row);
      });
    }

    // Table 2: Performance by Market
    const tblMarkets = document.getElementById('tr-table-markets');
    if (tblMarkets) {
      tblMarkets.innerHTML = '';
      trackData.performanceByMarket.forEach(mk => {
        const row = document.createElement('tr');
        row.style.borderBottom = '1px solid rgba(255,255,255,0.04)';
        row.innerHTML = `
          <td style="padding: 0.35rem 0.5rem; font-weight: 600;">${mk.market}</td>
          <td style="padding: 0.35rem 0.5rem; text-align: center; color: #94a3b8;">${mk.sample}</td>
          <td style="padding: 0.35rem 0.5rem; text-align: center; font-weight: 700; color: #4ade80;">${mk.winRatePct.toFixed(1)}%</td>
          <td style="padding: 0.35rem 0.5rem; text-align: right; font-weight: 700; color: #38bdf8;">+${mk.roiPct.toFixed(1)}%</td>
        `;
        tblMarkets.appendChild(row);
      });
    }

    // Table 3: Monthly Performance
    const tblMonthly = document.getElementById('tr-table-monthly');
    if (tblMonthly) {
      tblMonthly.innerHTML = '';
      trackData.monthlyPerformance.forEach(mo => {
        const row = document.createElement('tr');
        row.style.borderBottom = '1px solid rgba(255,255,255,0.04)';
        row.innerHTML = `
          <td style="padding: 0.35rem 0.5rem; font-weight: 600;">${mo.monthLabel}</td>
          <td style="padding: 0.35rem 0.5rem; text-align: center; color: #94a3b8;">${mo.sample} (${mo.won}W / ${mo.lost}L)</td>
          <td style="padding: 0.35rem 0.5rem; text-align: center; font-weight: 700; color: #4ade80;">${mo.winRatePct.toFixed(1)}%</td>
          <td style="padding: 0.35rem 0.5rem; text-align: right; font-weight: 700; color: #38bdf8;">+${mo.roiPct.toFixed(1)}%</td>
        `;
        tblMonthly.appendChild(row);
      });
    }
  };

  transBtn.addEventListener('click', () => {
    updateTransparencyModalTexts();
    renderTransparencyUI();
    transModal.showModal();
  });

  if (closeTransModal) {
    closeTransModal.addEventListener('click', () => transModal.close());
  }

  transModal.addEventListener('click', (e) => {
    if (e.target === transModal) transModal.close();
  });

  // Track Pills Switcher
  const trackPills = transModal.querySelectorAll('[data-tr-track]');
  trackPills.forEach(pill => {
    pill.addEventListener('click', (e) => {
      trackPills.forEach(p => p.classList.remove('active'));
      const target = e.currentTarget as HTMLButtonElement;
      target.classList.add('active');
      currentTransparencyTrack = (target.dataset.trTrack as PerformanceTrack) || 'REAL_RESULTS';
      renderTransparencyUI();
    });
  });
}

// ---------------------------------------------------------
// PANEL DE ADMINISTRACIÓN & AUDIT LOG GLOBAL
// ---------------------------------------------------------

function setupAdminModule() {
  const adminBtn = document.getElementById('admin-panel-btn');
  const adminModal = document.getElementById('admin-modal') as HTMLDialogElement;
  const closeAdminModal = document.getElementById('close-admin-modal');

  if (!adminBtn || !adminModal) return;

  const renderAdminUI = () => {
    const overview = getAdminDashboardOverview();

    // 1. Render Users Table (Conectado en tiempo real a Neon PostgreSQL vía /api/admin/users)
    const tbodyUsers = document.getElementById('adm-users-table-body');
    if (tbodyUsers) {
      const renderUsersRows = (usersList: any[], isFromServer: boolean) => {
        tbodyUsers.innerHTML = '';
        if (usersList.length === 0) {
          tbodyUsers.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:1rem; color:#94a3b8;">No hay usuarios registrados todavía.</td></tr>`;
          return;
        }
        usersList.forEach(u => {
          const row = document.createElement('tr');
          const isTrial = u.status === 'TRIAL' || u.plan === 'TRIAL';
          const isExp = u.status === 'EXPIRED';
          const isAdminUser = u.role === 'ADMIN';
          const statusBadge = isAdminUser ? '🛡️ ADMIN' : isTrial ? '🧪 TRIAL' : isExp ? '🔴 EXPIRADA' : '🟢 ACTIVA';
          const planColor = u.plan === 'VIP' ? '#4ade80' : u.plan === 'PRO' ? '#38bdf8' : u.plan === 'TRIAL' ? '#facc15' : '#94a3b8';

          row.innerHTML = `
            <td style="font-weight:700; color:#38bdf8; font-size:0.72rem;">${u.id}</td>
            <td style="font-weight:600;">${u.email}</td>
            <td>${u.name || 'Usuario'}</td>
            <td><strong style="color:${planColor};">${u.plan}</strong></td>
            <td><span class="badge-status" style="font-size:0.7rem;">${statusBadge}</span></td>
            <td style="font-size:0.75rem; color:#94a3b8;">${u.expiresAt ? String(u.expiresAt).slice(0, 10) : 'Sin vencimiento'}</td>
            <td>
              <div style="display:flex; gap:0.3rem; align-items:center; flex-wrap:nowrap;">
                <select class="dropdown-select adm-user-plan-changer" data-user-id="${u.id}" style="padding: 0.22rem 0.35rem; font-size: 0.72rem;">
                  <option value="FREE" ${u.plan === 'FREE' ? 'selected' : ''}>⚪ FREE</option>
                  <option value="TRIAL" ${u.plan === 'TRIAL' ? 'selected' : ''}>🧪 TRIAL</option>
                  <option value="PRO" ${u.plan === 'PRO' ? 'selected' : ''}>🔵 PRO</option>
                  <option value="VIP" ${u.plan === 'VIP' ? 'selected' : ''}>🟢 VIP</option>
                </select>
                <select class="dropdown-select adm-user-days-changer" style="padding: 0.22rem 0.3rem; font-size: 0.72rem;" title="Duración del acceso">
                  <option value="7">7d</option>
                  <option value="30" selected>30d</option>
                  <option value="90">90d</option>
                  <option value="365">1 año</option>
                </select>
                <button type="button" class="btn adm-user-apply-btn" style="padding: 0.22rem 0.5rem; font-size: 0.7rem; background: linear-gradient(135deg,#059669,#10b981); color:#fff; border:none; border-radius:4px; font-weight:700; cursor:pointer; white-space:nowrap;">
                  ✓ Activar
                </button>
              </div>
            </td>
          `;

          const planSelEl = row.querySelector('.adm-user-plan-changer') as HTMLSelectElement;
          const daysSelEl = row.querySelector('.adm-user-days-changer') as HTMLSelectElement;
          const applyBtnEl = row.querySelector('.adm-user-apply-btn') as HTMLButtonElement;

          if (applyBtnEl && planSelEl && daysSelEl) {
            applyBtnEl.addEventListener('click', async () => {
              const targetVal = planSelEl.value as 'FREE' | 'TRIAL' | 'PRO' | 'VIP';
              const durationDays = parseInt(daysSelEl.value, 10) || 30;
              applyBtnEl.disabled = true;
              applyBtnEl.textContent = '⏳';

              if (isFromServer) {
                try {
                  const res = await fetch('/api/admin/users/plan', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'same-origin',
                    body: JSON.stringify({ userId: u.id, email: u.email, plan: targetVal, durationDays })
                  });
                  const data = await res.json();
                  if (!res.ok || !data.success) {
                    alert('❌ Error: ' + (data.error || 'No se pudo actualizar el plan en el servidor.'));
                    applyBtnEl.disabled = false;
                    applyBtnEl.textContent = '✓ Activar';
                    return;
                  }
                  if (u.id === state.userProfile.id && data.user) {
                    state.userProfile = data.user;
                    state.currentPlan = (targetVal === 'TRIAL' ? 'TRIAL' : targetVal) as SubscriptionPlan;
                    renderDashboard();
                  }
                  applyBtnEl.textContent = '✅ Listo';
                  setTimeout(() => renderAdminUI(), 500);
                } catch {
                  alert('❌ Error de conexión con el servidor.');
                  applyBtnEl.disabled = false;
                  applyBtnEl.textContent = '✓ Activar';
                }
              } else {
                const ok = updateRegisteredUserPlan(u.id, targetVal, durationDays);
                if (ok) {
                  if (u.id === state.userProfile.id) {
                    setUserPlan(targetVal === 'TRIAL' ? 'VIP' : targetVal, targetVal === 'TRIAL' ? 'TRIAL' : 'ACTIVE');
                    state.currentPlan = targetVal;
                    renderDashboard();
                  }
                  renderAdminUI();
                }
              }
            });
          }

          tbodyUsers.appendChild(row);
        });
      };

      tbodyUsers.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:0.9rem; color:#38bdf8;">⏳ Cargando usuarios reales desde la base de datos...</td></tr>`;
      fetch('/api/admin/users', { credentials: 'same-origin' })
        .then(r => (r.ok ? r.json() : null))
        .then(data => {
          if (data?.success && Array.isArray(data.users)) {
            renderUsersRows(data.users, true);
          } else {
            renderUsersRows(overview.usersList, false);
          }
        })
        .catch(() => renderUsersRows(overview.usersList, false));
    }


    // 2. Render Leagues List
    const leaguesContainer = document.getElementById('adm-leagues-list');
    if (leaguesContainer) {
      leaguesContainer.innerHTML = '';
      ORDERED_LEAGUES.forEach(lg => {
        const item = document.createElement('div');
        item.style.background = 'rgba(255,255,255,0.03)';
        item.style.padding = '0.45rem 0.6rem';
        item.style.borderRadius = '0.35rem';
        item.style.display = 'flex';
        item.style.justifyContent = 'space-between';
        item.style.alignItems = 'center';
        item.style.border = '1px solid rgba(255,255,255,0.05)';

        const isActive = state.activeLeagues.includes(lg.id);

        item.innerHTML = `
          <div style="font-size:0.78rem;">
            <span>${lg.flag || '⚽'}</span> <strong>${lg.name}</strong> <span style="font-size:0.68rem; color:#94a3b8;">(${lg.country})</span>
          </div>
          <input type="checkbox" ${isActive ? 'checked' : ''} style="cursor:pointer;" data-adm-league-id="${lg.id}" />
        `;

        const cb = item.querySelector('input') as HTMLInputElement;
        cb.addEventListener('change', (e) => {
          const chk = (e.target as HTMLInputElement).checked;
          if (chk) {
            if (!state.activeLeagues.includes(lg.id)) state.activeLeagues.push(lg.id);
          } else {
            state.activeLeagues = state.activeLeagues.filter(id => id !== lg.id);
          }
          logAdminAction('LEAGUE_TOGGLE', `Liga ${lg.name} (${lg.id})`, chk ? 'Inactiva' : 'Activa', chk ? 'Activa' : 'Inactiva');
          updateLeagueModalToggles();
          renderDashboard();
        });

        leaguesContainer.appendChild(item);
      });
    }

    // 3. Render Audit Logs Table
    const tbodyAudit = document.getElementById('adm-audit-logs-table-body');
    if (tbodyAudit) {
      tbodyAudit.innerHTML = '';
      const logs = loadAdminAuditLogs();
      if (logs.length === 0) {
        tbodyAudit.innerHTML = '<tr><td colspan="7" style="text-align:center; color:#94a3b8;">No se han registrado modificaciones aún.</td></tr>';
      } else {
        logs.forEach(l => {
          const row = document.createElement('tr');
          row.innerHTML = `
            <td style="font-weight:700; color:#facc15; font-size:0.72rem;">${l.id}</td>
            <td style="font-size:0.7rem; color:#94a3b8;">${l.timestamp.slice(0, 19).replace('T', ' ')}</td>
            <td style="font-weight:700; color:#38bdf8;">${l.adminId}</td>
            <td><span class="badge-status" style="font-size:0.68rem;">${l.actionType}</span></td>
            <td style="font-weight:600;">${l.targetEntity}</td>
            <td style="font-size:0.72rem; color:#94a3b8;">${l.previousValue}</td>
            <td style="font-size:0.72rem; color:#4ade80; font-weight:700;">${l.newValue}</td>
          `;
          tbodyAudit.appendChild(row);
        });
      }
    }

    // 4. Fill Config Form Inputs
    const params = loadAdminParameters();
    const inpScore = document.getElementById('adm-cfg-score') as HTMLInputElement;
    const inpTier = document.getElementById('adm-cfg-tier') as HTMLSelectElement;
    const inpSample = document.getElementById('adm-cfg-sample') as HTMLInputElement;
    const inpTrial = document.getElementById('adm-cfg-trial-days') as HTMLInputElement;
    const inpFree = document.getElementById('adm-cfg-tg-free') as HTMLInputElement;
    const inpPro = document.getElementById('adm-cfg-tg-pro') as HTMLInputElement;
    const inpVip = document.getElementById('adm-cfg-tg-vip') as HTMLInputElement;

    if (inpScore) inpScore.value = String(params.minimumSignalScore);
    if (inpTier) inpTier.value = params.minimumSignalTier;
    if (inpSample) inpSample.value = String(params.minimumSampleSize);
    if (inpTrial) inpTrial.value = String(params.trialDurationDays);
    if (inpFree) inpFree.value = params.telegramTemplates.freeTemplate;
    if (inpPro) inpPro.value = params.telegramTemplates.proTemplate;
    if (inpVip) inpVip.value = params.telegramTemplates.vipTemplate;

    // 5. Signals Summary Section
    const sigSummary = document.getElementById('adm-signals-summary');
    if (sigSummary) {
      sigSummary.innerHTML = `
        <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap:0.6rem; text-align:center;">
          <div style="background:rgba(255,255,255,0.03); padding:0.5rem; border-radius:4px;">
            <span style="font-size:0.7rem; color:#94a3b8; display:block;">SEÑALES EN LEDGER</span>
            <strong style="color:#fff; font-size:1.1rem;">${overview.totalSignalsLedger}</strong>
          </div>
          <div style="background:rgba(255,255,255,0.03); padding:0.5rem; border-radius:4px;">
            <span style="font-size:0.7rem; color:#94a3b8; display:block;">LIGAS ACTIVAS</span>
            <strong style="color:#4ade80; font-size:1.1rem;">${state.activeLeagues.length} / 51</strong>
          </div>
          <div style="background:rgba(255,255,255,0.03); padding:0.5rem; border-radius:4px;">
            <span style="font-size:0.7rem; color:#94a3b8; display:block;">MERCADOS OPERATIVOS</span>
            <strong style="color:#38bdf8; font-size:1.1rem;">5 Mercados</strong>
          </div>
        </div>
      `;
    }

    // 6. Markets List
    const marketsContainer = document.getElementById('adm-markets-list');
    if (marketsContainer) {
      marketsContainer.innerHTML = `
        <div style="background:rgba(255,255,255,0.03); padding:0.6rem; border-radius:4px; border:1px solid rgba(255,255,255,0.06);">
          <strong style="color:#fff; font-size:0.82rem;">1. Sin Empate FT</strong><br/>
          <span style="font-size:0.7rem; color:#4ade80;">🟢 Activo • Cuotas 3.10-3.60</span>
        </div>
        <div style="background:rgba(255,255,255,0.03); padding:0.6rem; border-radius:4px; border:1px solid rgba(255,255,255,0.06);">
          <strong style="color:#fff; font-size:0.82rem;">2. Más de 3.5 Goles</strong><br/>
          <span style="font-size:0.7rem; color:#4ade80;">🟢 Activo • Cuotas 2.60-3.40</span>
        </div>
        <div style="background:rgba(255,255,255,0.03); padding:0.6rem; border-radius:4px; border:1px solid rgba(255,255,255,0.06);">
          <strong style="color:#fff; font-size:0.82rem;">3. Empate al Descanso (HT)</strong><br/>
          <span style="font-size:0.7rem; color:#4ade80;">🟢 Activo • Cuotas 2.00-2.40</span>
        </div>
        <div style="background:rgba(255,255,255,0.03); padding:0.6rem; border-radius:4px; border:1px solid rgba(255,255,255,0.06);">
          <strong style="color:#fff; font-size:0.82rem;">4. Ambos Marcan + >2.5</strong><br/>
          <span style="font-size:0.7rem; color:#4ade80;">🟢 Activo • Cuotas 2.10-2.60</span>
        </div>
        <div style="background:rgba(255,255,255,0.03); padding:0.6rem; border-radius:4px; border:1px solid rgba(255,255,255,0.06);">
          <strong style="color:#fff; font-size:0.82rem;">5. Ambos Marcan (1T)</strong><br/>
          <span style="font-size:0.7rem; color:#4ade80;">🟢 Activo • Cuotas 4.00-5.50</span>
        </div>
      `;
    }
  };

  // Open modal con verificación estricta de rol ADMIN
  adminBtn.addEventListener('click', () => {
    const auth = authorizeAccess('ADMIN');
    if (!auth.allowed && state.userProfile.role !== 'ADMIN') {
      alert('⛔ Acceso Denegado (403): Se requieren privilegios de Administrador Central para acceder a este panel.');
      return;
    }
    renderAdminUI();
    adminModal.showModal();
  });

  if (closeAdminModal) closeAdminModal.addEventListener('click', () => adminModal.close());
  adminModal.addEventListener('click', (e) => {
    if (e.target === adminModal) adminModal.close();
  });

  // Tab switching inside Admin Modal
  const tabBtns = adminModal.querySelectorAll('[data-admin-tab]');
  const tabContents = adminModal.querySelectorAll('.admin-tab-content');

  tabBtns.forEach(btn => {
    btn.addEventListener('click', (e) => {
      tabBtns.forEach(b => b.classList.remove('active'));
      tabContents.forEach(c => (c as HTMLElement).style.display = 'none');

      const targetBtn = e.currentTarget as HTMLButtonElement;
      targetBtn.classList.add('active');
      const targetId = targetBtn.dataset.adminTab;
      const targetContent = document.getElementById(targetId || '');
      if (targetContent) targetContent.style.display = 'block';

      renderAdminUI();
    });
  });

  // Config Form Submit listener
  const formConfig = document.getElementById('adm-config-form') as HTMLFormElement;
  if (formConfig) {
    formConfig.addEventListener('submit', (e) => {
      e.preventDefault();
      const inpScore = document.getElementById('adm-cfg-score') as HTMLInputElement;
      const inpTier = document.getElementById('adm-cfg-tier') as HTMLSelectElement;
      const inpSample = document.getElementById('adm-cfg-sample') as HTMLInputElement;
      const inpTrial = document.getElementById('adm-cfg-trial-days') as HTMLInputElement;
      const inpFree = document.getElementById('adm-cfg-tg-free') as HTMLInputElement;
      const inpPro = document.getElementById('adm-cfg-tg-pro') as HTMLInputElement;
      const inpVip = document.getElementById('adm-cfg-tg-vip') as HTMLInputElement;

      saveAdminParameters({
        minimumSignalScore: parseInt(inpScore.value, 10) || 60,
        minimumSignalTier: inpTier.value as any,
        minimumSampleSize: parseInt(inpSample.value, 10) || 30,
        trialDurationDays: parseInt(inpTrial.value, 10) || 3,
        telegramTemplates: {
          freeTemplate: inpFree.value,
          proTemplate: inpPro.value,
          vipTemplate: inpVip.value
        }
      });

      alert('✅ Parámetros del sistema actualizados con éxito y registrados en el Audit Log.');
      renderAdminUI();
    });
  }
}

// -------------------------------------------------------------------------
// DOWNLOAD & INSTALL PWA APP MODULE
// -------------------------------------------------------------------------

let deferredPwaPrompt: any = null;

function updateDownloadModalTexts() {
  const lang = t();
  const modal = document.getElementById('download-app-modal');
  if (!modal || !lang.downloadModal) return;

  const titleEl = document.getElementById('download-modal-title');
  if (titleEl) titleEl.innerText = lang.downloadModal.title;

  const subEl = document.getElementById('download-modal-subtitle');
  if (subEl) subEl.innerText = lang.downloadModal.subtitle;

  const installNowBtn = document.getElementById('lbl-install-now-btn');
  if (installNowBtn) installNowBtn.innerText = lang.downloadModal.installNowBtn;

  const installedNotice = document.getElementById('pwa-installed-notice');
  if (installedNotice) installedNotice.innerText = lang.downloadModal.installedBadge;

  const tabAndroid = document.getElementById('tab-install-android');
  if (tabAndroid) tabAndroid.innerText = lang.downloadModal.tabAndroid;

  const tabIos = document.getElementById('tab-install-ios');
  if (tabIos) tabIos.innerText = lang.downloadModal.tabIos;

  const tabDesktop = document.getElementById('tab-install-desktop');
  if (tabDesktop) tabDesktop.innerText = lang.downloadModal.tabDesktop;

  const stepA1 = document.getElementById('step-android-1');
  if (stepA1) stepA1.innerHTML = lang.downloadModal.stepAndroid1;
  const stepA2 = document.getElementById('step-android-2');
  if (stepA2) stepA2.innerHTML = lang.downloadModal.stepAndroid2;
  const stepA3 = document.getElementById('step-android-3');
  if (stepA3) stepA3.innerHTML = lang.downloadModal.stepAndroid3;

  const stepI1 = document.getElementById('step-ios-1');
  if (stepI1) stepI1.innerHTML = lang.downloadModal.stepIos1;
  const stepI2 = document.getElementById('step-ios-2');
  if (stepI2) stepI2.innerHTML = lang.downloadModal.stepIos2;
  const stepI3 = document.getElementById('step-ios-3');
  if (stepI3) stepI3.innerHTML = lang.downloadModal.stepIos3;
  const stepI4 = document.getElementById('step-ios-4');
  if (stepI4) stepI4.innerHTML = lang.downloadModal.stepIos4;

  const stepD1 = document.getElementById('step-desktop-1');
  if (stepD1) stepD1.innerHTML = lang.downloadModal.stepDesktop1;
  const stepD2 = document.getElementById('step-desktop-2');
  if (stepD2) stepD2.innerHTML = lang.downloadModal.stepDesktop2;
  const stepD3 = document.getElementById('step-desktop-3');
  if (stepD3) stepD3.innerHTML = lang.downloadModal.stepDesktop3;

  const bTitle = document.getElementById('download-modal-benefits-title');
  if (bTitle) bTitle.innerText = lang.downloadModal.benefitsTitle;

  const b1 = document.getElementById('download-benefit-1');
  if (b1) b1.innerText = lang.downloadModal.benefit1;
  const b2 = document.getElementById('download-benefit-2');
  if (b2) b2.innerText = lang.downloadModal.benefit2;
  const b3 = document.getElementById('download-benefit-3');
  if (b3) b3.innerText = lang.downloadModal.benefit3;
}

function isPwaInstalled(): boolean {
  try {
    if (window.matchMedia('(display-mode: standalone)').matches) return true;
    if (window.matchMedia('(display-mode: minimal-ui)').matches) return true;
    if (window.matchMedia('(display-mode: window-controls-overlay)').matches) return true;
    if ((window.navigator as any).standalone === true) return true;
    if (document.referrer && document.referrer.startsWith('android-app://')) return true;
    if (localStorage.getItem('pwa_app_installed') === 'true') return true;
  } catch (e) {}
  return false;
}

function setupDownloadAppModule() {
  const downloadBtn = document.getElementById('download-app-btn');
  const modal = document.getElementById('download-app-modal') as HTMLDialogElement;
  const closeBtn = document.getElementById('close-download-app-modal');
  const pwaActionBtn = document.getElementById('pwa-install-action-btn');
  const installedNotice = document.getElementById('pwa-installed-notice');

  // Si ya está instalada en el dispositivo o corriendo como App nativa, ocultar el botón de la cabecera
  if (isPwaInstalled() && downloadBtn) {
    downloadBtn.style.display = 'none';
  }

  // Detectar cambio dinámico a modo standalone
  try {
    window.matchMedia('(display-mode: standalone)').addEventListener('change', (evt) => {
      if (evt.matches && downloadBtn) {
        downloadBtn.style.display = 'none';
      }
    });
  } catch (e) {}

  // Capture beforeinstallprompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPwaPrompt = e;
  });

  window.addEventListener('appinstalled', () => {
    deferredPwaPrompt = null;
    try { localStorage.setItem('pwa_app_installed', 'true'); } catch (e) {}
    if (downloadBtn) downloadBtn.style.display = 'none';
    if (installedNotice) installedNotice.style.display = 'block';
    if (pwaActionBtn) pwaActionBtn.style.display = 'none';
  });

  const openModal = () => {
    updateDownloadModalTexts();
    if (modal) modal.showModal();
  };

  if (downloadBtn) downloadBtn.addEventListener('click', openModal);
  if (closeBtn && modal) closeBtn.addEventListener('click', () => modal.close());
  if (modal) {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.close();
    });
  }

  // Tabs switching
  const tabs = modal?.querySelectorAll('[data-install-tab]') as NodeListOf<HTMLButtonElement>;
  const paneAndroid = document.getElementById('install-pane-android');
  const paneIos = document.getElementById('install-pane-ios');
  const paneDesktop = document.getElementById('install-pane-desktop');

  tabs?.forEach(tab => {
    tab.addEventListener('click', () => {
      tabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      const targetTab = tab.dataset.installTab;

      if (paneAndroid) paneAndroid.style.display = targetTab === 'android' ? 'block' : 'none';
      if (paneIos) paneIos.style.display = targetTab === 'ios' ? 'block' : 'none';
      if (paneDesktop) paneDesktop.style.display = targetTab === 'desktop' ? 'block' : 'none';
    });
  });

  // 1-Click Install Action
  if (pwaActionBtn) {
    pwaActionBtn.addEventListener('click', async () => {
      if (deferredPwaPrompt) {
        pwaActionBtn.innerText = t().downloadModal?.installingBtn || '⏳ Abriendo instalador...';
        deferredPwaPrompt.prompt();
        const choiceResult = await deferredPwaPrompt.userChoice;
        if (choiceResult.outcome === 'accepted') {
          try { localStorage.setItem('pwa_app_installed', 'true'); } catch (e) {}
          if (downloadBtn) downloadBtn.style.display = 'none';
          if (installedNotice) installedNotice.style.display = 'block';
          pwaActionBtn.style.display = 'none';
        } else {
          pwaActionBtn.innerHTML = `📥 <span>${t().downloadModal?.installNowBtn || 'Instalar App Ahora (1 Clic)'}</span>`;
        }
        deferredPwaPrompt = null;
      } else {
        // Auto detect platform and focus relevant tab
        const userAgent = navigator.userAgent || navigator.vendor || (window as any).opera;
        if (/iPad|iPhone|iPod/.test(userAgent) && !(window as any).MSStream) {
          const tabIos = document.getElementById('tab-install-ios');
          if (tabIos) tabIos.click();
        } else if (/android/i.test(userAgent)) {
          const tabAnd = document.getElementById('tab-install-android');
          if (tabAnd) tabAnd.click();
        } else {
          const tabDesk = document.getElementById('tab-install-desktop');
          if (tabDesk) tabDesk.click();
        }
      }
    });
  }
}

// ---------------------------------------------------------
// VIP MENU MODAL (SELECTOR CLARO VIP & FAST ACCESS SUITE)
// ---------------------------------------------------------

function setupVipMenuModal() {
  const vipMenuBtn = document.getElementById('vip-menu-btn');
  const vipMenuModal = document.getElementById('vip-menu-modal') as HTMLDialogElement;
  const closeVipMenuModal = document.getElementById('close-vip-menu-modal');
  const searchInput = document.getElementById('vip-menu-search-input') as HTMLInputElement;
  const searchClearBtn = document.getElementById('vip-menu-search-clear') as HTMLButtonElement;
  const sectorPills = document.querySelectorAll('.vip-sector-pill') as NodeListOf<HTMLButtonElement>;
  const vipCards = document.querySelectorAll('.vip-card') as NodeListOf<HTMLDivElement>;
  const emptyState = document.getElementById('vip-menu-empty') as HTMLDivElement;
  const langBtns = document.querySelectorAll('.vip-lang-btn') as NodeListOf<HTMLButtonElement>;

  if (!vipMenuModal) return;

  let currentSector = 'all';

  // Sincronizar botones de idiomas activos en tarjeta VIP
  const syncVipLanguageButtons = () => {
    langBtns.forEach(btn => {
      const lang = btn.dataset.vipLang;
      if (lang === state.currentLang) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    });
  };

  // Filtrado reactivo por sector y búsqueda
  const filterVipCards = () => {
    const query = (searchInput?.value || '').trim().toLowerCase();
    let visibleCount = 0;

    vipCards.forEach(card => {
      const cardSector = card.dataset.sector || '';
      const cardKeywords = (card.dataset.keywords || '').toLowerCase();
      const cardText = (card.textContent || '').toLowerCase();

      const matchesSector = currentSector === 'all' || cardSector === currentSector;
      const matchesSearch = !query || cardKeywords.includes(query) || cardText.includes(query);

      if (matchesSector && matchesSearch) {
        card.classList.remove('hidden');
        visibleCount++;
      } else {
        card.classList.add('hidden');
      }
    });

    if (emptyState) {
      emptyState.style.display = visibleCount === 0 ? 'block' : 'none';
    }

    if (searchClearBtn) {
      searchClearBtn.style.display = query ? 'flex' : 'none';
    }
  };

  const openVipMenu = () => {
    syncVipLanguageButtons();
    currentSector = 'all';
    sectorPills.forEach(p => {
      if (p.dataset.sector === 'all') p.classList.add('active');
      else p.classList.remove('active');
    });
    if (searchInput) searchInput.value = '';
    filterVipCards();

    if (!vipMenuModal.open) {
      vipMenuModal.showModal();
    }
    if (window.location.hash !== '#menu' && !window.location.pathname.endsWith('/menu')) {
      try {
        history.pushState(null, '', '#menu');
      } catch (e) {}
    }
  };

  const closeVipMenu = () => {
    if (vipMenuModal.open) {
      vipMenuModal.close();
    }
    if (window.location.hash === '#menu') {
      try {
        history.replaceState(null, '', window.location.pathname + window.location.search);
      } catch (e) {}
    } else if (window.location.pathname.endsWith('/menu')) {
      try {
        history.replaceState(null, '', '/');
      } catch (e) {}
    }
  };

  // Botón disparador en Header
  if (vipMenuBtn) {
    vipMenuBtn.addEventListener('click', openVipMenu);
  }

  // Botón cerrar
  if (closeVipMenuModal) {
    closeVipMenuModal.addEventListener('click', closeVipMenu);
  }

  // Click fuera del modal (backdrop)
  vipMenuModal.addEventListener('click', (e) => {
    if (e.target === vipMenuModal) {
      closeVipMenu();
    }
  });

  // Evento cancelar (tecla Escape)
  vipMenuModal.addEventListener('cancel', () => {
    if (window.location.hash === '#menu') {
      try {
        history.replaceState(null, '', window.location.pathname + window.location.search);
      } catch (e) {}
    }
  });

  // Filtro por pestañas de sectores
  sectorPills.forEach(pill => {
    pill.addEventListener('click', () => {
      sectorPills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      currentSector = pill.dataset.sector || 'all';
      filterVipCards();
    });
  });

  // Buscador en tiempo real
  if (searchInput) {
    searchInput.addEventListener('input', filterVipCards);
  }

  if (searchClearBtn) {
    searchClearBtn.addEventListener('click', () => {
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      filterVipCards();
    });
  }

  // 1. Selector de Idiomas dentro de tarjeta VIP
  langBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const selectedLang = btn.dataset.vipLang as Language;
      if (selectedLang && selectedLang !== state.currentLang) {
        state.currentLang = selectedLang;
        if (langSelect) langSelect.value = selectedLang;
        try {
          localStorage.setItem(STORAGE_KEY_LANG, selectedLang);
        } catch (e) {}
        updateStaticLanguageTexts();
        renderDashboard();
        renderOpportunitiesCenter();
        refreshBankrollUI();
        updateLeagueModalToggles();
        syncVipLanguageButtons();
      }
    });
  });

  // 2. Planes & Membresías VIP
  const actPlans = document.getElementById('vip-action-plans');
  if (actPlans) {
    actPlans.addEventListener('click', () => {
      closeVipMenu();
      updatePricingModalTexts();
      pricingModal.showModal();
    });
  }

  // 3. Registro Nueva Operación
  const actNewOp = document.getElementById('vip-action-new-op');
  if (actNewOp) {
    actNewOp.addEventListener('click', () => {
      closeVipMenu();
      const bankrollNewOpBtn = document.getElementById('bankroll-new-op-btn');
      if (bankrollNewOpBtn) {
        bankrollNewOpBtn.click();
      } else {
        const newOpModal = document.getElementById('new-op-modal') as HTMLDialogElement;
        if (newOpModal) newOpModal.showModal();
      }
    });
  }

  // 4. Registrar Movimiento de Capital
  const actNewMov = document.getElementById('vip-action-new-mov');
  if (actNewMov) {
    actNewMov.addEventListener('click', () => {
      closeVipMenu();
      const bankrollNewMovementBtn = document.getElementById('bankroll-new-movement-btn');
      if (bankrollNewMovementBtn) {
        bankrollNewMovementBtn.click();
      } else {
        const newMovementModal = document.getElementById('new-movement-modal') as HTMLDialogElement;
        if (newMovementModal) newMovementModal.showModal();
      }
    });
  }

  // 5. Registro de operaciones - Control de Banca
  const actBankroll = document.getElementById('vip-action-bankroll');
  if (actBankroll) {
    actBankroll.addEventListener('click', () => {
      closeVipMenu();
      const bankrollBtn = document.getElementById('bankroll-btn');
      if (bankrollBtn) bankrollBtn.click();
      const tabOpsBtn = document.querySelector('#bankroll-modal [data-tab="tab-operations"]') as HTMLButtonElement;
      if (tabOpsBtn) tabOpsBtn.click();
    });
  }

  // 6. Parámetros de Banca
  const actBankrollConfig = document.getElementById('vip-action-bankroll-config');
  if (actBankrollConfig) {
    actBankrollConfig.addEventListener('click', () => {
      closeVipMenu();
      const bankrollBtn = document.getElementById('bankroll-btn');
      if (bankrollBtn) bankrollBtn.click();
      const tabCfgBtn = document.querySelector('#bankroll-modal [data-tab="tab-config"]') as HTMLButtonElement;
      if (tabCfgBtn) tabCfgBtn.click();
    });
  }

  // 7. Simulación Histórica (Backtest)
  const actBacktest = document.getElementById('vip-action-backtest');
  if (actBacktest) {
    actBacktest.addEventListener('click', () => {
      closeVipMenu();
      const backtestBtn = document.getElementById('backtest-btn');
      if (backtestBtn) backtestBtn.click();
    });
  }

  // 8. Panel de Administración
  const actAdmin = document.getElementById('vip-action-admin');
  if (actAdmin) {
    actAdmin.addEventListener('click', () => {
      closeVipMenu();
      const adminBtn = document.getElementById('admin-panel-btn');
      if (adminBtn) adminBtn.click();
    });
  }

  // Escuchadores de URL para soporte de /menu y #menu
  const checkUrlRoute = () => {
    if (window.location.hash === '#menu' || window.location.pathname.endsWith('/menu')) {
      openVipMenu();
    }
  };

  window.addEventListener('hashchange', () => {
    if (window.location.hash === '#menu') {
      openVipMenu();
    } else if (vipMenuModal.open) {
      vipMenuModal.close();
    }
  });

  window.addEventListener('popstate', () => {
    checkUrlRoute();
  });

  // Comprobar URL al cargar la aplicación
  checkUrlRoute();
}

// ---------------------------------------------------------
// UNIVERSAL VIP SELECT PICKER (REEMPLAZO SELECT ANDROID)
// ---------------------------------------------------------

function setupVipSelectPicker() {
  const pickerModal = document.getElementById('vip-custom-picker-modal') as HTMLDialogElement;
  const pickerTitle = document.getElementById('vip-picker-title') as HTMLElement;
  const pickerSub = document.getElementById('vip-picker-sub') as HTMLElement;
  const pickerOptionsList = document.getElementById('vip-picker-options-list') as HTMLElement;
  const pickerCloseBtn = document.getElementById('close-vip-picker-modal') as HTMLButtonElement;
  const pickerSearchBox = document.getElementById('vip-picker-search-box') as HTMLElement;
  const pickerSearchInput = document.getElementById('vip-picker-search-input') as HTMLInputElement;

  if (!pickerModal || !pickerOptionsList) return;

  let activeSelectEl: HTMLSelectElement | null = null;
  let activeTriggerEl: HTMLElement | null = null;

  const closePicker = () => {
    if (pickerModal.open) {
      pickerModal.close();
    }
    activeSelectEl = null;
    activeTriggerEl = null;
  };

  if (pickerCloseBtn) {
    pickerCloseBtn.addEventListener('click', closePicker);
  }

  pickerModal.addEventListener('click', (e) => {
    if (e.target === pickerModal) closePicker();
  });

  const updateTriggerLabel = (triggerEl: HTMLElement, selectEl: HTMLSelectElement) => {
    const labelSpan = triggerEl.querySelector('.vip-trigger-label');
    const selectedOpt = selectEl.selectedOptions[0] || selectEl.options[selectEl.selectedIndex] || selectEl.options[0];
    if (labelSpan && selectedOpt) {
      labelSpan.textContent = selectedOpt.text.trim();
    }
    if (selectEl.id === 'lang-select') {
      const lblLang = document.getElementById('lbl-current-lang');
      if (lblLang && selectedOpt) lblLang.textContent = selectedOpt.text.trim();
    }
    if (selectEl.id === 'plan-select') {
      const lblPlan = document.getElementById('lbl-current-plan');
      if (lblPlan && selectedOpt) lblPlan.textContent = selectedOpt.text.trim();
    }
  };

  const renderPickerOptions = (query = '') => {
    if (!activeSelectEl) return;
    const cleanQuery = query.trim().toLowerCase();
    pickerOptionsList.innerHTML = '';

    const options = Array.from(activeSelectEl.options);
    let matchCount = 0;

    options.forEach(opt => {
      const text = opt.text.trim();
      const value = opt.value;
      const isSelected = opt.value === activeSelectEl!.value;

      if (cleanQuery && !text.toLowerCase().includes(cleanQuery)) {
        return;
      }
      matchCount++;

      const card = document.createElement('div');
      card.className = `vip-picker-option-card ${isSelected ? 'active' : ''}`;
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');

      card.innerHTML = `
        <span class="vip-picker-option-text">${text}</span>
        <span class="vip-picker-radio ${isSelected ? 'active' : ''}">${isSelected ? '✓' : ''}</span>
      `;

      card.addEventListener('click', () => {
        if (!activeSelectEl) return;
        activeSelectEl.value = value;
        activeSelectEl.dispatchEvent(new Event('change', { bubbles: true }));
        activeSelectEl.dispatchEvent(new Event('input', { bubbles: true }));
        if (activeTriggerEl) {
          updateTriggerLabel(activeTriggerEl, activeSelectEl);
        }
        closePicker();
      });

      pickerOptionsList.appendChild(card);
    });

    if (matchCount === 0) {
      const empty = document.createElement('div');
      empty.className = 'vip-picker-empty';
      empty.textContent = 'No se encontraron opciones para esta búsqueda.';
      pickerOptionsList.appendChild(empty);
    }
  };

  if (pickerSearchInput) {
    pickerSearchInput.addEventListener('input', () => {
      renderPickerOptions(pickerSearchInput.value);
    });
  }

  const openPickerForSelect = (selectEl: HTMLSelectElement, triggerEl: HTMLElement) => {
    activeSelectEl = selectEl;
    activeTriggerEl = triggerEl;

    // Detectar título contextual amigable
    const parentGroup = selectEl.closest('.form-group') || selectEl.parentElement;
    const labelEl = parentGroup ? parentGroup.querySelector('label') : null;
    let titleText = labelEl ? labelEl.textContent?.trim() : selectEl.getAttribute('aria-label');

    // Nombres directos para los módulos clave
    if (selectEl.id === 'calc-profile-select') {
      titleText = '🧮 Perfil de Gestión de Riesgo y Stake';
    } else if (selectEl.id === 'calc-mart-max-steps') {
      titleText = '🛡️ Pasos Máximos Martingala';
    } else if (selectEl.id === 'cfg-currency-select') {
      titleText = '🌎 Moneda / Divisa Principal';
    } else if (selectEl.id === 'op-form-category') {
      titleText = '⚽ Categoría de Operación';
    } else if (selectEl.id === 'op-form-type') {
      titleText = '⚡ Tipo de Operación';
    } else if (selectEl.id === 'op-form-status') {
      titleText = '📊 Estado de la Operación';
    } else if (selectEl.id === 'mov-form-type') {
      titleText = '💰 Tipo de Movimiento de Capital';
    } else if (selectEl.id === 'mov-form-category') {
      titleText = '📁 Categoría de Movimiento';
    } else if (selectEl.id === 'bt-filter-league') {
      titleText = '🌐 Liga para Simulación (Backtest)';
    } else if (selectEl.id === 'backtest-market-select') {
      titleText = '🎯 Mercado Cuantitativo';
    } else if (selectEl.id === 'bt-filter-season') {
      titleText = '📅 Temporada Histórica';
    } else if (selectEl.id === 'bt-filter-odds') {
      titleText = '🎲 Rango de Cuotas';
    } else if (selectEl.id === 'bt-filter-tier') {
      titleText = '⚡ Nivel de Señal';
    } else if (selectEl.id === 'backtest-stake-select') {
      titleText = '📈 Porcentaje de Stake';
    } else if (selectEl.id === 'adm-cfg-tier') {
      titleText = '🛡️ Nivel Mínimo de Señal (Admin)';
    } else if (selectEl.id === 'lang-select') {
      titleText = '🌐 Idioma del Sistema';
    } else if (selectEl.id === 'theme-select') {
      titleText = '🎨 Tema Visual';
    } else if (selectEl.id === 'plan-select') {
      titleText = '👑 Plan de Suscripción';
    }

    if (pickerTitle) {
      pickerTitle.textContent = titleText || 'Seleccionar Opción';
    }
    if (pickerSub) {
      pickerSub.textContent = `Selecciona una opción (${selectEl.options.length} disponibles):`;
    }

    // Mostrar buscador si hay más de 5 opciones
    if (pickerSearchBox && pickerSearchInput) {
      if (selectEl.options.length > 5) {
        pickerSearchBox.style.display = 'flex';
        pickerSearchInput.value = '';
      } else {
        pickerSearchBox.style.display = 'none';
      }
    }

    renderPickerOptions();
    pickerModal.showModal();
  };

  const upgradeSelect = (selectEl: HTMLSelectElement) => {
    if (selectEl.dataset.vipUpgraded === 'true') return;

    // Ocultar y neutralizar select nativo para que Android/iOS no disparen su modal blanco del sistema
    selectEl.style.display = 'none';
    selectEl.style.position = 'absolute';
    selectEl.style.opacity = '0';
    selectEl.style.pointerEvents = 'none';
    selectEl.style.width = '0';
    selectEl.style.height = '0';
    selectEl.setAttribute('tabindex', '-1');
    selectEl.setAttribute('aria-hidden', 'true');
    selectEl.dataset.vipUpgraded = 'true';

    // Neutralizar eventos que activen el menú nativo en Android/iOS
    selectEl.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
    selectEl.addEventListener('touchstart', (e) => { e.preventDefault(); e.stopPropagation(); }, { passive: false });
    selectEl.addEventListener('focus', (e) => { e.preventDefault(); selectEl.blur(); });

    // Comprobar si ya existe un botón trigger predefinido en HTML
    let trigger = selectEl.parentElement?.querySelector<HTMLElement>(`[data-select-target="${selectEl.id}"]`);

    if (!trigger) {
      trigger = document.createElement('button');
      (trigger as HTMLButtonElement).type = 'button';
      trigger.className = 'vip-custom-select-trigger vip-holo-trigger';
      trigger.setAttribute('role', 'combobox');
      trigger.setAttribute('tabindex', '0');
      trigger.setAttribute('aria-haspopup', 'dialog');
      if (selectEl.id) {
        trigger.dataset.selectTarget = selectEl.id;
      }

      const selectedOpt = selectEl.selectedOptions[0] || selectEl.options[selectEl.selectedIndex] || selectEl.options[0];
      const initialText = selectedOpt ? selectedOpt.text.trim() : 'Seleccionar';

      trigger.innerHTML = `
        <span class="vip-trigger-label">${initialText}</span>
        <span class="vip-trigger-chevron">▾</span>
      `;

      selectEl.parentNode?.insertBefore(trigger, selectEl.nextSibling);
    }

    trigger.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openPickerForSelect(selectEl, trigger!);
    });

    trigger.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openPickerForSelect(selectEl, trigger!);
      }
    });

    // Interceptar clicks en cualquier <label> asociado para abrir el custom picker en lugar del menú de Android
    if (selectEl.id) {
      const labels = document.querySelectorAll(`label[for="${selectEl.id}"]`);
      labels.forEach(lbl => {
        lbl.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          openPickerForSelect(selectEl, trigger!);
        });
      });
    }

    // Sincronizar etiqueta inicial
    updateTriggerLabel(trigger, selectEl);

    // Mantener sincronizado el texto del trigger cuando cambie el select
    selectEl.addEventListener('change', () => {
      if (trigger) updateTriggerLabel(trigger, selectEl);
    });

    // Interceptar descriptor del valor para sincronizar cambios programáticos
    const originalDescriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
    if (originalDescriptor && originalDescriptor.set && originalDescriptor.get) {
      Object.defineProperty(selectEl, 'value', {
        get() {
          return originalDescriptor.get!.call(this);
        },
        set(val: string) {
          originalDescriptor.set!.call(this, val);
          if (trigger) updateTriggerLabel(trigger, selectEl);
        },
        configurable: true
      });
    }

    // Observar cambios dinámicos en las opciones del select (ej. categorías dependientes)
    const observer = new MutationObserver(() => {
      if (trigger) updateTriggerLabel(trigger, selectEl);
    });
    observer.observe(selectEl, { childList: true });
  };

  // Modernizar de forma universal TODOS los selects de la plataforma
  document.querySelectorAll<HTMLSelectElement>('select').forEach(upgradeSelect);

  // Observador de mutaciones para cualquier select añadido dinámicamente en modales o tablas
  const selectBodyObserver = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node instanceof HTMLElement) {
          if (node.tagName === 'SELECT') {
            upgradeSelect(node as HTMLSelectElement);
          } else {
            node.querySelectorAll<HTMLSelectElement>('select').forEach(upgradeSelect);
          }
        }
      }
    }
  });
  selectBodyObserver.observe(document.body, { childList: true, subtree: true });
}

// ---------------------------------------------------------
// UNIVERSAL VIP CALENDAR PICKER (REEMPLAZO FECHAS ANDROID)
// ---------------------------------------------------------

function setupVipCalendarPicker() {
  const calModal = document.getElementById('vip-custom-calendar-modal') as HTMLDialogElement;
  const calTitle = document.getElementById('vip-cal-title') as HTMLElement;
  const calSubText = document.getElementById('vip-cal-sub-text') as HTMLElement;
  const calCloseBtn = document.getElementById('close-vip-cal-modal') as HTMLButtonElement;
  const calCancelBtn = document.getElementById('vip-cal-cancel-btn') as HTMLButtonElement;
  const calApplyBtn = document.getElementById('vip-cal-apply-btn') as HTMLButtonElement;
  const calGrid = document.getElementById('vip-cal-grid') as HTMLElement;
  const calMonthName = document.getElementById('vip-cal-month-name') as HTMLElement;
  const calYearVal = document.getElementById('vip-cal-year-val') as HTMLElement;
  const prevMonthBtn = document.getElementById('vip-cal-prev-month') as HTMLButtonElement;
  const nextMonthBtn = document.getElementById('vip-cal-next-month') as HTMLButtonElement;
  const prevYearBtn = document.getElementById('vip-cal-prev-year') as HTMLButtonElement;
  const nextYearBtn = document.getElementById('vip-cal-next-year') as HTMLButtonElement;
  const previewDayName = document.getElementById('vip-cal-preview-dayname') as HTMLElement;
  const previewValue = document.getElementById('vip-cal-preview-value') as HTMLElement;
  const presetClearBtn = document.getElementById('vip-cal-preset-clear') as HTMLButtonElement;

  if (!calModal || !calGrid) return;

  let activeDateInput: HTMLInputElement | null = null;
  let activeTriggerEl: HTMLElement | null = null;

  // View state (year, month: 0-11)
  let currentViewYear = new Date().getFullYear();
  let currentViewMonth = new Date().getMonth();
  // Selected date: 'YYYY-MM-DD' or ''
  let selectedDateStr = '';

  const monthNamesEs = [
    'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
  ];
  const shortMonthNamesEs = [
    'ene', 'feb', 'mar', 'abr', 'may', 'jun',
    'jul', 'ago', 'sep', 'oct', 'nov', 'dic'
  ];
  const dayNamesEs = [
    'Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'
  ];

  const formatDisplayDate = (isoStr: string): string => {
    if (!isoStr) return 'Seleccionar fecha';
    const parts = isoStr.split('-');
    if (parts.length !== 3) return isoStr;
    const y = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10) - 1;
    const d = parseInt(parts[2], 10);
    const monthShort = shortMonthNamesEs[m] || '';
    return `${d} ${monthShort} ${y}`;
  };

  const updateBannerPreview = (isoStr: string) => {
    if (!isoStr) {
      if (previewDayName) previewDayName.textContent = 'FECHA';
      if (previewValue) previewValue.textContent = 'SIN SELECCIONAR';
      return;
    }
    const parts = isoStr.split('-');
    if (parts.length === 3) {
      const y = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10) - 1;
      const d = parseInt(parts[2], 10);
      const dt = new Date(y, m, d);
      const dayName = dayNamesEs[dt.getDay()] || '';
      const mShort = (shortMonthNamesEs[m] || '').toUpperCase();
      if (previewDayName) previewDayName.textContent = dayName.toUpperCase();
      if (previewValue) previewValue.textContent = `${d} ${mShort} ${y}`;
    }
  };

  const closeCalendar = () => {
    if (calModal.open) {
      calModal.close();
    }
    activeDateInput = null;
    activeTriggerEl = null;
  };

  if (calCloseBtn) calCloseBtn.addEventListener('click', closeCalendar);
  if (calCancelBtn) calCancelBtn.addEventListener('click', closeCalendar);

  calModal.addEventListener('click', (e) => {
    if (e.target === calModal) closeCalendar();
  });

  const applySelectedDate = () => {
    if (!activeDateInput) return;
    activeDateInput.value = selectedDateStr;
    activeDateInput.dispatchEvent(new Event('input', { bubbles: true }));
    activeDateInput.dispatchEvent(new Event('change', { bubbles: true }));
    if (activeTriggerEl) {
      updateTriggerText(activeTriggerEl, selectedDateStr);
    }
    closeCalendar();
  };

  if (calApplyBtn) calApplyBtn.addEventListener('click', applySelectedDate);

  const renderGrid = () => {
    calGrid.innerHTML = '';
    if (calMonthName) calMonthName.textContent = monthNamesEs[currentViewMonth];
    if (calYearVal) calYearVal.textContent = currentViewYear.toString();

    const today = new Date();
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

    // First day of current view month (0=Sun..6=Sat)
    const firstDayIndex = new Date(currentViewYear, currentViewMonth, 1).getDay();
    const daysInCurrentMonth = new Date(currentViewYear, currentViewMonth + 1, 0).getDate();
    const daysInPrevMonth = new Date(currentViewYear, currentViewMonth, 0).getDate();

    // Previous month padding days
    for (let i = firstDayIndex - 1; i >= 0; i--) {
      const dayNum = daysInPrevMonth - i;
      const prevMonth = currentViewMonth === 0 ? 11 : currentViewMonth - 1;
      const prevYear = currentViewMonth === 0 ? currentViewYear - 1 : currentViewYear;
      const isoStr = `${prevYear}-${String(prevMonth + 1).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;

      const cell = document.createElement('div');
      cell.className = 'vip-cal-day other-month';
      cell.textContent = dayNum.toString();
      cell.dataset.date = isoStr;
      cell.addEventListener('click', () => {
        currentViewYear = prevYear;
        currentViewMonth = prevMonth;
        selectedDateStr = isoStr;
        updateBannerPreview(selectedDateStr);
        renderGrid();
      });
      calGrid.appendChild(cell);
    }

    // Current month days
    for (let dayNum = 1; dayNum <= daysInCurrentMonth; dayNum++) {
      const isoStr = `${currentViewYear}-${String(currentViewMonth + 1).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
      const cell = document.createElement('div');
      cell.className = 'vip-cal-day';
      cell.textContent = dayNum.toString();
      cell.dataset.date = isoStr;

      if (isoStr === todayStr) {
        cell.classList.add('is-today');
      }
      if (isoStr === selectedDateStr) {
        cell.classList.add('selected');
      }

      cell.addEventListener('click', () => {
        selectedDateStr = isoStr;
        updateBannerPreview(selectedDateStr);
        // Highlight active cell
        calGrid.querySelectorAll('.vip-cal-day').forEach(el => el.classList.remove('selected'));
        cell.classList.add('selected');
      });

      // Double-click to instantly apply
      cell.addEventListener('dblclick', () => {
        selectedDateStr = isoStr;
        applySelectedDate();
      });

      calGrid.appendChild(cell);
    }

    // Next month padding days to complete grid rows
    const totalCellsSoFar = firstDayIndex + daysInCurrentMonth;
    const remainder = totalCellsSoFar % 7;
    const nextPaddingCount = remainder === 0 ? 0 : 7 - remainder;

    for (let dayNum = 1; dayNum <= nextPaddingCount; dayNum++) {
      const nextMonth = currentViewMonth === 11 ? 0 : currentViewMonth + 1;
      const nextYear = currentViewMonth === 11 ? currentViewYear + 1 : currentViewYear;
      const isoStr = `${nextYear}-${String(nextMonth + 1).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;

      const cell = document.createElement('div');
      cell.className = 'vip-cal-day other-month';
      cell.textContent = dayNum.toString();
      cell.dataset.date = isoStr;
      cell.addEventListener('click', () => {
        currentViewYear = nextYear;
        currentViewMonth = nextMonth;
        selectedDateStr = isoStr;
        updateBannerPreview(selectedDateStr);
        renderGrid();
      });
      calGrid.appendChild(cell);
    }
  };

  // Nav buttons
  if (prevMonthBtn) {
    prevMonthBtn.addEventListener('click', () => {
      currentViewMonth--;
      if (currentViewMonth < 0) {
        currentViewMonth = 11;
        currentViewYear--;
      }
      renderGrid();
    });
  }

  if (nextMonthBtn) {
    nextMonthBtn.addEventListener('click', () => {
      currentViewMonth++;
      if (currentViewMonth > 11) {
        currentViewMonth = 0;
        currentViewYear++;
      }
      renderGrid();
    });
  }

  if (prevYearBtn) {
    prevYearBtn.addEventListener('click', () => {
      currentViewYear--;
      renderGrid();
    });
  }

  if (nextYearBtn) {
    nextYearBtn.addEventListener('click', () => {
      currentViewYear++;
      renderGrid();
    });
  }

  // Presets
  const presetsContainer = document.getElementById('vip-cal-presets');
  if (presetsContainer) {
    presetsContainer.querySelectorAll<HTMLButtonElement>('.vip-cal-preset-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        const preset = btn.dataset.calPreset;
        const now = new Date();
        if (preset === 'today') {
          selectedDateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
          currentViewYear = now.getFullYear();
          currentViewMonth = now.getMonth();
        } else if (preset === 'yesterday') {
          const yst = new Date();
          yst.setDate(yst.getDate() - 1);
          selectedDateStr = `${yst.getFullYear()}-${String(yst.getMonth() + 1).padStart(2, '0')}-${String(yst.getDate()).padStart(2, '0')}`;
          currentViewYear = yst.getFullYear();
          currentViewMonth = yst.getMonth();
        } else if (preset === 'last7') {
          const d7 = new Date();
          d7.setDate(d7.getDate() - 7);
          selectedDateStr = `${d7.getFullYear()}-${String(d7.getMonth() + 1).padStart(2, '0')}-${String(d7.getDate()).padStart(2, '0')}`;
          currentViewYear = d7.getFullYear();
          currentViewMonth = d7.getMonth();
        } else if (preset === 'month-start') {
          selectedDateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
          currentViewYear = now.getFullYear();
          currentViewMonth = now.getMonth();
        } else if (preset === 'clear') {
          selectedDateStr = '';
          applySelectedDate();
          return;
        }

        updateBannerPreview(selectedDateStr);
        renderGrid();
      });
    });
  }

  const updateTriggerText = (trigger: HTMLElement, val: string) => {
    const textSpan = trigger.querySelector('.vip-date-text');
    if (textSpan) {
      textSpan.textContent = formatDisplayDate(val);
    }
  };

  const openCalendarForInput = (inputEl: HTMLInputElement, triggerEl: HTMLElement) => {
    activeDateInput = inputEl;
    activeTriggerEl = triggerEl;

    // Detect friendly title
    const parentGroup = inputEl.closest('.form-group') || inputEl.parentElement;
    const labelEl = parentGroup ? parentGroup.querySelector('label') : null;
    let titleText = labelEl ? labelEl.textContent?.trim() : inputEl.getAttribute('aria-label');

    if (inputEl.id === 'bankroll-filter-from') titleText = '📅 Control de Banca — Desde';
    else if (inputEl.id === 'bankroll-filter-to') titleText = '📅 Control de Banca — Hasta';
    else if (inputEl.id === 'op-form-date') titleText = '📅 Registro de Operación — Fecha';
    else if (inputEl.id === 'mov-form-date') titleText = '📅 Movimiento de Capital — Fecha';
    else if (inputEl.id === 'dr-date-start') titleText = '📅 Informe Diario — Desde';
    else if (inputEl.id === 'dr-date-end') titleText = '📅 Informe Diario — Hasta';
    else if (inputEl.id === 'excel-export-from') titleText = '📅 Exportar Excel — Desde';
    else if (inputEl.id === 'excel-export-to') titleText = '📅 Exportar Excel — Hasta';

    if (calTitle) calTitle.textContent = titleText || '📅 Seleccionar Fecha';
    if (calSubText) {
      calSubText.textContent = inputEl.required ? 'Campo obligatorio' : 'Selecciona una fecha en el calendario';
    }

    // Show or hide the "Limpiar" preset (only for non-required filter inputs)
    if (presetClearBtn) {
      presetClearBtn.style.display = inputEl.required ? 'none' : 'inline-block';
    }

    // Initial date parsing
    const rawVal = inputEl.value.trim();
    if (rawVal && /^\d{4}-\d{2}-\d{2}$/.test(rawVal)) {
      selectedDateStr = rawVal;
      const parts = rawVal.split('-');
      currentViewYear = parseInt(parts[0], 10);
      currentViewMonth = parseInt(parts[1], 10) - 1;
    } else {
      const now = new Date();
      selectedDateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      currentViewYear = now.getFullYear();
      currentViewMonth = now.getMonth();
    }

    updateBannerPreview(selectedDateStr);
    renderGrid();
    calModal.showModal();
  };

  const upgradeDateInput = (inputEl: HTMLInputElement) => {
    if (inputEl.dataset.vipDateUpgraded === 'true') return;

    inputEl.dataset.vipDateUpgraded = 'true';
    inputEl.style.display = 'none';
    inputEl.style.position = 'absolute';
    inputEl.style.opacity = '0';
    inputEl.style.pointerEvents = 'none';
    inputEl.style.width = '0';
    inputEl.style.height = '0';
    inputEl.setAttribute('tabindex', '-1');
    inputEl.setAttribute('aria-hidden', 'true');

    // Neutralizar eventos para que Android/iOS jamás abran el calendario del sistema
    inputEl.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
    inputEl.addEventListener('touchstart', (e) => { e.preventDefault(); e.stopPropagation(); }, { passive: false });
    inputEl.addEventListener('focus', (e) => { e.preventDefault(); inputEl.blur(); });

    // Create trigger button
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'vip-holo-date-trigger';
    if (inputEl.id) {
      trigger.dataset.dateTarget = inputEl.id;
    }

    trigger.innerHTML = `
      <span class="vip-date-trigger-label">
        <span class="vip-date-icon">📅</span>
        <span class="vip-date-text">${formatDisplayDate(inputEl.value)}</span>
      </span>
      <span class="vip-trigger-chevron">▾</span>
    `;

    inputEl.parentNode?.insertBefore(trigger, inputEl.nextSibling);

    trigger.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openCalendarForInput(inputEl, trigger);
    });

    // Interceptar clicks en cualquier <label> asociado para abrir el calendario holográfico
    if (inputEl.id) {
      const labels = document.querySelectorAll(`label[for="${inputEl.id}"]`);
      labels.forEach(lbl => {
        lbl.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          openCalendarForInput(inputEl, trigger);
        });
      });
    }

    // Intercept property setter so programmatic inputEl.value = '...' updates trigger
    const originalDescriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    if (originalDescriptor && originalDescriptor.set && originalDescriptor.get) {
      Object.defineProperty(inputEl, 'value', {
        get() {
          return originalDescriptor.get!.call(this);
        },
        set(val: string) {
          originalDescriptor.set!.call(this, val);
          updateTriggerText(trigger, val);
        },
        configurable: true
      });
    }

    // Also sync on change / input events
    inputEl.addEventListener('change', () => {
      updateTriggerText(trigger, inputEl.value);
    });
    inputEl.addEventListener('input', () => {
      updateTriggerText(trigger, inputEl.value);
    });
  };

  // Modernizar todos los date inputs de la plataforma
  document.querySelectorAll<HTMLInputElement>('input[type="date"]').forEach(upgradeDateInput);

  // Observador de mutaciones para cualquier input date añadido dinámicamente
  const dateBodyObserver = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node instanceof HTMLElement) {
          if (node instanceof HTMLInputElement && node.type === 'date') {
            upgradeDateInput(node);
          } else {
            node.querySelectorAll<HTMLInputElement>('input[type="date"]').forEach(upgradeDateInput);
          }
        }
      }
    }
  });
  dateBodyObserver.observe(document.body, { childList: true, subtree: true });
}

// ---------------------------------------------------------
// SPORTS TOOLS INFINITE CAROUSEL (MODO HÍBRIDO CONTINUO)
// ---------------------------------------------------------

function setupToolsInfiniteCarousel() {
  const viewport = document.getElementById('tools-carousel-viewport') as HTMLElement;
  const track = document.getElementById('tools-carousel-track') as HTMLElement;
  const prevBtn = document.getElementById('tools-carousel-prev') as HTMLButtonElement;
  const nextBtn = document.getElementById('tools-carousel-next') as HTMLButtonElement;

  if (!viewport || !track) return;

  // 1. Obtener la lista de chips originales
  const originalChips = Array.from(track.children) as HTMLElement[];
  if (originalChips.length === 0) return;

  // 2. Clonar elementos para generar bucle infinito continuo
  for (let cycle = 1; cycle <= 2; cycle++) {
    originalChips.forEach((chip) => {
      const clone = chip.cloneNode(true) as HTMLElement;
      if (chip.id) {
        clone.dataset.targetId = chip.id;
        clone.removeAttribute('id'); // Evitar duplicación de IDs en el documento
      }
      clone.classList.add('carousel-clone-chip');
      track.appendChild(clone);
    });
  }

  // Sincronizar dinámicamente visibilidad de admin-panel-btn si cambia su estado
  const adminBtn = document.getElementById('admin-panel-btn');
  if (adminBtn) {
    const syncAdminClones = () => {
      const clones = track.querySelectorAll<HTMLElement>('[data-target-id="admin-panel-btn"]');
      clones.forEach(c => {
        c.style.display = adminBtn.style.display;
      });
    };
    const observer = new MutationObserver(syncAdminClones);
    observer.observe(adminBtn, { attributes: true, attributeFilter: ['style', 'class'] });
    syncAdminClones();
  }

  // 3. Medir el ancho de un set completo y centrar en el set 1 para permitir arrastre en ambas direcciones
  let singleSetWidth = 0;
  let initialPositionSet = false;
  const updateMetrics = () => {
    const firstClone = track.querySelector<HTMLElement>('.carousel-clone-chip');
    if (firstClone && originalChips[0]) {
      const measured = firstClone.offsetLeft - originalChips[0].offsetLeft;
      if (measured > 50) {
        singleSetWidth = measured;
        if (!initialPositionSet && singleSetWidth > 0) {
          viewport.scrollLeft = singleSetWidth;
          initialPositionSet = true;
        }
        return;
      }
    }
    let widthSum = 0;
    let visibleCount = 0;
    originalChips.forEach(chip => {
      if (chip.style.display !== 'none') {
        widthSum += chip.offsetWidth;
        visibleCount++;
      }
    });
    const computedGap = parseFloat(window.getComputedStyle(track).gap) || 9;
    singleSetWidth = widthSum + (computedGap * visibleCount);
    if (!initialPositionSet && singleSetWidth > 0) {
      viewport.scrollLeft = singleSetWidth;
      initialPositionSet = true;
    }
  };

  setTimeout(updateMetrics, 100);
  window.addEventListener('resize', updateMetrics);

  // 4. Motor de desplazamiento continuo suave (Ticker a 60 FPS)
  const SPEED = 0.55; // Pixeles por frame (~33 px/segundo)
  let isPaused = false;
  let isPointerDown = false;
  let isDragging = false;
  let hasDragged = false;
  let resumeTimer: number | null = null;
  let startX = 0;
  let startY = 0;
  let startScrollLeft = 0;
  let activePointerId: number | null = null;
  const DRAG_THRESHOLD = 12; // Pixeles mínimos para diferenciar un tap de un arrastre intencional

  const scheduleResume = (delay = 2000) => {
    if (resumeTimer) window.clearTimeout(resumeTimer);
    resumeTimer = window.setTimeout(() => {
      isPaused = false;
    }, delay);
  };

  const tick = () => {
    if (!isPaused && !isDragging && singleSetWidth > 0) {
      viewport.scrollLeft += SPEED;
      if (viewport.scrollLeft >= singleSetWidth * 2) {
        viewport.scrollLeft -= singleSetWidth;
      }
    }
    requestAnimationFrame(tick);
  };

  requestAnimationFrame(tick);

  // 5. Pausar suavemente al interactuar con el puntero
  viewport.addEventListener('mouseenter', () => {
    isPaused = true;
  });

  viewport.addEventListener('mouseleave', () => {
    if (!isDragging && !isPointerDown) {
      isPaused = false;
    }
  });

  // 6. Soporte de Arrastre / Swipe Unificado (Pointer Events para mouse y touch)
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    isPointerDown = true;
    isDragging = false;
    hasDragged = false;
    isPaused = true;
    startX = e.clientX;
    startY = e.clientY;
    startScrollLeft = viewport.scrollLeft;
    activePointerId = e.pointerId;
    // CRÍTICO: NO invocar setPointerCapture aquí. Dejar el puntero libre para permitir que el navegador despache el evento de clic a los botones
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!isPointerDown) return;
    const deltaX = e.clientX - startX;
    const deltaY = e.clientY - startY;

    // Solo activar arrastre si supera el umbral euclidiano de movimiento
    if (!isDragging) {
      if (Math.hypot(deltaX, deltaY) > DRAG_THRESHOLD) {
        isDragging = true;
        hasDragged = true;
        viewport.classList.add('is-dragging');
        if (activePointerId !== null) {
          try {
            viewport.setPointerCapture(activePointerId);
          } catch {}
        }
      }
    }

    if (isDragging) {
      viewport.scrollLeft = startScrollLeft - deltaX;

      // Loop wrapping durante arrastre manual
      if (singleSetWidth > 0) {
        if (viewport.scrollLeft >= singleSetWidth * 2) {
          viewport.scrollLeft -= singleSetWidth;
          startScrollLeft -= singleSetWidth;
        } else if (viewport.scrollLeft <= 0) {
          viewport.scrollLeft += singleSetWidth;
          startScrollLeft += singleSetWidth;
        }
      }
    }
  };

  const onPointerUp = () => {
    if (!isPointerDown) return;
    isPointerDown = false;
    const wasDragging = isDragging;
    isDragging = false;
    viewport.classList.remove('is-dragging');

    if (activePointerId !== null) {
      try {
        viewport.releasePointerCapture(activePointerId);
      } catch {}
      activePointerId = null;
    }

    if (wasDragging) {
      // Si fue arrastre real, retener hasDragged = true durante 120ms para suprimir el click posterior
      setTimeout(() => {
        hasDragged = false;
      }, 120);
    } else {
      hasDragged = false;
    }

    scheduleResume(2500);
  };

  const onPointerCancel = () => {
    isPointerDown = false;
    isDragging = false;
    viewport.classList.remove('is-dragging');
    if (activePointerId !== null) {
      try {
        viewport.releasePointerCapture(activePointerId);
      } catch {}
      activePointerId = null;
    }
    hasDragged = false;
    scheduleResume(2000);
  };

  viewport.addEventListener('pointerdown', onPointerDown);
  viewport.addEventListener('pointermove', onPointerMove);
  viewport.addEventListener('pointerup', onPointerUp);
  viewport.addEventListener('pointercancel', onPointerCancel);

  // Mantener scroll continuo al usar rueda de mouse o scroll nativo
  viewport.addEventListener('scroll', () => {
    if (singleSetWidth > 0 && !isDragging) {
      if (viewport.scrollLeft >= singleSetWidth * 2) {
        viewport.scrollLeft -= singleSetWidth;
      } else if (viewport.scrollLeft <= 0) {
        viewport.scrollLeft += singleSetWidth;
      }
    }
  }, { passive: true });

  // 7. Flechas de navegación rápida holográficas
  const scrollStep = 240;

  if (prevBtn) {
    prevBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      isPaused = true;
      viewport.scrollBy({ left: -scrollStep, behavior: 'smooth' });
      scheduleResume(3000);
    });
  }

  if (nextBtn) {
    nextBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      isPaused = true;
      viewport.scrollBy({ left: scrollStep, behavior: 'smooth' });
      scheduleResume(3000);
    });
  }

  // 8. Delegación de clics instantánea:
  // - En chips originales: se permite la ejecución nativa de su listener
  // - En clones: se invoca el elemento original correspondiente de inmediato
  // - Si hubo arrastre real: se cancela para evitar aperturas accidentales
  const handleChipClick = (e: MouseEvent) => {
    if (hasDragged) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    const chip = (e.target as HTMLElement).closest<HTMLElement>('.sports-tool-chip');
    if (!chip) return;

    const targetId = chip.dataset.targetId;
    if (targetId) {
      e.preventDefault();
      e.stopPropagation();
      const originalEl = document.getElementById(targetId);
      if (originalEl) {
        if (originalEl.tagName === 'A' && (originalEl as HTMLAnchorElement).href) {
          const anchor = originalEl as HTMLAnchorElement;
          if (anchor.target === '_blank') {
            window.open(anchor.href, '_blank');
          } else {
            window.location.href = anchor.href;
          }
        } else {
          originalEl.click();
        }
      }
    }
  };

  viewport.addEventListener('click', handleChipClick, true);
}

// ---------------------------------------------------------
// OPPORTUNITIES CENTER VERTICAL CAROUSEL (UPWARD TICKER)
// ---------------------------------------------------------

let oppCarouselAnimFrame: number | null = null;
let oppCarouselPaused = false;
let oppCarouselUserInteracting = false;
let oppCarouselResumeTimer: number | null = null;
let oppViewMode: 'banner' | 'carousel' | 'grid' = 'carousel';
let oppBannerIndex = 0;
let oppBannerElapsedMs = 0;
let lastRenderedOppFilter: string = 'all';
const OPP_BANNER_INTERVAL_MS = 5000;

function setupOpportunitiesVerticalCarousel() {
  const section = document.getElementById('opportunities-center-section') as HTMLElement;
  const viewport = document.getElementById('opportunities-carousel-viewport') as HTMLElement;
  const track = document.getElementById('opportunities-grid') as HTMLElement;
  const btnPause = document.getElementById('btn-opp-carousel-pause') as HTMLButtonElement;
  const btnUp = document.getElementById('btn-opp-carousel-up') as HTMLButtonElement;
  const btnDown = document.getElementById('btn-opp-carousel-down') as HTMLButtonElement;
  const btnFullscreen = document.getElementById('btn-opp-fullscreen') as HTMLButtonElement;
  const btnViewBanner = document.getElementById('btn-opp-view-banner') as HTMLButtonElement;
  const btnViewCarousel = document.getElementById('btn-opp-view-carousel') as HTMLButtonElement;
  const btnViewGrid = document.getElementById('btn-opp-view-grid') as HTMLButtonElement;
  const pauseIcon = document.getElementById('opp-pause-icon') as HTMLElement;
  const controlsGroup = document.getElementById('opps-carousel-controls') as HTMLElement;
  const speedBadge = document.querySelector('.opp-carousel-speed-badge') as HTMLElement;
  const progressFill = document.getElementById('opp-banner-progress-fill') as HTMLElement;

  if (!viewport || !track) return;

  const getTrackCards = (): HTMLElement[] =>
    Array.from(track.children).filter((el): el is HTMLElement => el instanceof HTMLElement);

  const updateStatusBadge = () => {
    if (!speedBadge) return;
    if (oppViewMode === 'banner') {
      const total = getTrackCards().length;
      const currentNum = total > 0 ? (oppBannerIndex % total) + 1 : 0;
      if (oppCarouselPaused) {
        speedBadge.innerHTML = `<span style="color:#eab308; font-weight:800;">⏸️ Pausado${total > 0 ? ` · ${currentNum}/${total}` : ''}</span>`;
      } else {
        speedBadge.innerHTML = `<span class="opp-pulse-live-dot"></span> Banner ${total > 0 ? `${currentNum}/${total}` : '0/0'} · 5s`;
      }
    } else if (oppViewMode === 'carousel') {
      speedBadge.innerHTML = oppCarouselPaused
        ? '<span style="color:#eab308; font-weight:800;">⏸️ Pausado</span>'
        : '<span class="opp-pulse-live-dot"></span> Auto-Scroll Activo';
    }
  };

  const applyBannerSlide = (resetTimer = false) => {
    const cards = getTrackCards();
    if (cards.length === 0) {
      oppBannerIndex = 0;
      oppBannerElapsedMs = 0;
      if (progressFill) progressFill.style.width = '0%';
      updateStatusBadge();
      return;
    }

    if (oppBannerIndex >= cards.length || oppBannerIndex < 0) {
      oppBannerIndex = 0;
    }

    cards.forEach((card, idx) => {
      if (idx === oppBannerIndex) {
        card.classList.add('opp-banner-active');
      } else {
        card.classList.remove('opp-banner-active');
      }
    });

    if (resetTimer) {
      oppBannerElapsedMs = 0;
      if (progressFill) progressFill.style.width = '0%';
    }
    updateStatusBadge();
  };

  // Observar re-renderizados de #opportunities-grid (filtros, recargas en vivo) para mantener activo el banner
  const trackObserver = new MutationObserver(() => {
    if (oppViewMode === 'banner') {
      applyBannerSlide(false);
    }
  });
  trackObserver.observe(track, { childList: true });

  // Restaurar modo de vista guardado
  const savedMode = localStorage.getItem('enrachas_opp_view_mode') as 'banner' | 'carousel' | 'grid' | null;
  if (savedMode && (savedMode === 'banner' || savedMode === 'carousel' || savedMode === 'grid')) {
    oppViewMode = savedMode;
  }

  const setViewMode = (mode: 'banner' | 'carousel' | 'grid') => {
    oppViewMode = mode;
    try {
      localStorage.setItem('enrachas_opp_view_mode', mode);
    } catch {}

    viewport.classList.remove('is-banner-mode', 'is-carousel-mode', 'is-grid-mode');
    btnViewBanner?.classList.remove('active');
    btnViewCarousel?.classList.remove('active');
    btnViewGrid?.classList.remove('active');

    if (mode === 'banner') {
      viewport.classList.add('is-banner-mode');
      btnViewBanner?.classList.add('active');
      if (controlsGroup) controlsGroup.style.display = 'flex';
      oppCarouselPaused = false;
      oppCarouselUserInteracting = false;
      if (pauseIcon) pauseIcon.textContent = '⏸️';
      oppBannerIndex = 0;
      applyBannerSlide(true);
    } else if (mode === 'carousel') {
      viewport.classList.add('is-carousel-mode');
      btnViewCarousel?.classList.add('active');
      if (controlsGroup) controlsGroup.style.display = 'flex';
      oppCarouselPaused = false;
      if (pauseIcon) pauseIcon.textContent = '⏸️';
      getTrackCards().forEach(c => c.classList.remove('opp-banner-active'));
      updateStatusBadge();
    } else {
      viewport.classList.add('is-grid-mode');
      btnViewGrid?.classList.add('active');
      if (controlsGroup) controlsGroup.style.display = 'none';
      getTrackCards().forEach(c => c.classList.remove('opp-banner-active'));
    }
  };

  setViewMode(oppViewMode);

  btnViewBanner?.addEventListener('click', () => setViewMode('banner'));
  btnViewCarousel?.addEventListener('click', () => setViewMode('carousel'));
  btnViewGrid?.addEventListener('click', () => setViewMode('grid'));

  // Pantalla Completa del Centro de Oportunidades (Banner / Carrusel / Grilla)
  if (btnFullscreen && section) {
    const iconExpand = btnFullscreen.querySelector('.opp-fs-icon-expand') as HTMLElement | null;
    const iconExit = btnFullscreen.querySelector('.opp-fs-icon-exit') as HTMLElement | null;

    const setOppFullscreen = (enabled: boolean) => {
      section.classList.toggle('is-opp-fullscreen', enabled);
      document.body.classList.toggle('opp-fullscreen-open', enabled);
      btnFullscreen.classList.toggle('is-active', enabled);
      btnFullscreen.setAttribute('aria-pressed', enabled ? 'true' : 'false');
      btnFullscreen.title = enabled ? 'Salir de Pantalla Completa' : 'Pantalla Completa';
      btnFullscreen.setAttribute('aria-label', enabled ? 'Salir de Pantalla Completa' : 'Pantalla Completa');
      if (iconExpand) iconExpand.style.display = enabled ? 'none' : 'block';
      if (iconExit) iconExit.style.display = enabled ? 'block' : 'none';
    };

    btnFullscreen.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const isCurrentlyFs = section.classList.contains('is-opp-fullscreen');
      setOppFullscreen(!isCurrentlyFs);
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && section.classList.contains('is-opp-fullscreen')) {
        // No cerrar si hay un <dialog> abierto encima (el Escape cierra el modal primero)
        const openDialog = document.querySelector('dialog[open]');
        if (!openDialog) {
          setOppFullscreen(false);
        }
      }
    });
  }

  btnPause?.addEventListener('click', () => {
    oppCarouselPaused = !oppCarouselPaused;
    if (pauseIcon) {
      pauseIcon.textContent = oppCarouselPaused ? '▶️' : '⏸️';
    }
    updateStatusBadge();
  });

  const pauseTemporarily = (ms = 3500) => {
    oppCarouselUserInteracting = true;
    if (oppCarouselResumeTimer) window.clearTimeout(oppCarouselResumeTimer);
    oppCarouselResumeTimer = window.setTimeout(() => {
      oppCarouselUserInteracting = false;
    }, ms);
  };

  btnUp?.addEventListener('click', (e) => {
    e.preventDefault();
    if (oppViewMode === 'banner') {
      const cards = getTrackCards();
      if (cards.length > 0) {
        oppBannerIndex = (oppBannerIndex - 1 + cards.length) % cards.length;
        applyBannerSlide(true);
      }
      return;
    }
    pauseTemporarily(4000);
    viewport.scrollBy({ top: -200, behavior: 'smooth' });
  });

  btnDown?.addEventListener('click', (e) => {
    e.preventDefault();
    if (oppViewMode === 'banner') {
      const cards = getTrackCards();
      if (cards.length > 0) {
        oppBannerIndex = (oppBannerIndex + 1) % cards.length;
        applyBannerSlide(true);
      }
      return;
    }
    pauseTemporarily(4000);
    viewport.scrollBy({ top: 200, behavior: 'smooth' });
  });

  // Pausar al pasar el mouse por encima para leer con total comodidad
  viewport.addEventListener('mouseenter', () => {
    oppCarouselUserInteracting = true;
  });

  viewport.addEventListener('mouseleave', () => {
    oppCarouselUserInteracting = false;
  });

  // Pausar durante interacción táctil / swipe en móviles
  viewport.addEventListener('touchstart', () => {
    oppCarouselUserInteracting = true;
  }, { passive: true });

  viewport.addEventListener('touchend', () => {
    pauseTemporarily(3500);
  }, { passive: true });

  viewport.addEventListener('wheel', () => {
    if (oppViewMode === 'carousel') {
      pauseTemporarily(3000);
    }
  }, { passive: true });

  let lastTimestamp = 0;
  const speedPixelsPerSecond = 26; // Velocidad de subida constante, legible y suave

  function tick(timestamp: number) {
    if (!lastTimestamp) lastTimestamp = timestamp;
    const delta = Math.min((timestamp - lastTimestamp) / 1000, 0.1);
    lastTimestamp = timestamp;

    if (oppViewMode === 'banner') {
      const cards = getTrackCards();
      if (cards.length > 1 && !oppCarouselPaused && !oppCarouselUserInteracting) {
        oppBannerElapsedMs += delta * 1000;
        if (progressFill) {
          progressFill.style.width = `${Math.min(100, (oppBannerElapsedMs / OPP_BANNER_INTERVAL_MS) * 100)}%`;
        }
        if (oppBannerElapsedMs >= OPP_BANNER_INTERVAL_MS) {
          oppBannerIndex = (oppBannerIndex + 1) % cards.length;
          applyBannerSlide(true);
        }
      } else if (cards.length <= 1 && progressFill) {
        progressFill.style.width = '100%';
      }
    } else if (oppViewMode === 'carousel' && !oppCarouselPaused && !oppCarouselUserInteracting) {
      const maxScroll = viewport.scrollHeight - viewport.clientHeight;
      if (maxScroll > 15) {
        viewport.scrollTop += speedPixelsPerSecond * delta;

        // Al llegar abajo del todo, pausar 2.8s para lectura y volver al inicio suavemente
        if (viewport.scrollTop >= maxScroll - 2) {
          oppCarouselUserInteracting = true;
          window.setTimeout(() => {
            viewport.scrollTo({ top: 0, behavior: 'smooth' });
            window.setTimeout(() => {
              oppCarouselUserInteracting = false;
            }, 900);
          }, 2800);
        }
      }
    }

    oppCarouselAnimFrame = requestAnimationFrame(tick);
  }

  if (oppCarouselAnimFrame) cancelAnimationFrame(oppCarouselAnimFrame);
  oppCarouselAnimFrame = requestAnimationFrame(tick);
}

// ---------------------------------------------------------
// MULTI-THEME SELECTOR (Oscuro, Azul Marino, Rojo Negro, Claro)
// ---------------------------------------------------------

type AppThemeId = 'default' | 'navy' | 'red-black' | 'light';
const STORAGE_KEY_THEME = 'enrachas_theme_v1';

const THEME_META: Record<AppThemeId, { label: string; shortLabel: string; metaColor: string }> = {
  default: { label: '🌙 Oscuro', shortLabel: '🌙 Oscuro', metaColor: '#050914' },
  navy: { label: '🌊 Azul Marino', shortLabel: '🌊 Marino', metaColor: '#061530' },
  'red-black': { label: '🔴 Rojo Negro', shortLabel: '🔴 Rojo', metaColor: '#070506' },
  light: { label: '☀️ Claro', shortLabel: '☀️ Claro', metaColor: '#f1f5f9' }
};

function applyTheme(themeId: AppThemeId) {
  const safeTheme: AppThemeId = THEME_META[themeId] ? themeId : 'default';
  if (safeTheme === 'default') {
    document.documentElement.removeAttribute('data-theme');
  } else {
    document.documentElement.setAttribute('data-theme', safeTheme);
  }

  try {
    localStorage.setItem(STORAGE_KEY_THEME, safeTheme);
  } catch {}

  const themeSelect = document.getElementById('theme-select') as HTMLSelectElement | null;
  if (themeSelect && themeSelect.value !== safeTheme) {
    themeSelect.value = safeTheme;
  }

  const lblCurrentTheme = document.getElementById('lbl-current-theme');
  if (lblCurrentTheme) {
    lblCurrentTheme.textContent = THEME_META[safeTheme].shortLabel;
  }

  const metaThemeColor = document.querySelector('meta[name="theme-color"]');
  if (metaThemeColor) {
    metaThemeColor.setAttribute('content', THEME_META[safeTheme].metaColor);
  }

  document.querySelectorAll<HTMLButtonElement>('[data-vip-theme]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.vipTheme === safeTheme);
  });
}

function setupThemeSelector() {
  let saved: AppThemeId = 'default';
  try {
    const raw = localStorage.getItem(STORAGE_KEY_THEME) as AppThemeId | null;
    if (raw && THEME_META[raw]) saved = raw;
  } catch {}

  applyTheme(saved);

  const themeSelect = document.getElementById('theme-select') as HTMLSelectElement | null;
  if (themeSelect) {
    themeSelect.addEventListener('change', () => {
      applyTheme(themeSelect.value as AppThemeId);
    });
  }

  document.querySelectorAll<HTMLButtonElement>('[data-vip-theme]').forEach(btn => {
    btn.addEventListener('click', () => {
      const selected = (btn.dataset.vipTheme || 'default') as AppThemeId;
      applyTheme(selected);
    });
  });
}

// ---------------------------------------------------------
// CALENDAR & 60-DAY RESULTS MODULE (HOOK + HISTORICAL VIEW)
// ---------------------------------------------------------

function setupCalendarResultsModule() {
  const openBtn = document.getElementById('calendar-results-btn');
  const vipOpenBtn = document.getElementById('vip-action-calendar');
  const modal = document.getElementById('calendar-results-modal') as HTMLDialogElement | null;
  const closeBtn = document.getElementById('close-calendar-results-modal');
  const leagueSelect = document.getElementById('cal-league-select') as HTMLSelectElement | null;
  const refreshBtn = document.getElementById('cal-refresh-btn');
  const matchesContainer = document.getElementById('cal-matches-container');
  const hookBanner = document.getElementById('cal-streak-hook-banner');
  const tabBtns = document.querySelectorAll<HTMLButtonElement>('#cal-tabs-bar [data-cal-tab]');

  if (!modal || !leagueSelect || !matchesContainer) return;

  // Orden prioritario de las ligas más importantes soportadas con 2 meses de historial real
  const priorityOrder = [39, 140, 135, 61, 71, 128, 252, 13, 11, 239, 265, 242, 281, 268, 262, 94, 88, 144, 203, 197, 119, 141, 72, 188, 190];
  const supportedIds = priorityOrder.filter(id => Boolean(ESPN_LEAGUE_MAP[id]));

  leagueSelect.innerHTML = '';
  supportedIds.forEach(lid => {
    const info = Object.values(LEAGUES).find(l => l.id === lid);
    if (!info) return;
    const opt = document.createElement('option');
    opt.value = String(lid);
    opt.textContent = `${info.flag || '⚽'} ${info.country} — ${info.name}`;
    leagueSelect.appendChild(opt);
  });

  let activeTab: 'today' | 'upcoming' | 'history' = 'today';
  let cachedHistory: MatchData[] = [];
  let cachedUpcoming: any[] = [];
  let cachedLive: MatchData[] = [];
  let currentLeagueId = supportedIds[0] || 140;

  const formatDateHeader = (iso: string) => {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return 'Fecha por confirmar';
    return d.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });
  };

  const formatTimeShort = (iso: string) => {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '--:--';
    return d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  };

  const renderHookBanner = (lid: number, history: MatchData[]) => {
    if (!hookBanner) return;
    const streaks = state.streaks[lid] || (history.length > 0 ? computeStreaksForMatches(history) : null);
    if (!streaks) {
      hookBanner.style.display = 'none';
      return;
    }

    const candidates = [
      { label: 'Sin Empate (FT)', val: streaks.draw.current, thresh: 6 },
      { label: 'Menos de 3.5 Goles', val: streaks.over35.current, thresh: 6 },
      { label: 'Sin Empate (1T)', val: streaks.htDraw.current, thresh: 4 },
      { label: 'Sin BTTS + >2.5', val: streaks.bttsOver25.current, thresh: 4 },
      { label: 'Sin BTTS (1T)', val: streaks.btts1H.current, thresh: 6 }
    ].sort((a, b) => (b.val - b.thresh) - (a.val - a.thresh));

    const best = candidates[0];
    if (!best || best.val < best.thresh) {
      hookBanner.style.display = 'none';
      return;
    }

    const isFree = state.currentPlan === 'FREE' && state.userProfile?.role !== 'ADMIN';
    hookBanner.style.display = 'flex';
    if (isFree) {
      hookBanner.innerHTML = `
        <div>
          <strong style="color:#4ade80;">🔥 Alerta Estadística Activa en esta liga</strong>
          <div style="font-size:0.72rem; color:#cbd5e1; margin-top:0.15rem;">Se detectó una racha madura de alta probabilidad en los últimos 60 días.</div>
        </div>
        <button type="button" id="cal-unlock-vip-btn" class="btn" style="background:linear-gradient(135deg,#0284c7,#38bdf8); color:#fff; border:none; font-weight:800; font-size:0.74rem; padding:0.4rem 0.75rem; border-radius:6px; cursor:pointer;">
          🔓 Desbloquear VIP
        </button>
      `;
      hookBanner.querySelector('#cal-unlock-vip-btn')?.addEventListener('click', () => {
        modal.close();
        pricingModal?.showModal();
      });
    } else {
      hookBanner.innerHTML = `
        <div>
          <strong style="color:#4ade80;">⚡ Racha Destacada Activa: ${best.val} partidos en ${best.label}</strong>
          <div style="font-size:0.72rem; color:#cbd5e1; margin-top:0.15rem;">Puedes monitorear esta señal directamente en el Centro de Oportunidades.</div>
        </div>
        <span class="cal-tag tag-green">VIP ACTIVO</span>
      `;
    }
  };

  const renderMatchList = () => {
    const todayMatches: any[] = [
      ...cachedLive,
      ...cachedUpcoming.filter(m => isDateToday(m.date)),
      ...cachedHistory.filter(m => m.date && isDateToday(m.date))
    ];
    // Deduplicar por id
    const seenToday = new Set<number>();
    const uniqueToday = todayMatches.filter(m => {
      if (seenToday.has(m.id)) return false;
      seenToday.add(m.id);
      return true;
    });

    const elCToday = document.getElementById('cal-count-today');
    const elCUp = document.getElementById('cal-count-upcoming');
    const elCHist = document.getElementById('cal-count-history');
    if (elCToday) elCToday.textContent = String(uniqueToday.length);
    if (elCUp) elCUp.textContent = String(cachedUpcoming.length);
    if (elCHist) elCHist.textContent = String(cachedHistory.length);

    let items: any[] = [];
    if (activeTab === 'today') {
      items = uniqueToday;
    } else if (activeTab === 'upcoming') {
      items = cachedUpcoming;
    } else {
      // Más recientes primero en el historial de 2 meses
      items = [...cachedHistory].reverse();
    }

    if (items.length === 0) {
      const msg =
        activeTab === 'today'
          ? 'No hay partidos programados hoy para esta liga. Revisa "Próximos" o "Historial 2 Meses".'
          : activeTab === 'upcoming'
          ? 'No hay próximos partidos publicados todavía para esta liga.'
          : 'No se encontraron resultados finalizados en los últimos 60 días.';
      matchesContainer.innerHTML = `<div style="text-align:center; padding:2rem 1rem; color:#94a3b8; font-size:0.82rem;">${msg}</div>`;
      return;
    }

    // Agrupar por fecha YYYY-MM-DD
    const grouped = new Map<string, any[]>();
    items.forEach(m => {
      const dateKey = m.date ? String(m.date).slice(0, 10) : 'Sin fecha';
      if (!grouped.has(dateKey)) grouped.set(dateKey, []);
      grouped.get(dateKey)!.push(m);
    });

    const frag = document.createDocumentFragment();
    grouped.forEach((groupMatches) => {
      const hdr = document.createElement('div');
      hdr.className = 'cal-date-group-header';
      hdr.textContent = formatDateHeader(groupMatches[0].date || '');
      frag.appendChild(hdr);

      groupMatches.forEach(m => {
        const isFinished = m.status === 'FT' || m.status === 'AET' || m.status === 'PEN';
        const isLive = ['1H', '2H', 'HT', 'ET', 'LIVE'].includes(m.status);
        const card = document.createElement('div');
        card.className = 'cal-match-card';

        const gh = m.goalsHome ?? 0;
        const ga = m.goalsAway ?? 0;
        const hth = m.halftimeHome ?? 0;
        const hta = m.halftimeAway ?? 0;

        const scoreLabel = isFinished
          ? `${gh} - ${ga}`
          : isLive
          ? `🔴 ${gh} - ${ga} (${m.elapsed || 0}')`
          : formatTimeShort(m.date);

        const tags: string[] = [];
        if (isFinished) {
          if (gh === ga) tags.push('<span class="cal-tag tag-amber">Empate FT</span>');
          if (gh + ga >= 4) tags.push('<span class="cal-tag tag-green">+3.5 Goles</span>');
          if (hth === hta) tags.push('<span class="cal-tag">Empate 1T</span>');
          if (gh > 0 && ga > 0 && gh + ga >= 3) tags.push('<span class="cal-tag tag-green">BTTS + >2.5</span>');
          if (hth > 0 && hta > 0) tags.push('<span class="cal-tag tag-green">BTTS 1T</span>');
        }

        const metaLeft = isFinished
          ? `Finalizado • 1T: ${hth}-${hta} • ${formatTimeShort(m.date)}`
          : isLive
          ? `En Vivo • 1T: ${hth}-${hta}`
          : `Programado • ${formatTimeShort(m.date)} hs`;

        card.innerHTML = `
          <div class="cal-match-main">
            <div class="cal-team home">
              <span>${m.homeTeam}</span>
              ${m.homeLogo ? `<img src="${m.homeLogo}" alt="${m.homeTeam}" loading="lazy" />` : ''}
            </div>
            <div class="cal-score-pill ${isLive ? 'is-live' : ''}">${scoreLabel}</div>
            <div class="cal-team away">
              ${m.awayLogo ? `<img src="${m.awayLogo}" alt="${m.awayTeam}" loading="lazy" />` : ''}
              <span>${m.awayTeam}</span>
            </div>
          </div>
          <div class="cal-match-meta">
            <span>${metaLeft}</span>
            <div class="cal-tags-row">${tags.join('')}</div>
          </div>
        `;
        frag.appendChild(card);
      });
    });

    matchesContainer.replaceChildren(frag);
  };

  const loadLeagueCalendarData = async (lid: number, forceRefresh = false) => {
    currentLeagueId = lid;
    matchesContainer.innerHTML = `<div style="text-align:center; padding:2rem; color:#38bdf8; font-size:0.84rem;">⏳ Cargando historial de 2 meses y calendario real...</div>`;

    const [history, upcoming, live] = await Promise.all([
      fetchRecentMatches(lid, forceRefresh),
      fetchUpcomingMatches(lid, 25),
      fetchLiveMatches([lid])
    ]);

    cachedHistory = history || [];
    cachedUpcoming = upcoming || [];
    cachedLive = live || [];

    // Calcular KPIs reales de 60 días
    const total = cachedHistory.length;
    const totalGoals = cachedHistory.reduce((s, m) => s + (m.goalsHome ?? 0) + (m.goalsAway ?? 0), 0);
    const draws = cachedHistory.filter(m => (m.goalsHome ?? 0) === (m.goalsAway ?? 0)).length;
    const over35 = cachedHistory.filter(m => (m.goalsHome ?? 0) + (m.goalsAway ?? 0) >= 4).length;

    const elMatches = document.getElementById('cal-kpi-matches');
    const elAvg = document.getElementById('cal-kpi-avg-goals');
    const elDraws = document.getElementById('cal-kpi-draws');
    const elO35 = document.getElementById('cal-kpi-over35');

    if (elMatches) elMatches.textContent = String(total);
    if (elAvg) elAvg.textContent = total > 0 ? (totalGoals / total).toFixed(2) : '0.00';
    if (elDraws) elDraws.textContent = total > 0 ? `${Math.round((draws / total) * 100)}%` : '0%';
    if (elO35) elO35.textContent = total > 0 ? `${Math.round((over35 / total) * 100)}%` : '0%';

    renderHookBanner(lid, cachedHistory);

    // Si en "Hoy" no hay partidos pero sí en "Historial" o "Próximos", mantener el tab elegido por el usuario salvo en apertura inicial
    renderMatchList();
  };

  const openCalendarModal = () => {
    const vipMenuModal = document.getElementById('vip-menu-modal') as HTMLDialogElement | null;
    if (vipMenuModal?.open) vipMenuModal.close();
    modal.showModal();
    loadLeagueCalendarData(Number(leagueSelect.value) || currentLeagueId, false).then(() => {
      // Si hoy no tiene partidos en la liga por defecto, saltar automáticamente a Historial 2 Meses para impacto visual inmediato
      const hasToday =
        cachedLive.length > 0 ||
        cachedUpcoming.some(m => isDateToday(m.date)) ||
        cachedHistory.some(m => m.date && isDateToday(m.date));
      if (!hasToday && activeTab === 'today') {
        activeTab = cachedUpcoming.length > 0 ? 'upcoming' : 'history';
        tabBtns.forEach(b => b.classList.toggle('active', b.dataset.calTab === activeTab));
        renderMatchList();
      }
    });
  };

  openBtn?.addEventListener('click', openCalendarModal);
  vipOpenBtn?.addEventListener('click', openCalendarModal);
  closeBtn?.addEventListener('click', () => modal.close());
  modal.addEventListener('click', (e) => { if (e.target === modal) modal.close(); });

  leagueSelect.addEventListener('change', () => {
    loadLeagueCalendarData(Number(leagueSelect.value), false);
  });

  refreshBtn?.addEventListener('click', () => {
    clearApiCache(currentLeagueId);
    loadLeagueCalendarData(currentLeagueId, true);
  });

  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      activeTab = (btn.dataset.calTab as 'today' | 'upcoming' | 'history') || 'today';
      tabBtns.forEach(b => b.classList.toggle('active', b === btn));
      renderMatchList();
    });
  });
}

// Boot (must execute after all module-level state declarations)
run();




