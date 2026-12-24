/**
 * srs.js — Spaced Repetition + progress tracking for "Соловейко" (Ukrainian lessons)
 *
 * Plain browser ES module. Zero external dependencies.
 * Talk to localStorage with safety: corrupt JSON, disabled storage, or quota
 * errors never throw out to the caller; you always get a usable state back.
 *
 * Public API
 * ----------
 *  Constants:  STORAGE_KEY, DEFAULT_SETTINGS, BADGES, LEVELS
 *  Persistence: loadState(), saveState(state)
 *  Levels:     getLevelInfo(xp)
 *  Scheduling: sm2Review(cardState, quality), isCardDue(), getDueCards(), getMasteredCount()
 *  Study:      recordStudyAction(state, { cardId, quality, xpGain, correct })
 *  Streak:     getWeeklyHeatmap(state, weeks)
 *  Grading:    normalizeText(), levenshtein(), gradeTranslation()
 *  Import/Export: parseAnkiDelimited(), exportDeckAsTsv()
 *  LLM:        buildLlmVerificationPrompt()
 */

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** localStorage key holding the whole learner state. */
export const STORAGE_KEY = 'soloveiko_state_v1';

/** Default, user-editable settings. */
export const DEFAULT_SETTINGS = {
  dailyGoal: 15,
  showTranslit: true,
  showHints: true,
  defaultDirection: 'it-uk',
  theme: 'light',
  llmBaseUrl: 'https://api.mistral.ai/v1',
  llmModel: 'mistral-small-latest',
  llmApiKey: '',
};

/** Day length in ms used for streak / daily-goal bookkeeping. */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Achievement badges. `check(state)` receives the full state object and
 * returns true once the badge should be unlocked. Badges are only ever
 * added (never removed) by recordStudyAction().
 */
export const BADGES = [
  {
    id: 'first-step',
    icon: '🌱',
    title: 'Перший крок',
    desc: 'Ripeti la tua prima carta.',
    check(state) {
      return (state.totalReviewed || 0) >= 1;
    },
  },
  {
    id: 'daily-goal',
    icon: '🌻',
    title: 'Sole di oggi',
    desc: 'Raggiungi il tuo obiettivo giornaliero.',
    check(state) {
      const goal = (state.settings && state.settings.dailyGoal) || DEFAULT_SETTINGS.dailyGoal;
      return (state.todayCount || 0) >= goal;
    },
  },
  {
    id: 'streak-3',
    icon: '🕊️',
    title: 'Tre giorni di fila',
    desc: 'Studia per 3 giorni consecutivi.',
    check(state) {
      return (state.streak || 0) >= 3;
    },
  },
  {
    id: 'streak-7',
    icon: '🦉',
    title: 'Una settimana insieme',
    desc: 'Studia per 7 giorni consecutivi.',
    check(state) {
      return (state.streak || 0) >= 7;
    },
  },
  {
    id: 'hundred-cards',
    icon: '📚',
    title: 'Cento parole',
    desc: 'Ripeti 100 carte in totale.',
    check(state) {
      return (state.totalReviewed || 0) >= 100;
    },
  },
  {
    id: 'xp-500',
    icon: '🟨',
    title: 'Scintilla d\'ambra',
    desc: 'Accumula 500 XP.',
    check(state) {
      return (state.xp || 0) >= 500;
    },
  },
  {
    id: 'creator',
    icon: '✍️',
    title: 'Artigiano di parole',
    desc: 'Crea la tua prima carta personalizzata.',
    check(state) {
      return Array.isArray(state.customCards) && state.customCards.length >= 1;
    },
  },
  {
    id: 'accuracy',
    icon: '🎯',
    title: 'Occhio di falco',
    desc: 'Raggiungi almeno l\'80% di risposte corrette su 50 ripetizioni.',
    check(state) {
      const reviewed = state.totalReviewed || 0;
      const correct = state.totalCorrect || 0;
      return reviewed >= 50 && correct / reviewed >= 0.8;
    },
  },
];

/**
 * Level thresholds (minimum XP to enter the level) with cozy Ukrainian titles.
 * Exported for reference; use getLevelInfo() for display data.
 */
export const LEVELS = [
  { level: 1, xp: 0, title: 'Seedling' }, // Паросток
  { level: 2, xp: 100, title: 'Sunflower' }, // Соняшник
  { level: 3, xp: 300, title: 'Swallow' }, // Ластівка
  { level: 4, xp: 600, title: 'Nightingale' }, // Соловейко
  { level: 5, xp: 1000, title: 'Amber Scholar' }, // Бурштиновий учень
  { level: 6, xp: 1600, title: 'Kyiv Explorer' }, // Мандрівник Києва
  { level: 7, xp: 2400, title: 'Carpathian Sage' }, // Карпатський мудрець
  { level: 8, xp: 3600, title: 'Master' }, // Майстер
];

// ---------------------------------------------------------------------------
// State: creation, loading, saving, normalization
// ---------------------------------------------------------------------------

/** Create a brand-new state object matching the canonical shape. */
function createDefaultState() {
  return {
    cards: {},
    xp: 0,
    streak: 0,
    lastStudyDate: null,
    todayCount: 0,
    todayDate: null,
    totalReviewed: 0,
    totalCorrect: 0,
    customCards: [],
    settings: { ...DEFAULT_SETTINGS },
    unlockedBadges: [],
    history: {},
  };
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Merge an arbitrary (possibly partial / corrupt) value into a valid state,
 * filling missing fields with defaults and coercing bad types.
 */
function normalizeState(raw) {
  const base = createDefaultState();
  if (!isPlainObject(raw)) return base;

  const state = { ...base };

  state.cards = isPlainObject(raw.cards) ? raw.cards : {};
  state.customCards = Array.isArray(raw.customCards) ? raw.customCards.filter(isPlainObject) : [];
  state.settings = { ...DEFAULT_SETTINGS, ...(isPlainObject(raw.settings) ? raw.settings : {}) };
  state.unlockedBadges = Array.isArray(raw.unlockedBadges)
    ? Array.from(new Set(raw.unlockedBadges.filter((id) => typeof id === 'string')))
    : [];

  state.xp = toNonNegativeInt(raw.xp);
  state.streak = toNonNegativeInt(raw.streak);
  state.todayCount = toNonNegativeInt(raw.todayCount);
  state.totalReviewed = toNonNegativeInt(raw.totalReviewed);
  state.totalCorrect = toNonNegativeInt(raw.totalCorrect);
  state.lastStudyDate = typeof raw.lastStudyDate === 'string' ? raw.lastStudyDate : null;
  state.todayDate = typeof raw.todayDate === 'string' ? raw.todayDate : null;

  // Daily review history: { 'YYYY-MM-DD': count }.
  if (isPlainObject(raw.history)) {
    const history = {};
    for (const [key, value] of Object.entries(raw.history)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(key)) history[key] = toNonNegativeInt(value);
    }
    state.history = history;
  } else if (state.todayDate) {
    // Seed from legacy todayCount so the heatmap isn't empty after an upgrade.
    state.history = { [state.todayDate]: state.todayCount };
  }

  // Guard against impossible counters.
  if (state.totalCorrect > state.totalReviewed) state.totalCorrect = state.totalReviewed;

  return state;
}

function toNonNegativeInt(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** Get localStorage if it is actually usable, else null. */
function getStorage() {
  try {
    if (typeof localStorage === 'undefined' || localStorage === null) return null;
    // Probe: some browsers throw on access in private/blocked contexts.
    const probe = '__soloveiko_probe__';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return localStorage;
  } catch {
    return null;
  }
}

/**
 * Load state from localStorage.
 * Always returns a valid, fully-populated state object — default state is
 * returned if storage is unavailable, empty, or contains corrupt JSON.
 */
export function loadState() {
  const storage = getStorage();
  if (!storage) return createDefaultState();

  let parsed;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultState();
    parsed = JSON.parse(raw);
  } catch {
    // Corrupted JSON — don't discard silently into the void; start fresh.
    return createDefaultState();
  }
  return normalizeState(parsed);
}

/**
 * Persist state to localStorage.
 * Returns true on success, false if storage is unavailable or the write
 * fails (e.g. quota exceeded). Never throws.
 */
export function saveState(state) {
  const storage = getStorage();
  if (!storage) return false;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(normalizeState(state)));
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Levels
// ---------------------------------------------------------------------------

/**
 * Compute level info for a given XP amount.
 * @param {number} xp
 * @returns {{ level:number, title:string, currentXp:number, nextLevelXp:number|null,
 *             progressPct:number }}
 *   currentXp    — XP earned inside the current level
 *   nextLevelXp  — XP needed to reach the next level (span of the current level);
 *                  null at max level
 *   progressPct  — 0..100 progress through the current level
 */
export function getLevelInfo(xp) {
  const safeXp = Number.isFinite(Number(xp)) ? Math.max(0, Math.floor(Number(xp))) : 0;

  let idx = 0;
  for (let i = 0; i < LEVELS.length; i++) {
    if (safeXp >= LEVELS[i].xp) idx = i;
  }
  const current = LEVELS[idx];
  const next = LEVELS[idx + 1] || null;

  const currentXp = safeXp - current.xp;
  const span = next ? next.xp - current.xp : 0;
  const progressPct = next ? Math.min(100, Math.round((currentXp / span) * 100)) : 100;

  return {
    level: current.level,
    title: current.title,
    currentXp,
    nextLevelXp: next ? span : null,
    progressPct,
  };
}

// ---------------------------------------------------------------------------
// SM-2 scheduling (adapted to a 4-button quality scale)
// ---------------------------------------------------------------------------

/** Default scheduling state for a card that has never been reviewed. */
function freshCardState(now = Date.now()) {
  return { interval: 0, ease: 2.5, reps: 0, lapses: 0, due: now, lastReviewed: null };
}

/**
 * Apply an SM-2 review to a card's scheduling state.
 *
 * @param {object|null} cardState  existing {interval, ease, reps, lapses, due, lastReviewed}
 * @param {number} quality         1 = Again, 2 = Hard, 3 = Good, 4 = Easy
 * @returns {{interval:number, ease:number, reps:number, lapses:number,
 *            due:number, lastReviewed:number}}  updated state
 *
 * Intervals are expressed in days. "Again" reschedules in 10 minutes.
 */
export function sm2Review(cardState, quality) {
  const now = Date.now();
  const prev = isPlainObject(cardState) ? cardState : {};

  let interval = Number.isFinite(prev.interval) ? Math.max(0, prev.interval) : 0;
  let ease = Number.isFinite(prev.ease) ? Math.max(1.3, prev.ease) : 2.5;
  let reps = Number.isFinite(prev.reps) ? Math.max(0, Math.floor(prev.reps)) : 0;
  let lapses = Number.isFinite(prev.lapses) ? Math.max(0, Math.floor(prev.lapses)) : 0;

  const q = Math.min(4, Math.max(1, Math.round(Number(quality) || 1)));

  if (q === 1) {
    // Again: lapse — reset progress, show again soon.
    lapses += 1;
    reps = 0;
    ease = Math.max(1.3, ease - 0.2);
    interval = 0; // represent sub-day review via due timestamp below
    return {
      interval,
      ease: round2(ease),
      reps,
      lapses,
      due: now + 10 * 60 * 1000, // 10 minutes
      lastReviewed: now,
    };
  }

  // Adjust ease. Good is neutral, Easy rewards, Hard penalises.
  const easeDelta = { 2: -0.15, 3: 0, 4: 0.15 }[q] || 0;
  ease = Math.max(1.3, ease + easeDelta);

  if (reps === 0) {
    interval = q === 2 ? 1 : q === 3 ? 1 : 4; // first successful review
  } else if (reps === 1) {
    interval = q === 2 ? 3 : q === 3 ? 6 : 10;
  } else {
    const factor = q === 2 ? 1.2 : q === 3 ? ease : ease * 1.3;
    interval = Math.max(1, Math.round((interval || 1) * factor));
  }

  reps += 1;

  return {
    interval,
    ease: round2(ease),
    reps,
    lapses,
    due: now + interval * DAY_MS,
    lastReviewed: now,
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

// ---------------------------------------------------------------------------
// Due / mastery queries
// ---------------------------------------------------------------------------

/**
 * @param {object} cardState
 * @param {number} [now=Date.now()]
 * @returns {boolean} true if the card is due for review now.
 */
export function isCardDue(cardState, now = Date.now()) {
  if (!isPlainObject(cardState)) return true;
  const due = Number(cardState.due);
  if (!Number.isFinite(due)) return true;
  return due <= now;
}

/**
 * Filter a deck for cards that are due.
 *
 * A "deck" is an array of card objects. Each card needs at least an `id`.
 * Card metadata may live on the card itself (`card.category`) or on its
 * scheduling record (`state.cards[card.id].category`); the former wins.
 *
 * @param {Array<object>} deck
 * @param {object} state              full learner state (may contain `cards` map)
 * @param {string} [category='all']
 * @returns {Array<object>} due cards (original card objects), most-overdue first
 */
export function getDueCards(deck, state, category = 'all') {
  if (!Array.isArray(deck)) return [];
  const now = Date.now();
  const cards = (state && isPlainObject(state.cards)) ? state.cards : {};

  const due = [];
  for (const card of deck) {
    if (!isPlainObject(card) || card.id == null) continue;
    const cardState = cards[card.id];

    if (category !== 'all') {
      const cardCat = card.category ?? (cardState && cardState.category);
      if (cardCat !== category) continue;
    }

    if (isCardDue(cardState, now)) {
      const sortKey = cardState && Number.isFinite(Number(cardState.due))
        ? Number(cardState.due)
        : 0;
      due.push({ card, sortKey });
    }
  }

  due.sort((a, b) => a.sortKey - b.sortKey);
  return due.map((entry) => entry.card);
}

/**
 * Count cards considered mastered: reviewed at least twice and scheduled
 * at least 21 days out.
 *
 * @param {Array<object>} deck
 * @param {object} state
 * @returns {number}
 */
export function getMasteredCount(deck, state) {
  if (!Array.isArray(deck)) return 0;
  const cards = (state && isPlainObject(state.cards)) ? state.cards : {};
  let count = 0;
  for (const card of deck) {
    if (!isPlainObject(card) || card.id == null) continue;
    const cs = cards[card.id];
    if (!isPlainObject(cs)) continue;
    if ((cs.reps || 0) >= 2 && (cs.interval || 0) >= 21) count += 1;
  }
  return count;
}

// ---------------------------------------------------------------------------
// Study recording
// ---------------------------------------------------------------------------

/** Local calendar date as YYYY-MM-DD. */
function todayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function dateKeyToDayIndex(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key || '');
  if (!m) return null;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS);
}

/**
 * Record one study action and update the whole state.
 *
 * - Updates the card's SM-2 schedule (via sm2Review).
 * - Adds XP, updates daily count / streak, and totals.
 * - Unlocks any newly earned badges.
 *
 * @param {object} state
 * @param {{cardId:string|number, quality:number, xpGain?:number, correct?:boolean}} action
 * @returns {{ state:object, newlyUnlockedBadges:Array<object> }}
 */
export function recordStudyAction(state, action) {
  const next = normalizeState(state);
  const { cardId, quality } = action || {};

  const gained = Number.isFinite(Number(action && action.xpGain))
    ? Math.max(0, Math.floor(Number(action.xpGain)))
    : 0;
  // `correct` defaults to "quality >= 3" (Good/Easy) when not supplied.
  const isCorrect = typeof (action && action.correct) === 'boolean'
    ? action.correct
    : Math.round(Number(quality) || 1) >= 3;

  // --- card scheduling ---
  if (cardId != null) {
    const prev = next.cards[cardId];
    next.cards[cardId] = sm2Review(prev, quality);
    // Preserve a category annotation if it lived on the scheduling record.
    if (isPlainObject(prev) && prev.category !== undefined) {
      next.cards[cardId].category = prev.category;
    }
  }

  // --- XP & totals ---
  next.xp += gained;
  next.totalReviewed += 1;
  if (isCorrect) next.totalCorrect += 1;

  // --- streak & todayCount ---
  const today = todayKey();
  if (next.todayDate !== today) {
    const todayIdx = dateKeyToDayIndex(today);
    const lastIdx = dateKeyToDayIndex(next.lastStudyDate);
    if (next.todayDate === null && next.lastStudyDate === null) {
      next.streak = 1; // very first study session
    } else if (lastIdx !== null && todayIdx !== null && todayIdx - lastIdx === 1) {
      next.streak = Math.max(1, next.streak + 1); // continued yesterday → today
    } else if (lastIdx !== null && todayIdx !== null && todayIdx - lastIdx <= 0) {
      // Already studied today (or clock skew) — keep streak.
      next.streak = Math.max(1, next.streak);
    } else {
      next.streak = 1; // gap → restart
    }
    next.todayDate = today;
    next.todayCount = 0;
  }
  next.todayCount += 1;
  next.lastStudyDate = today;
  next.history[today] = (next.history[today] || 0) + 1;

  // --- badges ---
  const newlyUnlockedBadges = [];
  const unlocked = new Set(next.unlockedBadges);
  for (const badge of BADGES) {
    if (unlocked.has(badge.id)) continue;
    let earned = false;
    try {
      earned = !!badge.check(next);
    } catch {
      earned = false;
    }
    if (earned) {
      unlocked.add(badge.id);
      newlyUnlockedBadges.push(badge);
    }
  }
  next.unlockedBadges = Array.from(unlocked);

  return { state: next, newlyUnlockedBadges };
}

/** Map a review count to a heatmap intensity level (0..4). */
function heatmapLevel(count) {
  if (count <= 0) return 0;
  if (count <= 3) return 1;
  if (count <= 7) return 2;
  if (count <= 14) return 3;
  return 4;
}

/**
 * Build a GitHub-style weekly heatmap of daily review counts from
 * `state.history` ({ 'YYYY-MM-DD': count }).
 *
 * Weeks run Monday..Sunday; the last week is the current one. Days after
 * today (which can only occur in the current week) are flagged isFuture.
 *
 * @param {object} state
 * @param {number} [weeks=12] number of weeks to return
 * @returns {{ weeks: Array<Array<{date:string, count:number, level:number,
 *            isToday:boolean, isFuture:boolean}>>, totalDaysActive:number,
 *            totalReviewsInWindow:number, currentStreak:number }}
 */
export function getWeeklyHeatmap(state, weeks = 12) {
  const history = state && isPlainObject(state.history) ? state.history : {};
  const weekCount = Number.isFinite(Number(weeks)) ? Math.max(1, Math.floor(Number(weeks))) : 12;

  const now = new Date();
  const today = todayKey(now);
  const todayIdx = dateKeyToDayIndex(today);

  // Monday = 0 … Sunday = 6 (JS getDay() has Sunday = 0).
  const mondayOffset = (now.getDay() + 6) % 7;
  const currentMondayIdx = todayIdx - mondayOffset;
  const firstMondayIdx = currentMondayIdx - (weekCount - 1) * 7;

  const outWeeks = [];
  let totalDaysActive = 0;
  let totalReviewsInWindow = 0;
  // Only count active days up to today, so future seeds don't inflate the streak.
  const activeIdx = new Set();

  for (let w = 0; w < weekCount; w++) {
    const week = [];
    for (let d = 0; d < 7; d++) {
      const dayIdx = firstMondayIdx + w * 7 + d;
      const date = new Date(dayIdx * DAY_MS); // UTC midnight; format from UTC parts.
      const key = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
      const count = toNonNegativeInt(history[key]);
      const isFuture = dayIdx > todayIdx;
      if (!isFuture && count > 0) {
        totalDaysActive += 1;
        totalReviewsInWindow += count;
        activeIdx.add(dayIdx);
      }
      week.push({
        date: key,
        count,
        level: heatmapLevel(count),
        isToday: dayIdx === todayIdx,
        isFuture,
      });
    }
    outWeeks.push(week);
  }

  // Current streak: consecutive active days ending today, or yesterday if
  // nothing has been recorded yet today.
  let currentStreak = 0;
  let cursor = activeIdx.has(todayIdx) ? todayIdx : todayIdx - 1;
  while (activeIdx.has(cursor)) {
    currentStreak += 1;
    cursor -= 1;
  }

  return { weeks: outWeeks, totalDaysActive, totalReviewsInWindow, currentStreak };
}

// ---------------------------------------------------------------------------
// Text normalization & grading
// ---------------------------------------------------------------------------

/**
 * Normalize text for comparison.
 *
 * - Lowercases, trims, collapses whitespace.
 * - Keeps Ukrainian Cyrillic letters and Latin letters/digits.
 * - Converts typographic apostrophes (’ ‘ ` ´ ʼ) to a straight apostrophe.
 * - Strips punctuation, brackets, quotes, hyphens, etc.
 * - Folds Italian accented vowels to their base letter via NFD
 *   (à→a, è→e, ì→i, ò→o, ù→u …).
 *
 * @param {string} text
 * @returns {string}
 */
export function normalizeText(text) {
  if (text == null) return '';
  let s = String(text).toLowerCase().trim();

  // Fold Italian accented vowels (à→a, è→e, ì→i, ò→o, ù→u) for LOOSE
  // comparison. We must NOT strip combining marks globally: Ukrainian
  // letters like й and ї are precomposed and would be corrupted by NFD.
  s = s.replace(/[àáâãäå]/g, 'a')
    .replace(/[èéêë]/g, 'e')
    .replace(/[ìíîï]/g, 'i')
    .replace(/[òóôõö]/g, 'o')
    .replace(/[ùúûü]/g, 'u')
    .replace(/[ç]/g, 'c')
    .replace(/[ñ]/g, 'n');

  // Unify apostrophes to a straight one.
  s = s.replace(/[\u2018\u2019\u02BC\u02B9\u2032`\u00B4']/g, "'");

  // Drop anything that is not a word char (keeps Cyrillic via unicode aware
  // regex when supported), space, or apostrophe.
  const stripped = s.replace(/[^\p{L}\p{N}'\s]/gu, ' ');
  const safe = /[\p{L}]/u.test(stripped) ? stripped : s.replace(/[^\w'\s]/g, ' ');

  return safe.replace(/\s+/g, ' ').trim();
}

/**
 * Levenshtein edit distance between two strings (code-unit based).
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function levenshtein(a, b) {
  const s = String(a ?? '');
  const t = String(b ?? '');
  if (s === t) return 0;
  if (s.length === 0) return t.length;
  if (t.length === 0) return s.length;

  // Two-row dynamic programming for O(min) memory.
  let prev = new Array(t.length + 1);
  let curr = new Array(t.length + 1);
  for (let j = 0; j <= t.length; j++) prev[j] = j;

  for (let i = 1; i <= s.length; i++) {
    curr[0] = i;
    const sc = s.charCodeAt(i - 1);
    for (let j = 1; j <= t.length; j++) {
      const cost = sc === t.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[t.length];
}

/**
 * Grade a learner's translation against the expected answer.
 *
 * Order of checks:
 *  1. Exact match after light normalization (case/space/punctuation).
 *  2. Synonym match (any synonym, same normalization).
 *  3. Levenshtein distance on the loose (accent-folded) form:
 *     <= 1 (or <= 2 for strings of length >= 8) → 'close'.
 *  4. Otherwise 'incorrect'.
 *
 * @param {string} userAnswer
 * @param {string} expected
 * @param {string[]} [synonyms=[]]
 * @returns {{ status:'correct'|'close'|'incorrect', score:number,
 *             matched:string|null, hint:string }}
 */
export function gradeTranslation(userAnswer, expected, synonyms = []) {
  const rawUser = String(userAnswer ?? '').trim();
  const exact = exactNormalize(rawUser);
  const exactExpected = exactNormalize(expected);

  if (exact && exactEqual(exact, exactExpected)) {
    return {
      status: 'correct',
      score: 1,
      matched: String(expected ?? ''),
      hint: '',
    };
  }

  const alternatives = Array.isArray(synonyms) ? synonyms : [];
  for (const syn of alternatives) {
    const exactSyn = exactNormalize(syn);
    if (exact && exactSyn && exactEqual(exact, exactSyn)) {
      return {
        status: 'correct',
        score: 1,
        matched: String(syn),
        hint: '',
      };
    }
  }

  const looseUser = normalizeText(rawUser);
  const candidates = [String(expected ?? ''), ...alternatives.map((s) => String(s ?? ''))];

  let bestDist = Infinity;
  let bestCandidate = String(expected ?? '');
  for (const cand of candidates) {
    const looseCand = normalizeText(cand);
    if (!looseUser || !looseCand) continue;
    const d = levenshtein(looseUser, looseCand);
    if (d < bestDist) {
      bestDist = d;
      bestCandidate = cand;
    }
  }

  const targetLen = Math.max(looseUser.length, normalizeText(bestCandidate).length);
  const closeThreshold = targetLen >= 8 ? 2 : 1;

  if (Number.isFinite(bestDist) && looseUser && bestDist <= closeThreshold) {
    const score = bestDist === 0 ? 0.98 : Math.max(0.5, 1 - bestDist / Math.max(1, targetLen));
    return {
      status: 'close',
      score: round2(score),
      matched: bestCandidate,
      hint: buildCloseHint(rawUser, bestCandidate, bestDist),
    };
  }

  const score = Number.isFinite(bestDist) && targetLen > 0
    ? round2(Math.max(0, 1 - bestDist / targetLen))
    : 0;

  return {
    status: 'incorrect',
    score,
    matched: null,
    hint: bestCandidate
      ? `Risposta attesa: "${bestCandidate}".`
      : 'Nessuna risposta attesa disponibile.',
  };
}

/** Case/space/punctuation-normalized form used for the exact check. */
function exactNormalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\u2018\u2019\u02BC\u02B9\u2032`\u00B4]/g, "'")
    .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function exactEqual(a, b) {
  return a === b;
}

/** Build a gentle, human hint for a near-miss answer. */
function buildCloseHint(userAnswer, expected, distance) {
  if (distance === 0) return 'Quasi identico: controlla accenti o apostrofi.';
  return `Manca pochissimo! Hai scritto "${userAnswer}", la forma corretta è "${expected}".`;
}

// ---------------------------------------------------------------------------
// Anki import / export
// ---------------------------------------------------------------------------

/** Strip basic HTML markup and decode a few common entities. */
function stripHtml(input) {
  if (input == null) return '';
  let s = String(input);
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/?[a-z][^>]*>/gi, ''); // remove remaining tags
  s = s.replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
  return s.trim();
}

/** Detect the delimiter from the first meaningful line. */
function detectDelimiter(lines) {
  const sample = lines.find((l) => l.trim() !== '') || '';
  const tab = (sample.match(/\t/g) || []).length;
  const semi = (sample.match(/;/g) || []).length;
  const comma = (sample.match(/,/g) || []).length;
  if (tab >= semi && tab >= comma && tab > 0) return '\t';
  if (semi > comma) return ';';
  return ',';
}

/** Split a single line on a delimiter, honoring simple double-quote wrapping. */
function splitLine(line, delimiter) {
  if (delimiter === '\t') return line.split('\t');

  const out = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(field);
      field = '';
    } else {
      field += ch;
    }
  }
  out.push(field);
  return out;
}

/**
 * Parse Anki-style delimited text pasted or uploaded by the user.
 *
 * Accepts TSV, CSV, or semicolon-separated data. The delimiter is
 * auto-detected from the first non-empty, non-comment line.
 *
 * Column layouts:
 *   2 columns:   uk, <it|en>
 *   3+ columns:  uk, it, en [, translit, exampleUk, exampleIt, exampleEn]
 *
 * Rules:
 *   - Lines starting with '#' are comments.
 *   - Blank lines are skipped.
 *   - HTML tags like <b>, <i>, <br> are stripped.
 *   - Rows missing the required fields are skipped.
 *   - Generated ids are unique and start with 'anki-'.
 *
 * @param {string} text
 * @param {{ defaultCategory?: string }} [options]
 * @returns {Array<{id:string, uk:string, it:string, en:string, translit:string,
 *                  exampleUk:string, exampleIt:string, exampleEn:string,
 *                  category:string, source:'anki'}>}
 */
export function parseAnkiDelimited(text, { defaultCategory = 'custom' } = {}) {
  if (text == null) return [];
  const content = String(text).replace(/\r\n?/g, '\n');
  const rawLines = content.split('\n').filter((l) => l.trim() !== '' && !l.trim().startsWith('#'));
  if (rawLines.length === 0) return [];

  const delimiter = detectDelimiter(rawLines);
  const cards = [];
  const usedIds = new Set();
  let counter = 0;

  for (const line of rawLines) {
    const fields = splitLine(line, delimiter).map((f) => stripHtml(f));
    const uk = (fields[0] || '').trim();
    if (!uk) continue;

    let it = '';
    let en = '';
    let translit = '';
    let exampleUk = '';
    let exampleIt = '';
    let exampleEn = '';

    if (fields.length <= 2) {
      // 2 columns: uk + one translation.
      const second = (fields[1] || '').trim();
      if (!second) continue;
      if (looksItalian(second)) it = second;
      else en = second;
    } else {
      it = (fields[1] || '').trim();
      en = (fields[2] || '').trim();
      translit = (fields[3] || '').trim();
      exampleUk = (fields[4] || '').trim();
      exampleIt = (fields[5] || '').trim();
      exampleEn = (fields[6] || '').trim();
      if (!it && !en) continue;
    }

    // Ensure a unique id.
    let id;
    do {
      id = `anki-${counter++}`;
    } while (usedIds.has(id));
    usedIds.add(id);

    cards.push({
      id,
      uk,
      it,
      en,
      translit,
      exampleUk,
      exampleIt,
      exampleEn,
      category: defaultCategory,
      source: 'anki',
    });
  }

  return cards;
}

/**
 * Heuristic: decide whether a lone translation column is Italian or English.
 * Italian text tends to use accented vowels, common function words, or
 * characteristic endings (-zione, -mente, -are/-ere/-ire, -o/-a/-e nouns).
 * Anything that clearly looks English (and not Italian) falls back to English.
 */
function looksItalian(s) {
  if (/[àèéìòù]/i.test(s)) return true;
  if (/\b(il|lo|la|le|gli|un|una|uno|di|del|della|dei|che|per|con|sono|non|nel|alla|è)\b/i.test(s)) {
    return true;
  }
  // English-only signals take priority so "water"/"dog" are classified as English.
  if (/\b(the|a|an|to|of|and|with|is|are|you|this|that)\b/i.test(s)) return false;
  return /(zione|mente|[aei]re)$|^[a-z]{3,}(o|a|e)$/i.test(s);
}

/**
 * Serialize a deck to tab-separated text ready for Anki import.
 * Columns: uk, it, en, translit, exampleUk, exampleIt, exampleEn
 * Tabs/newlines inside fields are flattened to spaces.
 *
 * @param {Array<object>} deck
 * @returns {string}
 */
export function exportDeckAsTsv(deck) {
  if (!Array.isArray(deck)) return '';
  const clean = (v) => String(v ?? '').replace(/[\t\r\n]+/g, ' ').trim();
  const rows = deck.map((card) => {
    const c = isPlainObject(card) ? card : {};
    return [
      clean(c.uk),
      clean(c.it),
      clean(c.en),
      clean(c.translit),
      clean(c.exampleUk),
      clean(c.exampleIt),
      clean(c.exampleEn),
    ].join('\t');
  });
  return rows.join('\n');
}

// ---------------------------------------------------------------------------
// LLM verification prompt
// ---------------------------------------------------------------------------

/**
 * Build a structured prompt asking an external LLM to kindly grade a
 * Ukrainian learner's sentence, with corrections and a more natural wording.
 * The prompt asks for a short JSON response so it can be parsed upstream.
 *
 * @param {{ taskPrompt?:string, userAnswer?:string, direction?:string,
 *           reference?:string }} params
 *   direction: 'it-uk' (produce Ukrainian from Italian) or 'uk-it'.
 * @returns {string}
 */
export function buildLlmVerificationPrompt({ taskPrompt, userAnswer, direction, reference } = {}) {
  const dir = direction === 'uk-it' ? 'uk-it' : 'it-uk';
  const producing = dir === 'it-uk' ? 'Ukrainian' : 'Italian';
  const sourceLang = dir === 'it-uk' ? 'Italian' : 'Ukrainian';

  return [
    'You are a kind, encouraging Ukrainian language tutor.',
    '',
    'Learner task (from ' + sourceLang + '):',
    `- Prompt: ${taskPrompt || '(none provided)'}`,
    `- Expected / reference answer: ${reference || '(none provided)'}`,
    `- Learner's answer (in ${producing}): ${userAnswer || '(empty)'}`,
    '',
    'Your job:',
    `1. Judge whether the learner's ${producing} sentence is correct, accepting natural variants.`,
    '2. Explain any mistakes gently and briefly — emphasise what they got right.',
    '3. Give the corrected version and a more natural, idiomatic phrasing.',
    '4. Add one short grammar or vocabulary tip in Italian or English, whichever the learner prefers.',
    '',
    'Rules:',
    '- Be warm, never harsh. No shaming, no scolding.',
    `- Reply in Italian or English (the learner is learning Ukrainian from ${sourceLang}).`,
    '- Do not invent Ukrainian words: if unsure, say so honestly.',
    '',
    'Respond ONLY with JSON of this shape:',
    '{',
    '  "verdict": "correct" | "almost" | "incorrect",',
    '  "feedback": "one or two friendly sentences",',
    '  "correction": "the learner\'s sentence, corrected",',
    '  "natural": "a more natural way to say it",',
    '  "tip": "a short grammar or vocabulary tip"',
    '}',
  ].join('\n');
}
