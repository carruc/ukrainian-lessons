import { CATEGORIES, CYRILLIC_ALPHABET, VOCAB_DECK } from '../data/vocab.js';
import {
  DEFAULT_SETTINGS,
  BADGES,
  loadState,
  saveState,
  getLevelInfo,
  getDueCards,
  getMasteredCount,
  getWeeklyHeatmap,
  recordStudyAction,
  gradeTranslation,
  parseAnkiDelimited,
  exportDeckAsTsv,
  buildLlmVerificationPrompt,
} from './srs.js';

// ── State ──────────────────────────────────────────────────────────────────
let state = loadState();
let currentView = 'home';
let practiceMode = 'flashcards';
let libraryMode = 'deck';
let selectedCategory = 'all';
let direction = state.settings?.defaultDirection || 'it-uk';
let showTranslit = state.settings?.showTranslit ?? true;
let showHints = state.settings?.showHints ?? true;

// Per-view session state
let flashSession = { queue: [], index: 0, flipped: false, reviewed: 0 };
let quizSession = { queue: [], index: 0, feedback: null, lastAnswer: '', hintShown: false };
let choiceSession = { queue: [], index: 0, options: [], picked: null };
let builderSession = { queue: [], index: 0, tiles: [], placed: [], feedback: null };
let aiState = { promptIndex: 0, userAnswer: '', generatedPrompt: '', sourcePrompt: '', apiResult: '', loading: false, error: '' };
let deckFilter = { search: '', category: 'all' };

const DIRECTIONS = [
  { id: 'it-uk', label: 'IT → UK', from: 'it', to: 'uk', fromName: 'Italian', toName: 'Ukrainian', fromLang: 'it-IT', toLang: 'uk-UA' },
  { id: 'uk-it', label: 'UK → IT', from: 'uk', to: 'it', fromName: 'Ukrainian', toName: 'Italian', fromLang: 'uk-UA', toLang: 'it-IT' },
  { id: 'en-uk', label: 'EN → UK', from: 'en', to: 'uk', fromName: 'English', toName: 'Ukrainian', fromLang: 'en-US', toLang: 'uk-UA' },
  { id: 'uk-en', label: 'UK → EN', from: 'uk', to: 'en', fromName: 'Ukrainian', toName: 'English', fromLang: 'uk-UA', toLang: 'en-US' },
  { id: 'it-en', label: 'IT → EN', from: 'it', to: 'en', fromName: 'Italian', toName: 'English', fromLang: 'it-IT', toLang: 'en-US' },
];

const AI_PROMPTS = [
  {
    title: 'Morning Greeting',
    prompt: 'Introduce yourself warmly in Ukrainian and say good morning, ask how someone is, and thank them.',
    reference: 'Доброго ранку! Мене звати ... Як справи? Дякую!',
  },
  {
    title: 'At the Café',
    prompt: 'Order a coffee and water politely in Ukrainian, and ask for the bill.',
    reference: 'Добрий день! Одну каву і воду, будь ласка. Рахунок, будь ласка.',
  },
  {
    title: 'Talking About Family',
    prompt: 'Write 1–2 sentences about your family (mother, father, son, daughter, or home) in Ukrainian.',
    reference: 'У мене є сім’я. Я дуже люблю свій дім.',
  },
  {
    title: 'Asking Directions',
    prompt: 'Politely ask a stranger where the station or café is and thank them.',
    reference: 'Вибачте, де знаходиться вокзал? Дуже дякую!',
  },
  {
    title: 'Simple Daily Routine',
    prompt: 'Say what you like to do today or what the weather is like in Ukrainian.',
    reference: 'Сьогодні гарна погода. Я хочу почитати книгу і випити чаю.',
  },
];

// ── Helpers ────────────────────────────────────────────────────────────────
function getFullDeck() {
  const custom = Array.isArray(state.customCards) ? state.customCards : [];
  return [...VOCAB_DECK, ...custom];
}

function getAllCategories() {
  const hasCustom = (state.customCards || []).length > 0;
  if (!hasCustom) return CATEGORIES;
  return [
    ...CATEGORIES,
    { id: 'custom', label: 'My Anki Cards', labelUk: 'Мої картки', icon: '', description: 'Imported custom flashcards.' },
  ];
}

function getDirectionMeta(id = direction) {
  return DIRECTIONS.find((d) => d.id === id) || DIRECTIONS[0];
}

function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function speak(text, lang = 'uk-UA') {
  if (!('speechSynthesis' in window) || !text) {
    showToast('Speech synthesis is not available in this browser.');
    return;
  }
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = lang;
    utter.rate = lang.startsWith('uk') ? 0.85 : 0.95;
    window.speechSynthesis.speak(utter);
  } catch {
    showToast('Could not play pronunciation.');
  }
}

function applyTheme(theme) {
  const t = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', t);
  const btn = document.getElementById('themeToggle');
  if (btn) btn.textContent = t === 'dark' ? '☀' : '☾';
}

function updateHud() {
  const lvl = getLevelInfo(state.xp || 0);
  const streakEl = document.getElementById('hudStreak');
  const xpEl = document.getElementById('hudXp');
  const lvlEl = document.getElementById('hudLevel');
  const titleEl = document.getElementById('hudLevelTitle');
  if (streakEl) streakEl.textContent = String(state.streak || 0);
  if (xpEl) xpEl.textContent = String(state.xp || 0);
  if (lvlEl) lvlEl.textContent = `Lv ${lvl.level}`;
  if (titleEl) titleEl.textContent = lvl.title;
}

function showToast(message, variant = '') {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast${variant ? ` ${variant}` : ''}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, 3000);
}

function launchConfetti() {
  const layer = document.getElementById('confettiLayer');
  if (!layer) return;
  const colors = ['#E5A00D', '#2563EB', '#15803D', '#F59E0B', '#60A5FA', '#FDE047'];
  for (let i = 0; i < 36; i++) {
    const piece = document.createElement('span');
    piece.className = 'confetti-piece';
    piece.style.left = `${Math.random() * 100}%`;
    piece.style.background = colors[i % colors.length];
    piece.style.setProperty('--drift', `${(Math.random() - 0.5) * 200}px`);
    piece.style.setProperty('--spin', `${Math.random() * 720 - 360}deg`);
    piece.style.animationDelay = `${Math.random() * 0.45}s`;
    piece.style.animationDuration = `${1.4 + Math.random() * 1.1}s`;
    layer.appendChild(piece);
    setTimeout(() => piece.remove(), 2800);
  }
}

function logProgress({ cardId, quality, xpGain, correct }) {
  const res = recordStudyAction(state, { cardId, quality, xpGain, correct });
  state = res.state;
  saveState(state);
  updateHud();
  if (xpGain > 0) showToast(`+${xpGain} XP`);
  for (const badge of res.newlyUnlockedBadges || []) {
    showToast(`Badge unlocked: ${badge.title}`, 'gold');
    launchConfetti();
  }
}

function getFilteredCards(category = selectedCategory, requireField = null) {
  const deck = getFullDeck();
  let cards = category === 'all' ? deck : deck.filter((c) => c.category === category);
  if (requireField) {
    cards = cards.filter((c) => c[requireField] && String(c[requireField]).trim().length > 0);
  }
  return cards;
}

function buildControlsBar({ showDirections = true } = {}) {
  const cats = getAllCategories();
  const catOptions = [
    `<option value="all"${selectedCategory === 'all' ? ' selected' : ''}>All categories (${getFullDeck().length})</option>`,
    ...cats.map((c) => {
      const count = getFullDeck().filter((w) => w.category === c.id).length;
      return `<option value="${esc(c.id)}"${selectedCategory === c.id ? ' selected' : ''}>${esc(c.label)} (${count})</option>`;
    }),
  ].join('');

  const dirHtml = showDirections
    ? `<div class="direction-pills" role="group" aria-label="Translation direction">
        ${DIRECTIONS.map(
          (d) =>
            `<button type="button" class="pill${direction === d.id ? ' pill-blue active' : ''}" data-dir="${d.id}">${d.label}</button>`
        ).join('')}
      </div>`
    : '';

  return `
    <div class="session-bar">
      <div class="mode-controls">
        <select id="categorySelect" class="answer-input" style="max-width:250px;padding:8px 12px;" aria-label="Select category">
          ${catOptions}
        </select>
        <label style="display:inline-flex;align-items:center;gap:6px;font-size:0.9rem;color:var(--muted-strong);cursor:pointer;">
          <input type="checkbox" id="toggleTranslit" ${showTranslit ? 'checked' : ''} />
          Transliteration
        </label>
        <label style="display:inline-flex;align-items:center;gap:6px;font-size:0.9rem;color:var(--muted-strong);cursor:pointer;">
          <input type="checkbox" id="toggleHints" ${showHints ? 'checked' : ''} />
          Hints
        </label>
      </div>
      ${dirHtml}
    </div>
  `;
}

function bindControlsBar(onChange) {
  const catSelect = document.getElementById('categorySelect');
  if (catSelect) {
    catSelect.addEventListener('change', (e) => {
      selectedCategory = e.target.value;
      onChange();
    });
  }
  const tr = document.getElementById('toggleTranslit');
  if (tr) {
    tr.addEventListener('change', (e) => {
      showTranslit = e.target.checked;
      state.settings = { ...state.settings, showTranslit };
      saveState(state);
      render();
    });
  }
  const hi = document.getElementById('toggleHints');
  if (hi) {
    hi.addEventListener('change', (e) => {
      showHints = e.target.checked;
      state.settings = { ...state.settings, showHints };
      saveState(state);
      render();
    });
  }
  document.querySelectorAll('[data-dir]').forEach((btn) => {
    btn.addEventListener('click', () => {
      direction = btn.dataset.dir;
      state.settings = { ...state.settings, defaultDirection: direction };
      saveState(state);
      onChange();
    });
  });
}

// ── Navigation ─────────────────────────────────────────────────────────────
function navigate(view, subMode = null) {
  // Backwards-compatible aliases so data-go targets still work cleanly
  if (['flashcards', 'quiz', 'choice', 'builder', 'ai'].includes(view)) {
    subMode = view;
    view = 'practice';
  } else if (['deck', 'alphabet'].includes(view)) {
    subMode = view;
    view = 'library';
  }

  currentView = view;
  if (view === 'practice' && subMode) practiceMode = subMode;
  if (view === 'library' && subMode) libraryMode = subMode;

  document.querySelectorAll('.nav-tab').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.view === currentView);
  });

  if (currentView === 'practice') {
    if (practiceMode === 'flashcards' && !flashSession.queue.length) startFlashSession();
    if (practiceMode === 'quiz' && !quizSession.queue.length) startQuizSession();
    if (practiceMode === 'choice' && !choiceSession.queue.length) startChoiceSession();
    if (practiceMode === 'builder' && !builderSession.queue.length) startBuilderSession();
  }
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function startFlashSession() {
  const deck = getFullDeck();
  const due = getDueCards(deck, state, selectedCategory);
  const pool = due.length > 0 ? due : getFilteredCards(selectedCategory);
  flashSession = { queue: shuffle(pool).slice(0, 15), index: 0, flipped: false, reviewed: 0 };
}

function startQuizSession() {
  const d = getDirectionMeta();
  const pool = getFilteredCards(selectedCategory).filter((c) => c[d.from] && c[d.to]);
  quizSession = { queue: shuffle(pool).slice(0, 12), index: 0, feedback: null, lastAnswer: '', hintShown: false };
}

function startChoiceSession() {
  const d = getDirectionMeta();
  const pool = getFilteredCards(selectedCategory).filter((c) => c[d.from] && c[d.to]);
  const queue = shuffle(pool).slice(0, 12);
  choiceSession = { queue, index: 0, options: makeOptions(queue[0], pool, d.to), picked: null };
}

function makeOptions(target, pool, field) {
  if (!target) return [];
  const allDeck = getFullDeck().filter((c) => c[field] && c[field] !== target[field]);
  const sameCat = pool.filter((c) => c.id !== target.id && c[field] && c[field] !== target[field]);
  const distractors = shuffle([...sameCat, ...allDeck]).reduce((acc, item) => {
    if (acc.length < 3 && !acc.some((x) => x[field] === item[field])) acc.push(item);
    return acc;
  }, []);
  return shuffle([target, ...distractors]);
}

function tokenizeSentence(str) {
  return String(str || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function startBuilderSession() {
  const pool = getFilteredCards(selectedCategory).filter((c) => {
    const tokens = tokenizeSentence(c.exampleUk);
    return tokens.length >= 2 && tokens.length <= 10 && (c.exampleIt || c.exampleEn);
  });
  const queue = shuffle(pool).slice(0, 10);
  builderSession = { queue, index: 0, tiles: [], placed: [], feedback: null };
  setupBuilderCard();
}

function setupBuilderCard() {
  const card = builderSession.queue[builderSession.index];
  if (!card) return;
  const correctTokens = tokenizeSentence(card.exampleUk);
  const allWords = shuffle(
    getFullDeck()
      .flatMap((c) => tokenizeSentence(c.exampleUk))
      .filter((w) => !correctTokens.includes(w) && w.length > 1)
  );
  const extraCount = correctTokens.length <= 4 ? 2 : 1;
  const tiles = shuffle([
    ...correctTokens.map((text, i) => ({ id: `t-${i}`, text, used: false })),
    ...allWords.slice(0, extraCount).map((text, i) => ({ id: `x-${i}`, text, used: false })),
  ]);
  builderSession.tiles = tiles;
  builderSession.placed = [];
  builderSession.feedback = null;
}

// ── Views ──────────────────────────────────────────────────────────────────
function render() {
  const main = document.getElementById('appMain');
  if (!main) return;
  if (currentView === 'home') return renderHome(main);

  if (currentView === 'practice') {
    const items = [
      { id: 'flashcards', label: 'Flashcards' },
      { id: 'quiz', label: 'Translate' },
      { id: 'choice', label: 'Multiple choice' },
      { id: 'builder', label: 'Builder' },
      { id: 'ai', label: 'AI Coach' },
    ];
    main.innerHTML = `
      <div class="subnav" role="tablist" aria-label="Practice modes">
        ${items
          .map(
            (i) =>
              `<button type="button" class="subnav-btn${practiceMode === i.id ? ' active' : ''}" data-practice="${i.id}">${i.label}</button>`
          )
          .join('')}
      </div>
      <div id="subView"></div>
    `;
    main.querySelectorAll('[data-practice]').forEach((btn) => {
      btn.addEventListener('click', () => navigate('practice', btn.dataset.practice));
    });
    const sub = document.getElementById('subView');
    if (practiceMode === 'flashcards') return renderFlashcards(sub);
    if (practiceMode === 'quiz') return renderQuiz(sub);
    if (practiceMode === 'choice') return renderChoice(sub);
    if (practiceMode === 'builder') return renderBuilder(sub);
    if (practiceMode === 'ai') return renderAiCoach(sub);
    return;
  }

  if (currentView === 'library') {
    const items = [
      { id: 'deck', label: 'Vocabulary & Anki' },
      { id: 'alphabet', label: 'Cyrillic alphabet' },
    ];
    main.innerHTML = `
      <div class="subnav" role="tablist" aria-label="Library sections">
        ${items
          .map(
            (i) =>
              `<button type="button" class="subnav-btn${libraryMode === i.id ? ' active' : ''}" data-library="${i.id}">${i.label}</button>`
          )
          .join('')}
      </div>
      <div id="subView"></div>
    `;
    main.querySelectorAll('[data-library]').forEach((btn) => {
      btn.addEventListener('click', () => navigate('library', btn.dataset.library));
    });
    const sub = document.getElementById('subView');
    if (libraryMode === 'alphabet') return renderAlphabet(sub);
    return renderDeck(sub);
  }
}

function renderHome(main) {
  const deck = getFullDeck();
  const dueCount = getDueCards(deck, state, 'all').length;
  const hm = getWeeklyHeatmap(state, 26);
  const goal = state.settings?.dailyGoal || 15;
  const todayDone = state.todayDate === new Date().toLocaleDateString('en-CA') ? (state.todayCount || 0) : 0;

  const weeksHtml = hm.weeks
    .map(
      (week) => `
        <div class="heatmap-week">
          ${week
            .map((day) => {
              const title = `${day.date}: ${day.count} review${day.count === 1 ? '' : 's'}`;
              const cls = `heatmap-cell lvl-${day.level}${day.isToday ? ' today' : ''}${day.isFuture ? ' future' : ''}`;
              return `<span class="${cls}" title="${esc(title)}" aria-label="${esc(title)}"></span>`;
            })
            .join('')}
        </div>`
    )
    .join('');

  main.innerHTML = `
    <div class="home-simple">
      <header class="home-header">
        <h2>Welcome back, Cristina</h2>
        <p class="home-subtitle">Daily Ukrainian practice with Italian and English.</p>
      </header>

      <section class="heatmap-card" aria-label="Weekly activity heatmap">
        <div class="heatmap-head">
          <div>
            <strong>Weekly activity</strong>
            <span style="color:var(--muted);font-size:0.86rem;margin-left:8px;">Last 26 weeks</span>
          </div>
          <span style="font-family:var(--font-mono);font-size:0.8rem;color:var(--muted-strong);">
            ${hm.currentStreak}d streak · ${hm.totalReviewsInWindow} reviews · today ${todayDone}/${goal}
          </span>
        </div>

        <div class="heatmap-grid" style="display:flex;align-items:flex-start;gap:6px;margin-top:14px;overflow-x:auto;">
          <div class="heatmap-days" style="display:flex;flex-direction:column;gap:4px;font-size:10px;color:var(--muted);padding-right:4px;">
            <span>M</span><span></span><span>W</span><span></span><span>F</span><span></span><span></span>
          </div>
          <div style="display:flex;gap:4px;">
            ${weeksHtml}
          </div>
        </div>

        <div class="heatmap-legend" style="display:flex;align-items:center;justify-content:flex-end;gap:4px;margin-top:12px;font-size:0.76rem;color:var(--muted);">
          <span>Less</span>
          <span class="heatmap-cell lvl-0" style="width:12px;height:12px;"></span>
          <span class="heatmap-cell lvl-1" style="width:12px;height:12px;"></span>
          <span class="heatmap-cell lvl-2" style="width:12px;height:12px;"></span>
          <span class="heatmap-cell lvl-3" style="width:12px;height:12px;"></span>
          <span class="heatmap-cell lvl-4" style="width:12px;height:12px;"></span>
          <span>More</span>
        </div>
      </section>

      <section class="home-actions" aria-label="Start practicing">
        <button class="big-action-btn primary" data-go="flashcards" type="button">
          <div>
            <div class="big-action-title">Revise</div>
            <div class="big-action-sub">Spaced-repetition flashcards</div>
          </div>
          <div class="big-action-meta">${dueCount} due →</div>
        </button>

        <button class="big-action-btn" data-go="quiz" type="button">
          <div>
            <div class="big-action-title">Quiz</div>
            <div class="big-action-sub">Type translations or pick choices</div>
          </div>
          <div class="big-action-meta">Start quiz →</div>
        </button>

        <button class="big-action-btn" data-go="builder" type="button">
          <div>
            <div class="big-action-title">Build</div>
            <div class="big-action-sub">Order words into Ukrainian sentences</div>
          </div>
          <div class="big-action-meta">Sentence builder →</div>
        </button>
      </section>
    </div>
  `;

  main.querySelectorAll('[data-go]').forEach((b) =>
    b.addEventListener('click', () => navigate(b.dataset.go))
  );
}

function renderFlashcards(main) {
  const card = flashSession.queue[flashSession.index];
  const d = getDirectionMeta();
  const controls = buildControlsBar();

  if (!card) {
    main.innerHTML = `${controls}
      <div class="quiz-card" style="text-align:center;padding:3rem 1.5rem;">
        <h2 style="font-family:var(--font-display);margin:0 0 8px;">Session complete</h2>
        <p style="color:var(--muted-strong);margin:0 0 20px;">You reviewed ${flashSession.reviewed} card(s). Чудова робота.</p>
        <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
          <button id="restartFlash" class="btn btn-primary" type="button">Practice another round</button>
          <button class="btn btn-secondary" data-go-home type="button">Back to Home</button>
        </div>
      </div>`;
    bindControlsBar(() => { startFlashSession(); render(); });
    document.getElementById('restartFlash')?.addEventListener('click', () => { startFlashSession(); launchConfetti(); render(); });
    main.querySelector('[data-go-home]')?.addEventListener('click', () => navigate('home'));
    return;
  }

  const frontText = card[d.from] || card.uk;
  const frontIsUk = d.from === 'uk';
  const pct = Math.round((flashSession.index / Math.max(1, flashSession.queue.length)) * 100);

  main.innerHTML = `${controls}
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;color:var(--muted-strong);font-size:0.9rem;">
      <span>Card ${flashSession.index + 1} of ${flashSession.queue.length}</span>
      <span>${esc(card.level || 'A1')} · ${esc(card.pos || 'word')}</span>
    </div>
    <div class="progress-bar" style="margin-bottom:1.25rem;"><div class="progress-fill" style="width:${pct}%;"></div></div>

    <div class="card-stage">
      <div class="flashcard ${flashSession.flipped ? 'flipped' : ''}" id="flashcardEl" role="button" tabindex="0" aria-label="Flip flashcard">
        <div class="card-inner">
          <div class="card-face card-front">
            <span class="pill pill-blue" style="margin-bottom:14px;">${esc(d.fromName)}</span>
            <div class="${frontIsUk ? 'card-uk' : 'card-translation'}">${esc(frontText)}</div>
            ${frontIsUk && showTranslit && card.translit ? `<div class="card-translit">${esc(card.translit)}</div>` : ''}
            <button type="button" class="btn btn-ghost btn-sm" id="speakFrontBtn" style="margin-top:14px;">Listen</button>
            <p style="margin-top:auto;font-size:0.82rem;color:var(--muted);">Tap card or press Space to reveal</p>
          </div>

          <div class="card-face card-back">
            <span class="pill pill-gold" style="margin-bottom:10px;">Ukrainian / Italian / English</span>
            <div class="card-uk">${esc(card.uk)}</div>
            ${showTranslit && card.translit ? `<div class="card-translit">${esc(card.translit)}</div>` : ''}
            <div class="card-translation" style="margin-top:10px;"><span class="lang-tag">IT</span> ${esc(card.it || '—')}</div>
            <div class="card-translation" style="color:var(--muted-strong);font-size:1rem;"><span class="lang-tag">EN</span> ${esc(card.en || '—')}</div>
            ${card.exampleUk ? `
              <div class="card-example">
                <strong>${esc(card.exampleUk)}</strong>
                ${card.exampleIt ? `<div><span class="lang-tag">IT</span> ${esc(card.exampleIt)}</div>` : ''}
                ${card.exampleEn ? `<div><span class="lang-tag">EN</span> ${esc(card.exampleEn)}</div>` : ''}
              </div>` : ''}
            ${showHints && card.tip ? `<div class="card-tip">${esc(card.tip)}</div>` : ''}
            <button type="button" class="btn btn-ghost btn-sm" id="speakBackBtn" style="margin-top:10px;">Hear Ukrainian</button>
          </div>
        </div>
      </div>
    </div>

    ${flashSession.flipped ? `
      <div class="rating-row" style="margin-top:1.25rem;">
        <button class="btn btn-again" data-rate="1" type="button">Again <span>(1)</span></button>
        <button class="btn btn-hard" data-rate="2" type="button">Hard <span>(2)</span></button>
        <button class="btn btn-good" data-rate="3" type="button">Good <span>(3)</span></button>
        <button class="btn btn-easy" data-rate="4" type="button">Easy <span>(4)</span></button>
      </div>
    ` : `
      <div style="text-align:center;margin-top:1.25rem;">
        <button id="revealCardBtn" class="btn btn-primary" type="button">Show answer (Space)</button>
      </div>
    `}
  `;

  bindControlsBar(() => { startFlashSession(); render(); });

  const flip = () => {
    flashSession.flipped = !flashSession.flipped;
    render();
  };
  document.getElementById('flashcardEl')?.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    flip();
  });
  document.getElementById('revealCardBtn')?.addEventListener('click', flip);
  document.getElementById('speakFrontBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    speak(frontText, d.fromLang);
  });
  document.getElementById('speakBackBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    speak(card.uk, 'uk-UA');
  });
  main.querySelectorAll('[data-rate]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const q = Number(btn.dataset.rate);
      const xpMap = { 1: 2, 2: 6, 3: 10, 4: 14 };
      logProgress({ cardId: card.id, quality: q, xpGain: xpMap[q], correct: q >= 3 });
      flashSession.reviewed += 1;
      flashSession.index += 1;
      flashSession.flipped = false;
      if (flashSession.index >= flashSession.queue.length) launchConfetti();
      render();
    });
  });
}

function renderQuiz(main) {
  const card = quizSession.queue[quizSession.index];
  const d = getDirectionMeta();
  const controls = buildControlsBar();

  if (!card) {
    main.innerHTML = `${controls}
      <div class="quiz-card" style="text-align:center;padding:3rem 1.5rem;">
        <h2 style="font-family:var(--font-display);margin:0 0 8px;">Sprint finished</h2>
        <p style="color:var(--muted-strong);margin:0 0 20px;">Practice complete for ${esc(d.label)}.</p>
        <button id="restartQuiz" class="btn btn-gold" type="button">Start new sprint</button>
      </div>`;
    bindControlsBar(() => { startQuizSession(); render(); });
    document.getElementById('restartQuiz')?.addEventListener('click', () => { startQuizSession(); render(); });
    return;
  }

  const promptText = card[d.from];
  const expected = card[d.to];
  const synonymsKey = d.to === 'uk' ? 'synonymsUk' : d.to === 'it' ? 'synonymsIt' : 'synonymsEn';
  const pct = Math.round((quizSession.index / Math.max(1, quizSession.queue.length)) * 100);
  const fb = quizSession.feedback;

  main.innerHTML = `${controls}
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;color:var(--muted-strong);font-size:0.9rem;">
      <span>Question ${quizSession.index + 1} of ${quizSession.queue.length}</span>
      <span>${esc(d.fromName)} → ${esc(d.toName)}</span>
    </div>
    <div class="progress-bar" style="margin-bottom:1.25rem;"><div class="progress-fill" style="width:${pct}%;"></div></div>

    <div class="quiz-card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <span class="pill pill-blue">Translate to ${esc(d.toName)}</span>
        <button type="button" class="btn btn-ghost btn-sm" id="speakPromptBtn">Listen</button>
      </div>
      <div class="${d.from === 'uk' ? 'card-uk' : 'card-translation'}" style="margin:18px 0 8px;font-size:2rem;">${esc(promptText)}</div>
      ${d.from === 'uk' && showTranslit && card.translit ? `<div class="card-translit" style="margin-bottom:12px;">${esc(card.translit)}</div>` : ''}
      ${showHints && quizSession.hintShown && card.translit && d.to === 'uk' ? `<div class="card-tip" style="margin-bottom:12px;">Pronunciation hint: <strong>${esc(card.translit)}</strong></div>` : ''}
      ${showHints && quizSession.hintShown && card.tip ? `<div class="card-tip" style="margin-bottom:12px;">${esc(card.tip)}</div>` : ''}

      <form id="quizForm" class="input-row" style="margin-top:16px;">
        <input id="quizInput" class="answer-input" type="text" autocomplete="off" placeholder="Type your ${esc(d.toName)} translation..." value="${esc(quizSession.lastAnswer)}" ${fb ? 'disabled' : ''} />
        ${!fb
          ? `<button class="btn btn-primary" type="submit">Check</button>`
          : `<button class="btn btn-gold" id="nextQuizBtn" type="button">Next →</button>`
        }
      </form>

      ${!fb && showHints ? `
        <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-ghost btn-sm" id="showHintBtn">Hint</button>
          <button type="button" class="btn btn-ghost btn-sm" id="revealQuizBtn">Reveal Answer</button>
        </div>` : ''}

      ${fb ? `
        <div class="feedback-banner ${fb.status}" style="margin-top:16px;">
          <div>
            <strong>${fb.status === 'correct' ? 'Correct' : fb.status === 'close' ? 'Almost' : 'Not quite'}</strong>
            <div style="margin-top:4px;">Answer: <strong>${esc(expected)}</strong>${d.to === 'uk' && card.translit ? ` <span style="opacity:0.8;">(${esc(card.translit)})</span>` : ''}</div>
            ${fb.hint ? `<div style="margin-top:4px;font-size:0.9rem;">${esc(fb.hint)}</div>` : ''}
            ${card.exampleUk ? `<div style="margin-top:8px;font-size:0.88rem;opacity:0.9;">Example: ${esc(card.exampleUk)} — ${esc(card.exampleIt || card.exampleEn)}</div>` : ''}
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="speakAnswerBtn" aria-label="Listen">Listen</button>
        </div>` : ''}
    </div>
  `;

  bindControlsBar(() => { startQuizSession(); render(); });
  document.getElementById('speakPromptBtn')?.addEventListener('click', () => speak(promptText, d.fromLang));
  document.getElementById('speakAnswerBtn')?.addEventListener('click', () => speak(expected, d.toLang));
  document.getElementById('showHintBtn')?.addEventListener('click', () => { quizSession.hintShown = true; render(); });
  document.getElementById('revealQuizBtn')?.addEventListener('click', () => {
    quizSession.feedback = { status: 'incorrect', hint: 'Keep going — repetition builds memory!' };
    logProgress({ cardId: card.id, quality: 1, xpGain: 1, correct: false });
    render();
  });

  if (!fb) {
    const input = document.getElementById('quizInput');
    input?.focus();
    document.getElementById('quizForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = input.value.trim();
      if (!val) return;
      quizSession.lastAnswer = val;
      const result = gradeTranslation(val, expected, card[synonymsKey] || []);
      quizSession.feedback = result;
      const quality = result.status === 'correct' ? 4 : result.status === 'close' ? 3 : 1;
      const xpGain = result.status === 'correct' ? 15 : result.status === 'close' ? 10 : 2;
      logProgress({ cardId: card.id, quality, xpGain, correct: result.status !== 'incorrect' });
      render();
    });
  } else {
    document.getElementById('nextQuizBtn')?.focus();
    document.getElementById('nextQuizBtn')?.addEventListener('click', () => {
      quizSession.index += 1;
      quizSession.feedback = null;
      quizSession.lastAnswer = '';
      quizSession.hintShown = false;
      if (quizSession.index >= quizSession.queue.length) launchConfetti();
      render();
    });
  }
}

function renderChoice(main) {
  const card = choiceSession.queue[choiceSession.index];
  const d = getDirectionMeta();
  const controls = buildControlsBar();

  if (!card) {
    main.innerHTML = `${controls}
      <div class="quiz-card" style="text-align:center;padding:3rem 1.5rem;">
        <h2 style="font-family:var(--font-display);margin:0 0 8px;">Round complete</h2>
        <button id="restartChoice" class="btn btn-primary" type="button">Play again</button>
      </div>`;
    bindControlsBar(() => { startChoiceSession(); render(); });
    document.getElementById('restartChoice')?.addEventListener('click', () => { startChoiceSession(); render(); });
    return;
  }

  const promptText = card[d.from];
  const pct = Math.round((choiceSession.index / Math.max(1, choiceSession.queue.length)) * 100);

  main.innerHTML = `${controls}
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;color:var(--muted-strong);font-size:0.9rem;">
      <span>Quiz ${choiceSession.index + 1} of ${choiceSession.queue.length}</span>
      <span>${esc(d.label)}</span>
    </div>
    <div class="progress-bar" style="margin-bottom:1.25rem;"><div class="progress-fill" style="width:${pct}%;"></div></div>

    <div class="quiz-card">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <span class="pill pill-blue">Pick the right ${esc(d.toName)} match</span>
        <button type="button" class="btn btn-ghost btn-sm" id="speakChoiceBtn">Listen</button>
      </div>
      <div class="${d.from === 'uk' ? 'card-uk' : 'card-translation'}" style="margin:18px 0 6px;font-size:2rem;">${esc(promptText)}</div>
      ${d.from === 'uk' && showTranslit && card.translit ? `<div class="card-translit" style="margin-bottom:14px;">${esc(card.translit)}</div>` : ''}

      <div class="choices-grid" style="margin-top:16px;">
        ${choiceSession.options
          .map((opt) => {
            const isCorrect = opt.id === card.id;
            const isPicked = choiceSession.picked === opt.id;
            let cls = 'choice-btn';
            if (choiceSession.picked) {
              if (isCorrect) cls += ' correct';
              else if (isPicked) cls += ' wrong';
            }
            return `<button type="button" class="${cls}" data-pick="${esc(opt.id)}" ${choiceSession.picked ? 'disabled' : ''}>
              <strong>${esc(opt[d.to])}</strong>
              ${d.to === 'uk' && showTranslit && opt.translit ? `<span style="display:block;font-size:0.82rem;color:var(--muted);margin-top:2px;">${esc(opt.translit)}</span>` : ''}
            </button>`;
          })
          .join('')}
      </div>

      ${choiceSession.picked ? `
        <div style="margin-top:16px;text-align:right;">
          <button id="nextChoiceBtn" class="btn btn-gold" type="button">Next →</button>
        </div>` : ''}
    </div>
  `;

  bindControlsBar(() => { startChoiceSession(); render(); });
  document.getElementById('speakChoiceBtn')?.addEventListener('click', () => speak(promptText, d.fromLang));
  main.querySelectorAll('[data-pick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pickedId = btn.dataset.pick;
      choiceSession.picked = pickedId;
      const ok = pickedId === card.id;
      logProgress({ cardId: card.id, quality: ok ? 3 : 1, xpGain: ok ? 10 : 2, correct: ok });
      render();
    });
  });
  document.getElementById('nextChoiceBtn')?.addEventListener('click', () => {
    choiceSession.index += 1;
    choiceSession.picked = null;
    const pool = getFilteredCards(selectedCategory).filter((c) => c[d.from] && c[d.to]);
    choiceSession.options = makeOptions(choiceSession.queue[choiceSession.index], pool, d.to);
    if (choiceSession.index >= choiceSession.queue.length) launchConfetti();
    render();
  });
}

function renderBuilder(main) {
  const card = builderSession.queue[builderSession.index];
  const controls = buildControlsBar({ showDirections: false });

  if (!card) {
    main.innerHTML = `${controls}
      <div class="quiz-card" style="text-align:center;padding:3rem 1.5rem;">
        <h2 style="font-family:var(--font-display);margin:0 0 8px;">Builder complete</h2>
        <p style="color:var(--muted-strong);margin:0 0 20px;">You assembled full Ukrainian sentences.</p>
        <button id="restartBuilder" class="btn btn-primary" type="button">Build more sentences</button>
      </div>`;
    bindControlsBar(() => { startBuilderSession(); render(); });
    document.getElementById('restartBuilder')?.addEventListener('click', () => { startBuilderSession(); render(); });
    return;
  }

  const promptIt = card.exampleIt || '';
  const promptEn = card.exampleEn || '';
  const pct = Math.round((builderSession.index / Math.max(1, builderSession.queue.length)) * 100);

  main.innerHTML = `${controls}
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;color:var(--muted-strong);font-size:0.9rem;">
      <span>Sentence ${builderSession.index + 1} of ${builderSession.queue.length}</span>
      <span>Tap tiles to build the Ukrainian sentence</span>
    </div>
    <div class="progress-bar" style="margin-bottom:1.25rem;"><div class="progress-fill" style="width:${pct}%;"></div></div>

    <div class="quiz-card">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <span class="pill pill-gold">Build in Ukrainian</span>
        <button type="button" class="btn btn-ghost btn-sm" id="speakTargetBtn">Hear sentence</button>
      </div>
      ${promptIt ? `<div class="card-translation" style="margin:14px 0 4px;"><span class="lang-tag">IT</span> ${esc(promptIt)}</div>` : ''}
      ${promptEn ? `<div style="color:var(--muted-strong);margin-bottom:14px;"><span class="lang-tag">EN</span> ${esc(promptEn)}</div>` : ''}

      <div class="tile-zone" aria-label="Your assembled sentence">
        ${builderSession.placed.length
          ? builderSession.placed
              .map((t, idx) => `<button type="button" class="word-tile placed" data-remove-tile="${idx}">${esc(t.text)}</button>`)
              .join('')
          : `<span style="color:var(--muted);font-size:0.92rem;">Tap Ukrainian word tiles below...</span>`}
      </div>

      <div class="tile-bank" style="margin-top:14px;" aria-label="Available word tiles">
        ${builderSession.tiles
          .map((t) => `<button type="button" class="word-tile ${t.used ? 'used' : ''}" data-add-tile="${esc(t.id)}" ${t.used || builderSession.feedback ? 'disabled' : ''}>${esc(t.text)}</button>`)
          .join('')}
      </div>

      <div style="display:flex;gap:10px;margin-top:18px;flex-wrap:wrap;">
        ${!builderSession.feedback ? `
          <button id="checkBuilderBtn" class="btn btn-primary" type="button" ${builderSession.placed.length ? '' : 'disabled'}>Check sentence</button>
          <button id="clearBuilderBtn" class="btn btn-ghost" type="button">Clear</button>
        ` : `
          <button id="nextBuilderBtn" class="btn btn-gold" type="button">Next sentence →</button>
        `}
      </div>

      ${builderSession.feedback ? `
        <div class="feedback-banner ${builderSession.feedback.status}" style="margin-top:16px;">
          <div>
            <strong>${builderSession.feedback.status === 'correct' ? 'Correct' : builderSession.feedback.status === 'close' ? 'Almost' : 'Compare with the target'}</strong>
            <div style="margin-top:4px;">${esc(card.exampleUk)}</div>
          </div>
        </div>` : ''}
    </div>
  `;

  bindControlsBar(() => { startBuilderSession(); render(); });
  document.getElementById('speakTargetBtn')?.addEventListener('click', () => speak(card.exampleUk, 'uk-UA'));
  main.querySelectorAll('[data-add-tile]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tile = builderSession.tiles.find((t) => t.id === btn.dataset.addTile);
      if (tile && !tile.used) {
        tile.used = true;
        builderSession.placed.push(tile);
        render();
      }
    });
  });
  main.querySelectorAll('[data-remove-tile]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (builderSession.feedback) return;
      const idx = Number(btn.dataset.removeTile);
      const [removed] = builderSession.placed.splice(idx, 1);
      if (removed) removed.used = false;
      render();
    });
  });
  document.getElementById('clearBuilderBtn')?.addEventListener('click', () => {
    builderSession.tiles.forEach((t) => { t.used = false; });
    builderSession.placed = [];
    render();
  });
  document.getElementById('checkBuilderBtn')?.addEventListener('click', () => {
    const attempt = builderSession.placed.map((t) => t.text).join(' ');
    const res = gradeTranslation(attempt, card.exampleUk);
    builderSession.feedback = res;
    logProgress({ cardId: card.id, quality: res.status === 'correct' ? 4 : res.status === 'close' ? 3 : 1, xpGain: res.status === 'correct' ? 18 : 6, correct: res.status !== 'incorrect' });
    render();
  });
  document.getElementById('nextBuilderBtn')?.addEventListener('click', () => {
    builderSession.index += 1;
    setupBuilderCard();
    if (builderSession.index >= builderSession.queue.length) launchConfetti();
    render();
  });
}

function renderAiCoach(main) {
  const promptItem = AI_PROMPTS[aiState.promptIndex % AI_PROMPTS.length];
  const s = { ...DEFAULT_SETTINGS, ...(state.settings || {}) };

  main.innerHTML = `
    <div class="ai-box">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:10px;">
        <div>
          <span class="pill pill-blue">Optional LLM Writing Coach</span>
          <h2 style="margin:8px 0 4px;font-family:var(--font-display);font-size:1.5rem;">${esc(promptItem.title)}</h2>
        </div>
        <button id="nextAiPrompt" class="btn btn-secondary btn-sm" type="button">↻ Another challenge</button>
      </div>
      <p style="margin:0 0 8px;color:var(--muted-strong);">${esc(promptItem.prompt)}</p>
      <p style="margin:0 0 14px;font-size:0.86rem;color:var(--muted);">Example inspiration: <em>${esc(promptItem.reference)}</em></p>

      <label for="aiAnswer" style="display:block;font-weight:600;margin-bottom:6px;">Your Ukrainian sentence(s)</label>
      <textarea id="aiAnswer" class="textarea" rows="3" placeholder="Наприклад: Доброго ранку! Одну каву, будь ласка...">${esc(aiState.userAnswer)}</textarea>

      <div style="display:flex;gap:10px;margin-top:12px;flex-wrap:wrap;">
        <button id="copyAiPromptBtn" class="btn btn-gold" type="button">Copy prompt</button>
        <button id="callAiApiBtn" class="btn btn-primary" type="button" ${aiState.loading ? 'disabled' : ''}>
          ${aiState.loading ? 'Checking…' : 'Verify with configured API'}
        </button>
      </div>

      ${aiState.generatedPrompt ? `
        <div style="margin-top:14px;">
          ${aiState.generatedPrompt !== aiState.sourcePrompt
            ? '<p style="margin:0 0 6px;font-size:0.88rem;color:var(--muted-strong);">Clipboard is unavailable — select the prompt below to copy it.</p>'
            : ''}
          <strong style="font-size:0.88rem;">Prompt ready to paste into any LLM chat:</strong>
          <pre class="prompt-preview">${esc(aiState.generatedPrompt)}</pre>
        </div>` : ''}

      ${aiState.error ? `<div class="feedback-banner incorrect" style="margin-top:14px;">${esc(aiState.error)}</div>` : ''}
      ${aiState.apiResult ? `<div class="feedback-banner correct" style="margin-top:14px;white-space:pre-wrap;">${esc(aiState.apiResult)}</div>` : ''}
    </div>

    <div class="quiz-card" style="margin-top:1.5rem;">
      <h3 style="margin:0 0 6px;font-family:var(--font-display);">API settings (optional)</h3>
      <p style="margin:0 0 14px;color:var(--muted);font-size:0.88rem;">
        Stored only in your browser's localStorage. Works with any OpenAI-compatible endpoint (Mistral API, OpenAI, or Ollama at <code>http://localhost:11434/v1</code>).
      </p>
      <div class="settings-grid">
        <div>
          <label for="cfgUrl" style="display:block;font-size:0.85rem;margin-bottom:4px;">Base URL</label>
          <input id="cfgUrl" class="answer-input" type="text" value="${esc(s.llmBaseUrl)}" placeholder="https://api.mistral.ai/v1" />
        </div>
        <div>
          <label for="cfgModel" style="display:block;font-size:0.85rem;margin-bottom:4px;">Model</label>
          <input id="cfgModel" class="answer-input" type="text" value="${esc(s.llmModel)}" placeholder="mistral-small-latest" />
        </div>
        <div>
          <label for="cfgKey" style="display:block;font-size:0.85rem;margin-bottom:4px;">API Key (optional for Ollama)</label>
          <input id="cfgKey" class="answer-input" type="password" value="${esc(s.llmApiKey)}" placeholder="Leave blank for local Ollama" />
        </div>
      </div>
      <div style="margin-top:12px;">
        <button id="saveAiCfg" class="btn btn-secondary btn-sm" type="button">Save API settings</button>
      </div>
    </div>
  `;

  document.getElementById('aiAnswer')?.addEventListener('input', (e) => { aiState.userAnswer = e.target.value; });
  document.getElementById('nextAiPrompt')?.addEventListener('click', () => {
    aiState.promptIndex = (aiState.promptIndex + 1) % AI_PROMPTS.length;
    aiState.apiResult = '';
    aiState.error = '';
    aiState.generatedPrompt = '';
    aiState.sourcePrompt = '';
    render();
  });
  document.getElementById('saveAiCfg')?.addEventListener('click', () => {
    state.settings = {
      ...state.settings,
      llmBaseUrl: document.getElementById('cfgUrl').value.trim() || DEFAULT_SETTINGS.llmBaseUrl,
      llmModel: document.getElementById('cfgModel').value.trim() || DEFAULT_SETTINGS.llmModel,
      llmApiKey: document.getElementById('cfgKey').value.trim(),
    };
    saveState(state);
    showToast('API settings saved.');
  });
  document.getElementById('copyAiPromptBtn')?.addEventListener('click', async () => {
    const prompt = buildLlmVerificationPrompt({
      taskPrompt: promptItem.prompt,
      userAnswer: aiState.userAnswer.trim() || '(no answer typed yet)',
      direction: 'Italian/English → Ukrainian',
      reference: promptItem.reference,
    });
    aiState.generatedPrompt = prompt;
    aiState.sourcePrompt = prompt;
    try {
      await navigator.clipboard.writeText(prompt);
      showToast('Copied to clipboard.');
    } catch {
      aiState.sourcePrompt = '';
      showToast('Prompt generated below — select and copy.');
    }
    render();
  });
  document.getElementById('callAiApiBtn')?.addEventListener('click', async () => {
    const ans = aiState.userAnswer.trim();
    if (!ans) {
      showToast('Type a Ukrainian sentence first.');
      return;
    }
    const baseUrl = (state.settings?.llmBaseUrl || DEFAULT_SETTINGS.llmBaseUrl).replace(/\/+$/, '');
    const model = state.settings?.llmModel || DEFAULT_SETTINGS.llmModel;
    const apiKey = state.settings?.llmApiKey || '';
    const prompt = buildLlmVerificationPrompt({
      taskPrompt: promptItem.prompt,
      userAnswer: ans,
      direction: 'Italian/English → Ukrainian',
      reference: promptItem.reference,
    });
    aiState.loading = true;
    aiState.error = '';
    aiState.apiResult = '';
    render();
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      const resp = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.3,
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${await resp.text()}`);
      const data = await resp.json();
      aiState.apiResult = data.choices?.[0]?.message?.content || JSON.stringify(data, null, 2);
      logProgress({ cardId: `ai-${aiState.promptIndex}`, quality: 3, xpGain: 20, correct: true });
    } catch (err) {
      aiState.error = `Could not reach ${baseUrl}/chat/completions (${err.message}). You can still use "Copy prompt" without a key.`;
    } finally {
      aiState.loading = false;
      render();
    }
  });
}

function renderAlphabet(main) {
  main.innerHTML = `
    <div style="margin-bottom:16px;">
      <h2 style="margin:0 0 6px;font-family:var(--font-display);font-size:1.5rem;">Ukrainian alphabet (33 letters)</h2>
      <p style="margin:0;color:var(--muted-strong);">Select a letter to hear its example word. Letters Ґ, Є, Ї, and Ь are distinctively Ukrainian.</p>
    </div>
    <div class="alphabet-grid">
      ${CYRILLIC_ALPHABET.map((l) => {
        const isSpecial = ['Ґ', 'Є', 'Ї', 'Ь'].includes(l.upper);
        return `
          <button type="button" class="letter-card ${isSpecial ? 'special' : ''}" data-speak-letter="${esc(l.exampleUk)}">
            <div style="font-size:1.75rem;font-weight:700;font-family:var(--font-display);">${esc(l.upper)} ${esc(l.lower)}</div>
            <div style="color:var(--blue-strong);font-weight:600;margin:4px 0;">${esc(l.sound)}</div>
            <div style="font-size:0.95rem;">${esc(l.exampleUk)}</div>
            <div style="font-size:0.78rem;color:var(--muted);">${esc(l.exampleTranslit)} · ${esc(l.exampleEn)}</div>
            ${l.note ? `<div style="font-size:0.75rem;color:var(--muted-strong);margin-top:4px;">${esc(l.note)}</div>` : ''}
          </button>`;
      }).join('')}
    </div>
  `;
  main.querySelectorAll('[data-speak-letter]').forEach((btn) =>
    btn.addEventListener('click', () => speak(btn.dataset.speakLetter, 'uk-UA'))
  );
}

function renderDeck(main) {
  const deck = getFullDeck();
  const q = deckFilter.search.trim().toLowerCase();
  const filtered = deck.filter((c) => {
    const matchCat = deckFilter.category === 'all' || c.category === deckFilter.category;
    const matchQ =
      !q ||
      [c.uk, c.it, c.en, c.translit].some((v) => String(v || '').toLowerCase().includes(q));
    return matchCat && matchQ;
  });

  main.innerHTML = `
    <div class="quiz-card" style="margin-bottom:1.5rem;">
      <h2 style="margin:0 0 6px;font-family:var(--font-display);font-size:1.35rem;">Import an Anki deck (.txt / .tsv / .csv)</h2>
      <p style="margin:0 0 12px;color:var(--muted-strong);font-size:0.9rem;">
        Paste rows or choose a file. Supports <strong>2 columns</strong> (Ukrainian, Italian/English) or <strong>3+ columns</strong> (Ukrainian, Italian, English[, Transliteration, Example UK, IT, EN]).
      </p>
      <textarea id="ankiPaste" class="textarea" rows="4" placeholder="сонечко&#9;piccolo sole&#9;little sun&#9;SO-nech-ko"></textarea>
      <div style="display:flex;gap:10px;margin-top:10px;flex-wrap:wrap;align-items:center;">
        <button id="importAnkiBtn" class="btn btn-primary" type="button">Import pasted cards</button>
        <label class="btn btn-secondary" style="cursor:pointer;">
          Upload file
          <input id="ankiFile" type="file" accept=".txt,.tsv,.csv" style="display:none;" />
        </label>
        <button id="exportTsvBtn" class="btn btn-gold" type="button">Export deck for Anki (.tsv)</button>
        <button id="resetProgressBtn" class="btn btn-ghost btn-sm" type="button" style="margin-left:auto;">Reset progress</button>
      </div>
    </div>

    <div class="session-bar">
      <input id="deckSearch" class="answer-input" style="max-width:340px;" type="search" placeholder="Search Ukrainian, Italian, English…" value="${esc(deckFilter.search)}" />
      <select id="deckCat" class="answer-input" style="max-width:220px;">
        <option value="all"${deckFilter.category === 'all' ? ' selected' : ''}>All (${deck.length})</option>
        ${getAllCategories().map((c) => `<option value="${esc(c.id)}"${deckFilter.category === c.id ? ' selected' : ''}>${esc(c.label)}</option>`).join('')}
      </select>
      <span style="color:var(--muted);font-size:0.88rem;margin-left:auto;">Showing ${filtered.length} cards</span>
    </div>

    <div class="table-wrap">
      <table class="vocab-table">
        <thead>
          <tr>
            <th>Ukrainian</th>
            <th>Transliteration</th>
            <th>Italian</th>
            <th>English</th>
            <th>Level</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${filtered
            .slice(0, 200)
            .map(
              (c) => `
              <tr>
                <td><strong>${esc(c.uk)}</strong></td>
                <td style="color:var(--muted-strong);">${esc(c.translit || '')}</td>
                <td>${esc(c.it || '')}</td>
                <td>${esc(c.en || '')}</td>
                <td><span class="pill pill-blue">${esc(c.level || 'custom')}</span></td>
                <td><button type="button" class="icon-btn btn-sm" data-speak-row="${esc(c.uk)}" aria-label="Pronounce" title="Pronounce">Listen</button></td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;

  document.getElementById('importAnkiBtn')?.addEventListener('click', () => {
    const raw = document.getElementById('ankiPaste').value;
    const imported = parseAnkiDelimited(raw, { defaultCategory: 'custom' });
    if (!imported.length) {
      showToast('No valid cards found — use tab, comma, or semicolon separated rows.');
      return;
    }
    const existingIds = new Set((state.customCards || []).map((c) => c.id));
    const unique = imported.map((c, idx) => ({
      ...c,
      id: existingIds.has(c.id) ? `anki-${Date.now()}-${idx}` : c.id,
      level: 'custom',
    }));
    state.customCards = [...(state.customCards || []), ...unique];
    saveState(state);
    showToast(`Imported ${unique.length} cards into "My Anki Cards".`, 'gold');
    render();
  });

  document.getElementById('ankiFile')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const area = document.getElementById('ankiPaste');
    if (area) area.value = text;
    document.getElementById('importAnkiBtn')?.click();
  });

  document.getElementById('exportTsvBtn')?.addEventListener('click', () => {
    const tsv = exportDeckAsTsv(deck);
    const blob = new Blob([tsv], { type: 'text/tab-separated-values;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'soloveiko-ukrainian-deck.tsv';
    a.click();
    URL.revokeObjectURL(url);
    showToast('Exported soloveiko-ukrainian-deck.tsv');
  });

  document.getElementById('resetProgressBtn')?.addEventListener('click', () => {
    if (!confirm('Reset all study progress and XP? (Your imported Anki cards will be kept.)')) return;
    const keepCustom = state.customCards || [];
    const keepSettings = state.settings || { ...DEFAULT_SETTINGS };
    state = { ...loadState(), cards: {}, xp: 0, streak: 0, lastStudyDate: null, todayCount: 0, todayDate: null, totalReviewed: 0, totalCorrect: 0, unlockedBadges: [], customCards: keepCustom, settings: keepSettings };
    saveState(state);
    updateHud();
    showToast('Progress reset.');
    render();
  });

  document.getElementById('deckSearch')?.addEventListener('input', (e) => {
    deckFilter.search = e.target.value;
    render();
    document.getElementById('deckSearch')?.focus();
  });
  document.getElementById('deckCat')?.addEventListener('change', (e) => {
    deckFilter.category = e.target.value;
    render();
  });
  main.querySelectorAll('[data-speak-row]').forEach((btn) =>
    btn.addEventListener('click', () => speak(btn.dataset.speakRow, 'uk-UA'))
  );
}

// ── Boot & Keyboard Shortcuts ──────────────────────────────────────────────
function init() {
  applyTheme(state.settings?.theme || 'light');
  updateHud();

  document.getElementById('brandHome')?.addEventListener('click', () => navigate('home'));
  document.getElementById('themeToggle')?.addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    state.settings = { ...state.settings, theme: next };
    saveState(state);
    applyTheme(next);
  });
  document.querySelectorAll('.nav-tab').forEach((tab) => {
    tab.addEventListener('click', () => navigate(tab.dataset.view));
  });

  window.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    if (currentView === 'practice' && practiceMode === 'flashcards') {
      if (e.code === 'Space') {
        e.preventDefault();
        flashSession.flipped = !flashSession.flipped;
        render();
      } else if (flashSession.flipped && ['1', '2', '3', '4'].includes(e.key)) {
        document.querySelector(`[data-rate="${e.key}"]`)?.click();
      }
    }
  });

  render();
}

init();
