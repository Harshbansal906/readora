/**
 * READORA — Core Editorial Application Engine
 * "A Journal of Long-Form Thought"
 * Plain Vanilla JS · Print-Inspired Reading Platform
 */

// Escape text before injecting into HTML to strictly prevent XSS
function esc(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Localization & Indian Regional Standards
let currentLang = localStorage.getItem('readora_lang') || 'en';
const translations = { en: {}, hi: {} };

async function loadTranslations() {
  try {
    const cachedEn = sessionStorage.getItem('readora_i18n_en');
    const cachedHi = sessionStorage.getItem('readora_i18n_hi');
    if (cachedEn && cachedHi) {
      translations.en = JSON.parse(cachedEn);
      translations.hi = JSON.parse(cachedHi);
      return;
    }
    const [enRes, hiRes] = await Promise.all([
      fetch('/locales/en.json'),
      fetch('/locales/hi.json')
    ]);
    if (enRes.ok) {
      translations.en = await enRes.json();
      try { sessionStorage.setItem('readora_i18n_en', JSON.stringify(translations.en)); } catch (e) {}
    }
    if (hiRes.ok) {
      translations.hi = await hiRes.json();
      try { sessionStorage.setItem('readora_i18n_hi', JSON.stringify(translations.hi)); } catch (e) {}
    }
  } catch (e) {}
}

function t(key, fallback = '') {
  const dict = translations[currentLang] || translations.en || {};
  return dict[key] || fallback || key;
}

function setLanguage(lang) {
  currentLang = lang === 'hi' ? 'hi' : 'en';
  localStorage.setItem('readora_lang', currentLang);
  document.documentElement.setAttribute('lang', currentLang);
  if (window.readoraApp) {
    window.readoraApp.render();
  }
}

function parseUtcDateClient(utcDateStr) {
  if (!utcDateStr) return null;
  if (utcDateStr instanceof Date) return isNaN(utcDateStr.getTime()) ? null : utcDateStr;
  const raw = String(utcDateStr).trim();
  if (!raw) return null;
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(raw)) {
    const d = new Date(raw);
    return isNaN(d.getTime()) ? null : d;
  }
  const isoLike = new Date(raw.replace(' ', 'T') + 'Z');
  if (!isNaN(isoLike.getTime())) return isoLike;
  const fallback = new Date(raw);
  return isNaN(fallback.getTime()) ? null : fallback;
}

// Indian Date formatting: relative under 7 days, full date in IST (Asia/Kolkata) for older
function formatIndianDate(utcDateStr) {
  if (!utcDateStr) return '';
  const d = parseUtcDateClient(utcDateStr);
  if (!d) return String(utcDateStr);
  const now = new Date();
  const diffSec = Math.floor((now.getTime() - d.getTime()) / 1000);
  const locale = currentLang === 'hi' ? 'hi-IN' : 'en-IN';

  if (diffSec < 60) return currentLang === 'hi' ? 'अभी' : 'Just now';
  if (diffSec < 3600) {
    const min = Math.max(1, Math.floor(diffSec / 60));
    try {
      const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
      return rtf.format(-min, 'minute');
    } catch (e) {
      return `${min} min ago`;
    }
  }
  if (diffSec < 86400) {
    const hours = Math.max(1, Math.floor(diffSec / 3600));
    try {
      const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
      return rtf.format(-hours, 'hour');
    } catch (e) {
      return `${hours} hours ago`;
    }
  }
  if (diffSec < 86400 * 7) {
    const days = Math.max(1, Math.floor(diffSec / 86400));
    try {
      const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
      return rtf.format(-days, 'day');
    } catch (e) {
      return `${days} days ago`;
    }
  }

  try {
    const dtf = new Intl.DateTimeFormat(locale, {
      timeZone: 'Asia/Kolkata',
      day: 'numeric',
      month: 'short',
      year: 'numeric'
    });
    return dtf.format(d);
  } catch (e) {
    return d.toLocaleDateString();
  }
}

function formatMessageTimeIST(utcDateStr) {
  if (!utcDateStr) return '';
  const d = parseUtcDateClient(utcDateStr);
  if (!d) return '';
  try {
    return d.toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    });
  } catch (e) {
    return d.toLocaleTimeString();
  }
}

function formatIndianNumber(num) {
  if (num === null || num === undefined || isNaN(num)) return '0';
  const locale = currentLang === 'hi' ? 'hi-IN' : 'en-IN';
  try {
    return new Intl.NumberFormat(locale).format(num);
  } catch (e) {
    return String(num);
  }
}

// Allow secure web links and safe image data URIs
function safeUrl(url) {
  const u = String(url || '').trim();
  if (/^https?:\/\//i.test(u)) return u;
  if (/^data:image\/(jpeg|png|webp|gif);base64,[a-z0-9+/=]+$/i.test(u)) return u;
  return '';
}

function profileLink(target) {
  let identifier = '';
  if (target && typeof target === 'object') {
    identifier = target.id || target.user_id || target.author_id || target.handle || '';
  } else {
    identifier = target || '';
  }
  return '#/u/' + encodeURIComponent(String(identifier).trim());
}

function renderAvatarBadge(user, sizePx = 28, fontSize = '0.72rem') {
  const name = (user && (user.name || user.author)) || 'Reader';
  const avatarUrl = user && (user.avatar_url || user.author_avatar_url);
  const initials = (user && (user.avatar || user.author_avatar)) ||
    name.split(/\s+/).filter(Boolean).map(n => n[0]).join('').substring(0, 2).toUpperCase() || 'RD';
  const validUrl = avatarUrl && (/^(\/uploads\/|https?:\/\/)/i.test(String(avatarUrl)) || safeUrl(avatarUrl)) ? String(avatarUrl) : '';
  if (validUrl) {
    return `<img src="${esc(validUrl)}" alt="${esc(name)}" class="inline-avatar-badge" style="width:${sizePx}px; height:${sizePx}px;" />`;
  }
  return `<span class="inline-avatar-badge" style="width:${sizePx}px; height:${sizePx}px; font-size:${fontSize};">${esc(initials)}</span>`;
}

// Editorial Markdown Formatter
function renderSafeMarkdown(str) {
  if (!str) return '';
  let html = esc(str);

  // Headings
  let hCount = 0;
  html = html.replace(/^### (.*$)/gim, (_, t) => `<h3 id="heading-${++hCount}">${t}</h3>`);
  html = html.replace(/^## (.*$)/gim, (_, t) => `<h2 id="heading-${++hCount}">${t}</h2>`);
  html = html.replace(/^# (.*$)/gim, (_, t) => `<h2 id="heading-${++hCount}">${t}</h2>`);

  // Blockquotes
  html = html.replace(/^\&gt; (.*$)/gim, '<blockquote>$1</blockquote>');

  // Code blocks & inline code
  html = html.replace(/```([\s\S]*?)```/gm, '<pre><code>$1</code></pre>');
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');

  // Bold & Italic
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');

  // Links
  html = html.replace(/\[([^\]]+)\]\((https?:\/\/[^\)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer" style="color:var(--accent); text-decoration:underline;">$1</a>');

  // Lists
  html = html.replace(/^\s*-\s+(.*$)/gim, '<li style="margin-left: 1.5rem; list-style-type: disc;">$1</li>');
  html = html.replace(/^\s*\d+\.\s+(.*$)/gim, '<li style="margin-left: 1.5rem; list-style-type: decimal;">$1</li>');

  // Paragraph breaks
  html = html.replace(/\n\n+/g, '</p><p>');
  html = '<p>' + html + '</p>';
  html = html.replace(/<p><\/p>/g, '');

  return html;
}

// Curated realistic default essays with distinct authors and plausible dates
const DEFAULT_POSTS = [
  {
    id: 'post_solitude_1',
    type: 'article',
    author_id: 'usr_julian',
    author: 'Julian Mercer',
    handle: '@jmercer',
    avatar: 'JM',
    title: 'The Architecture of Solitude: Why Deep Work Demands an Unconnected Mind',
    subtitle: 'On the gradual erosion of continuous attention, and how the physical layout of our thinking spaces shapes the literature we produce.',
    content: `In an era defined by constant telemetry and reflexive notifications, the quiet room has become an endangered sanctuary.

## The Quiet Space as an Instrument of Thought
When Montaigne retreated to his tower library in the Dordogne, surrounded by circular stone walls lined with Greek and Latin volumes, he was not escaping reality—he was constructing an instrument calibrated for sustained thought.

> "We must reserve a back-shop, all our own, entirely free, wherein to establish our true liberty and principal retreat and solitude."

The modern workspace, by contrast, is architected around maximum permeability. Glass partitions, open-plan bullpens, and the infinite ambient chatter of digital channels do not merely interrupt us; they dismantle the fragile scaffolding of prolonged contemplation.

## The Tyranny of the Rapid Answer
When every message demands an instantaneous response, the mind naturally shifts towards shallower, lower-stakes hypotheses. Ideas that require forty minutes of silent gestation before their contradictions become clear are discarded in favor of conclusions that can be communicated in a sentence or two.

To produce work that endures beyond the news cycle, one must deliberately court silence. The door must shut; the Wi-Fi must be severed; the blank page must be granted its rightful, terrifying expanse.`,
    excerpt: 'On the gradual erosion of continuous attention, and how the physical layout of our thinking spaces shapes the literature we produce.',
    category: 'Philosophy',
    readTime: '11 min read',
    timestamp: '3 days ago',
    likes: 142,
    bookmarks: 86,
    views: 1840,
    coverImage: ''
  },
  {
    id: 'post_feed_2',
    type: 'article',
    author_id: 'usr_elena',
    author: 'Elena Vance',
    handle: '@elenavance',
    avatar: 'EV',
    title: 'Against the Feed: In Defense of the Long Sentence and the Slow Journal',
    subtitle: 'How the brevity of modern social interfaces rewires cognitive habits toward immediate affirmation rather than sustained contemplation.',
    content: `The feed is designed for cadence, not depth. It rewards the punchline, the grievance, and the visual shock.

## The Disappearance of Subordinate Clauses
Notice how seldom one encounters a compound-complex sentence online. The grammatical subordination required to balance conflicting ideas—"Although X appears undeniable at first glance, the historical precedent of Y suggests that Z remains unresolved"—has been flattened into bumper-sticker declarative assertions.

When we reduce our syntax, we reduce the complexity of the thoughts we are capable of holding. A slow journal, printed or read on calm paper, allows a writer to wander through nuance without the anxious anticipation of a like counter.`,
    excerpt: 'How the brevity of modern social interfaces rewires cognitive habits toward immediate affirmation rather than sustained contemplation.',
    category: 'Culture',
    readTime: '8 min read',
    timestamp: '5 days ago',
    likes: 98,
    bookmarks: 64,
    views: 1210,
    coverImage: ''
  },
  {
    id: 'post_subtle_3',
    type: 'article',
    author_id: 'usr_aris',
    author: 'Dr. Aris Thorne',
    handle: '@aristhorne',
    avatar: 'AT',
    title: 'Subtle Systems: Designing Software That Does Not Demand Your Glance',
    subtitle: 'A manifesto for calm technology, tactile typography, and interfaces inspired by paper bindings rather than casino mechanics.',
    content: `Software used to be a tool that sat quietly in the drawer until called upon. Today, it behaves like an anxious puppy, constantly vibrating against the wrist and clamoring for attention.

## Principles of Quiet Technology
1. **Never notify unless the house is burning.** If an event can wait twelve hours without catastrophe, it does not belong in a push alert.
2. **Respect the visual field.** Interfaces should possess the low-contrast dignity of a printed ledger or a hardcover book.
3. **Finishable states.** A software tool should have an end. When you finish reading an essay, there should be whitespace—not an infinite vortex of algorithmic recommendations.`,
    excerpt: 'A manifesto for calm technology, tactile typography, and interfaces inspired by paper bindings rather than casino mechanics.',
    category: 'Design',
    readTime: '14 min read',
    timestamp: '1 week ago',
    likes: 215,
    bookmarks: 140,
    views: 3420,
    coverImage: ''
  },
  {
    id: 'post_proof_4',
    type: 'article',
    author_id: 'usr_maya',
    author: 'Maya Lin-Desai',
    handle: '@mayalin',
    avatar: 'ML',
    title: 'The Quiet Craft of Proof: Mathematics as a Literary Tradition',
    subtitle: 'Beyond utilitarian computation lies a three-thousand-year-old dialogue of prose, aesthetics, and deductive elegance.',
    content: `We are taught in secondary school that mathematics is about finding the answer. But mathematicians know that the answer is trivial; it is the path of proof—the rhetorical architecture—that matters.

A proof is an essay written under the strictest conceivable stylistic constraints. Euclid, Fermat, and Noether were stylists as much as logicians, crafting demonstrations whose beauty lies in the absolute economy of their assumptions.`,
    excerpt: 'Beyond utilitarian computation lies a three-thousand-year-old dialogue of prose, aesthetics, and deductive elegance.',
    category: 'Science',
    readTime: '12 min read',
    timestamp: '2 weeks ago',
    likes: 83,
    bookmarks: 49,
    views: 950,
    coverImage: ''
  },
  {
    id: 'post_memory_5',
    type: 'article',
    author_id: 'usr_kaelen',
    author: 'Kaelen Rowe',
    handle: '@krowe',
    avatar: 'KR',
    title: 'Memory Palaces in the Digital Age: Where Do Our Epiphanies Go?',
    subtitle: 'Notes on archiving personal marginalia, the tactile permanence of print, and how we retrieve forgotten insights.',
    content: `The common complaint about digital reading is that one forgets what was read within forty-eight hours. The lack of spatial orientation—the inability to say "that passage was on the lower left of a verso page about two-thirds through the volume"—deprives human memory of its primary mnemonic hook.

To combat this, the serious reader must cultivate the discipline of the commonplace book, transcribing sentences by hand or maintaining an intentional, search-indexed digital archive.`,
    excerpt: 'Notes on archiving personal marginalia, the tactile permanence of print, and how we retrieve forgotten insights.',
    category: 'Technology',
    readTime: '7 min read',
    timestamp: '3 weeks ago',
    likes: 120,
    bookmarks: 91,
    views: 1600,
    coverImage: ''
  },
  {
    id: 'post_venice_6',
    type: 'article',
    author_id: 'usr_claire',
    author: 'Claire Delacroix',
    handle: '@cdelacroix',
    avatar: 'CD',
    title: 'The Translators of Venice: How Renaissance Typographers Created the Modern Book',
    subtitle: 'Aldus Manutius, italic script, and the pocket octavo that democratized scholarship across Europe.',
    content: `In 1501, in a bustling print shop overlooking a Venetian canal, Aldus Manutius released an edition of Virgil that would alter the history of reading.

Prior to Manutius, books were massive folio volumes meant to be read standing up at lecterns. Manutius invented the pocket-sized octavo, paired with an elegant slanted cursive type cut by Francesco Griffo—the first italic font—allowing scholars to carry classical poetry in a coat pocket on a walk across the Piazza San Marco.`,
    excerpt: 'Aldus Manutius, italic script, and the pocket octavo that democratized scholarship across Europe.',
    category: 'History',
    readTime: '16 min read',
    timestamp: '4 weeks ago',
    likes: 174,
    bookmarks: 112,
    views: 2200,
    coverImage: ''
  }
];

// Curated topics fallback with volume counts (refreshed from live posts when backend responds)
const DEFAULT_TOPICS = [
  { name: 'Philosophy', count: 48, pct: 85 },
  { name: 'Culture', count: 36, pct: 65 },
  { name: 'Technology', count: 29, pct: 52 },
  { name: 'Design', count: 24, pct: 42 },
  { name: 'Science', count: 18, pct: 32 },
  { name: 'History', count: 15, pct: 27 }
];

class ReadoraApp {
  constructor() {
    this.token = localStorage.getItem('readora_token') || null;
    this.currentUser = this.loadUser();
    this.posts = [];
    this.writers = [];
    this.writersLoaded = false;
    this.pendingLikes = new Set();
    this.pendingBookmarks = new Set();
    this.topics = DEFAULT_TOPICS;
    this.currentFilter = 'all';
    this.activeSearchQuery = '';
    this.isBackendAvailable = false;
    this.route = { name: 'home' };
    this.authHydrated = false;
    this.authReqSeq = 0;
    this.sessionExpiryNotified = false;
    this.navSeq = 1;
    this.visitedNavIds = new Set([1]);
    this.currentNavId = 1;
    this.scrollPositions = new Map();
    this.currentRouteKey = null;
    this.connectionsState = {
      tab: 'connections',
      connections: [],
      incoming: [],
      outgoing: [],
      discovered: [],
      query: ''
    };

    // DOM Elements
    this.postsContainer = document.getElementById('posts-stream');
    this.leadContainer = document.getElementById('editorial-lead-section');
    this.trendingContainer = document.getElementById('editorial-trending-grid');
    this.topicsContainer = document.getElementById('trending-topics-list');
    this.writersContainer = document.getElementById('featured-creators-list');
    this.searchInput = document.getElementById('search-input');
    this.readerModal = document.getElementById('read-article-modal');
    this.readerContainer = document.getElementById('read-article-container');
    this.writeModal = document.getElementById('write-article-modal');
    this.aiPanel = document.getElementById('ai-chat-panel');
    this.toast = document.getElementById('toast');

    this.init();
  }

  init() {
    if ('scrollRestoration' in window.history) {
      window.history.scrollRestoration = 'manual';
    }
    if (!window.history.state || typeof window.history.state.readoraNavId !== 'number') {
      try {
        window.history.replaceState({ ...(window.history.state || {}), readoraNavId: this.currentNavId }, '');
      } catch (e) {}
    } else {
      this.currentNavId = window.history.state.readoraNavId;
      this.navSeq = Math.max(this.navSeq, this.currentNavId);
      this.visitedNavIds.add(this.currentNavId);
    }

    document.documentElement.setAttribute('lang', currentLang);
    this.initTheme();
    this.initTabFromUrl();
    this.bindEvents();
    this.updateUserUI();
    this.renderProfileDropdown();
    this.render();
    this.handleRoute({ isHistoryTraversal: false, targetScrollY: 0, skipScroll: true });

    // Hydrate authoritative session state immediately (handles cookie-based Google OAuth redirects & refreshes)
    this.refreshAuthState().then(() => {
      this.initNotifications();
      this.initMessagesBadge();
      this.syncPostsWithBackend();
      this.fetchFeaturedWriters();
    });

    loadTranslations().then(() => {
      if (currentLang === 'hi') this.render();
    });

    let scrollSaveTimer = null;
    window.addEventListener('scroll', () => {
      if (scrollSaveTimer) clearTimeout(scrollSaveTimer);
      scrollSaveTimer = setTimeout(() => this.saveCurrentScrollPosition(), 60);
    }, { passive: true });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.refreshAuthState({ force: true, fromLifecycle: true });
        this.pollNotifications();
        this.pollMessagesBadge();
        if (this.activeChatConvId) {
          this.pollActiveChat(this.activeChatConvId);
        }
      }
    });

    window.addEventListener('pageshow', (e) => {
      if (e.persisted) {
        this.onLocationNavigation(true);
      }
      this.refreshAuthState({ force: true, fromLifecycle: true });
    });

    window.addEventListener('storage', (e) => {
      if (e.key === 'readora_token' || e.key === 'readora_current_user') {
        this.token = localStorage.getItem('readora_token') || null;
        this.currentUser = this.loadUser();
        this.updateUserUI();
        this.renderProfileDropdown();
        this.refreshAuthState({ force: true });
      }
    });

    window.addEventListener('hashchange', () => this.onLocationNavigation(false));
    window.addEventListener('popstate', () => this.onLocationNavigation(true));
  }

  saveCurrentScrollPosition() {
    if (this.currentNavId !== null && this.currentNavId !== undefined) {
      const y = window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0;
      this.scrollPositions.set(this.currentNavId, y);
    }
  }

  onLocationNavigation(fromPopState = false) {
    const routeKey = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (this.currentRouteKey === routeKey && fromPopState) {
      return;
    }

    // Sync query-param filter when returning to home feed
    const params = new URLSearchParams(window.location.search);
    const tab = params.get('tab') || 'all';
    if (this.currentFilter !== tab) {
      this.currentFilter = tab;
      const filterBar = document.getElementById('editorial-filter-bar');
      if (filterBar) {
        filterBar.querySelectorAll('.filter-text-btn').forEach(b => {
          b.classList.toggle('active', (b.dataset.filter || '').toLowerCase() === tab.toLowerCase());
        });
      }
      this.render();
    }

    const stateNavId = window.history.state && typeof window.history.state.readoraNavId === 'number'
      ? window.history.state.readoraNavId
      : null;

    if (stateNavId !== null && this.visitedNavIds.has(stateNavId)) {
      if (stateNavId !== this.currentNavId) {
        this.saveCurrentScrollPosition();
        this.currentNavId = stateNavId;
      }
      const savedY = this.scrollPositions.get(stateNavId) || 0;
      this.currentRouteKey = routeKey;
      this.handleRoute({ isHistoryTraversal: true, targetScrollY: savedY });
      return;
    }

    // New forward navigation (or new hash entry)
    this.saveCurrentScrollPosition();
    const newNavId = ++this.navSeq;
    this.visitedNavIds.add(newNavId);
    this.currentNavId = newNavId;
    try {
      window.history.replaceState({ ...(window.history.state || {}), readoraNavId: newNavId }, '');
    } catch (e) {}
    this.currentRouteKey = routeKey;
    this.handleRoute({ isHistoryTraversal: false, targetScrollY: 0 });
  }

  applyNavigationScroll(navCtx = {}) {
    if (navCtx.skipScroll) return;
    const targetY = navCtx.isHistoryTraversal ? Math.max(0, Number(navCtx.targetScrollY || 0)) : 0;
    requestAnimationFrame(() => {
      window.scrollTo({ top: targetY, left: 0, behavior: 'auto' });
      this.saveCurrentScrollPosition();
    });
  }

  initTabFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const tab = params.get('tab');
    if (tab) {
      this.currentFilter = tab;
      const filterBar = document.getElementById('editorial-filter-bar');
      if (filterBar) {
        filterBar.querySelectorAll('.filter-text-btn').forEach(b => {
          b.classList.toggle('active', (b.dataset.filter || '').toLowerCase() === tab.toLowerCase());
        });
      }
    }
  }

  handlePopState() {
    this.onLocationNavigation(true);
  }

  setTabFilter(tab) {
    this.saveCurrentScrollPosition();
    this.currentFilter = tab;
    const url = new URL(window.location);
    url.hash = '#/';
    if (tab === 'all') {
      url.searchParams.delete('tab');
    } else {
      url.searchParams.set('tab', tab);
    }
    const newNavId = ++this.navSeq;
    this.visitedNavIds.add(newNavId);
    this.currentNavId = newNavId;
    window.history.pushState({ readoraNavId: newNavId }, '', url);
    this.currentRouteKey = `${url.pathname}${url.search}${url.hash}`;

    const filterBar = document.getElementById('editorial-filter-bar');
    if (filterBar) {
      filterBar.querySelectorAll('.filter-text-btn').forEach(b => {
        b.classList.toggle('active', (b.dataset.filter || '').toLowerCase() === tab.toLowerCase());
      });
    }
    this.handleRoute({ isHistoryTraversal: false, targetScrollY: 0, skipScroll: true });
    this.render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  get apiBase() {
    return window.location.protocol === 'file:' ? 'http://localhost:5000' : '';
  }

  getCsrfToken() {
    const match = document.cookie.match(/(?:^|;\s*)readora_csrf=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  }

  authHeaders(includeJson = true) {
    const headers = {};
    if (includeJson) headers['Content-Type'] = 'application/json';
    if (this.token) headers['Authorization'] = `Bearer ${this.token}`;
    const csrf = this.getCsrfToken();
    if (csrf) headers['X-CSRF-Token'] = csrf;
    return headers;
  }

  loadLocalPosts() {
    const saved = localStorage.getItem('readora_posts');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch (e) {}
    }
    return DEFAULT_POSTS;
  }

  saveLocalPosts() {
    try {
      localStorage.setItem('readora_posts', JSON.stringify(this.posts));
    } catch (e) {}
  }

  loadUser() {
    const saved = localStorage.getItem('readora_current_user');
    if (saved) {
      try { return JSON.parse(saved); } catch (e) {}
    }
    return null;
  }

  async refreshAuthState(options = {}) {
    if (this.authPromise && !options.force) {
      return this.authPromise;
    }

    const reqSeq = ++this.authReqSeq;
    const run = async () => {
      try {
        const meRes = await fetch(`${this.apiBase}/api/auth/me`, {
          headers: this.authHeaders(),
          credentials: 'include',
          cache: 'no-store'
        });

        if (reqSeq !== this.authReqSeq) return this.currentUser;

        if (meRes.ok) {
          const meData = await meRes.json();
          if (meData.success && meData.user) {
            if (meData.user.onboarding_completed === false) {
              window.location.href = '/onboarding';
              return meData.user;
            }
            // If cookie auth succeeded, discard any stale localStorage Bearer token
            if (meData.authType === 'cookie' && this.token) {
              this.token = null;
              localStorage.removeItem('readora_token');
            }
            const prevUserId = this.currentUser ? this.currentUser.id : null;
            const prevHandle = this.currentUser ? this.currentUser.handle : null;
            const firstHydration = !this.authHydrated;
            this.authHydrated = true;
            this.sessionExpiryNotified = false;
            this.currentUser = meData.user;
            localStorage.setItem('readora_current_user', JSON.stringify(meData.user));
            this.updateUserUI();
            this.renderProfileDropdown();

            if (firstHydration || prevUserId !== meData.user.id || prevHandle !== meData.user.handle) {
              this.syncPostsWithBackend();
              this.fetchFeaturedWriters();
              this.render();
              this.handleRoute({ skipScroll: true });
              this.initNotifications();
              this.initMessagesBadge();
            }
            return meData.user;
          }
        } else if (meRes.status === 401) {
          const hadUser = Boolean(this.token || this.currentUser);
          this.authHydrated = true;
          this.token = null;
          this.currentUser = null;
          localStorage.removeItem('readora_token');
          localStorage.removeItem('readora_current_user');
          this.updateUserUI();
          this.renderProfileDropdown();
          if (hadUser) {
            if (!this.sessionExpiryNotified) {
              this.sessionExpiryNotified = true;
              this.showToast('Your session has expired. Please log in again.');
            }
            this.syncPostsWithBackend();
            this.fetchFeaturedWriters();
            this.render();
            this.handleRoute({ skipScroll: true });
          }
        }
      } catch (e) {
        // Ignore transient network errors or aborted fetches during navigation without logging user out
      }
      this.authHydrated = true;
      return this.currentUser;
    };

    const p = run().finally(() => {
      if (this.authPromise === p) {
        this.authPromise = null;
      }
    });
    this.authPromise = p;
    return p;
  }

  async syncPostsWithBackend() {
    try {
      const res = await fetch(`${this.apiBase}/api/posts`, {
        headers: this.authHeaders(),
        credentials: 'include',
        cache: 'no-store'
      });
      if (res.ok) {
        const data = await res.json();
        if (data.success && Array.isArray(data.posts)) {
          this.posts = data.posts;
          this.isBackendAvailable = true;
          this.render();
          return;
        }
      }
    } catch (err) {
      // Offline fallback below
    }
    if (!this.isBackendAvailable && this.posts.length === 0) {
      this.posts = this.loadLocalPosts();
      this.render();
    }
  }

  async fetchFeaturedWriters() {
    try {
      const res = await fetch(`${this.apiBase}/api/posts/featured-creators`, {
        headers: this.authHeaders(),
        credentials: 'include',
        cache: 'no-store'
      });
      if (res.ok) {
        const data = await res.json();
        if (data.success && Array.isArray(data.creators)) {
          this.writers = data.creators;
          this.writersLoaded = true;
          this.renderWriters();
          return;
        }
      }
    } catch (err) {}
    this.writersLoaded = true;
    this.renderWriters();
  }

  async syncWithBackend() {
    await Promise.all([this.refreshAuthState(), this.syncPostsWithBackend(), this.fetchFeaturedWriters()]);
  }

  updateUserUI() {
    const badge = document.getElementById('user-profile-badge');
    const avatar = document.getElementById('user-avatar-text');
    const nameLabel = document.getElementById('user-display-name');
    const modNavBtn = document.getElementById('nav-moderation-btn');

    if (this.currentUser) {
      const initials = this.currentUser.avatar || (this.currentUser.name || 'CR').substring(0, 2).toUpperCase();
      if (avatar) avatar.textContent = initials;
      if (nameLabel) nameLabel.textContent = (this.currentUser.name || this.currentUser.handle || 'Profile').split(' ')[0];
      if (badge) badge.title = `${this.currentUser.name} (${this.currentUser.handle})`;
      if (modNavBtn) modNavBtn.style.display = this.currentUser.is_admin ? '' : 'none';
    } else {
      if (avatar) avatar.textContent = '·';
      if (nameLabel) nameLabel.textContent = 'Account';
      if (badge) badge.title = 'Login to READORA';
      if (modNavBtn) modNavBtn.style.display = 'none';
    }
    this.renderAccountSafetyBanner();
  }

  renderAccountSafetyBanner() {
    const banner = document.getElementById('account-safety-banner');
    if (!banner) return;
    if (!this.currentUser) {
      banner.style.display = 'none';
      banner.innerHTML = '';
      return;
    }

    const status = this.currentUser.moderation_status || 'active';
    const restrictedUntil = this.currentUser.restricted_until ? new Date(this.currentUser.restricted_until) : null;
    const isRestricted = restrictedUntil && !isNaN(restrictedUntil.getTime()) && restrictedUntil.getTime() > Date.now();

    if (status === 'active' && !isRestricted) {
      banner.style.display = 'none';
      banner.innerHTML = '';
      return;
    }

    let severityClass = 'severity-medium';
    let heading = 'Account Safety Warning';
    let detail = this.currentUser.suspension_reason || 'Please review READORA community guidelines before posting.';

    if (isRestricted) {
      heading = 'Posting Temporarily Restricted';
      detail = `Due to repeated policy violations, posting/messaging is restricted until ${restrictedUntil.toLocaleString()}.`;
    } else if (status === 'temporarily_suspended') {
      severityClass = 'severity-high';
      const untilTxt = this.currentUser.suspended_until ? ` until ${new Date(this.currentUser.suspended_until).toLocaleString()}` : '';
      heading = `Account Temporarily Suspended${untilTxt}`;
    } else if (status === 'permanently_banned') {
      severityClass = 'severity-critical';
      heading = 'Account Permanently Banned';
    }

    banner.className = `account-safety-banner ${severityClass}`;
    banner.style.display = 'flex';
    banner.innerHTML = `
      <div>
        <div style="font-weight:600; font-size:0.9rem; color:var(--accent);">${esc(heading)}</div>
        <div style="font-size:0.84rem; color:var(--ink-secondary); margin-top:0.15rem;">${esc(detail)}</div>
      </div>
      <div style="display:flex; gap:0.5rem; align-items:center;">
        <button type="button" class="btn-secondary-quiet" style="font-size:0.82rem; padding:0.4rem 0.8rem;"
                onclick="window.readoraApp.openAppealModal()">
          Appeal / Review Status
        </button>
      </div>
    `;
  }

  showModerationFeedback(message, moderationData, targetElId = null) {
    const cleanMsg = message || 'This action could not be completed due to community safety guidelines.';
    const sev = moderationData && moderationData.severity ? ` [${String(moderationData.severity).toUpperCase()}]` : '';
    const extraHint = moderationData && moderationData.severity === 'low'
      ? ' Please edit your content and try again.'
      : (moderationData && (moderationData.userStatus === 'temporarily_suspended' || moderationData.userStatus === 'permanently_banned')
        ? ' Your account access has been restricted; you can submit an appeal from Account Safety.'
        : '');

    if (targetElId) {
      const box = document.getElementById(targetElId);
      if (box) {
        box.style.display = 'block';
        box.innerHTML = `<strong>Safety Notice${esc(sev)}:</strong> ${esc(cleanMsg + extraHint)}`;
      }
    }

    this.showToast(cleanMsg);
    if (moderationData && (moderationData.userStatus === 'temporarily_suspended' || moderationData.userStatus === 'permanently_banned' || moderationData.restrictedUntil)) {
      this.refreshAuthState({ force: true });
    }
  }

  setProfileDropdownOpen(isOpen) {
    const badge = document.getElementById('user-profile-badge');
    const dropdown = document.getElementById('user-profile-dropdown');
    if (!dropdown) return;
    dropdown.classList.toggle('open', isOpen);
    dropdown.setAttribute('aria-hidden', String(!isOpen));
    if (badge) badge.setAttribute('aria-expanded', String(isOpen));
  }

  renderProfileDropdown() {
    const dropdown = document.getElementById('user-profile-dropdown');
    if (!dropdown) return;

    if (this.currentUser) {
      const profileHref = profileLink(this.currentUser.id || this.currentUser.handle || this.currentUser.name || '');
      dropdown.innerHTML = `
        <div class="profile-dropdown-header">
          <div class="profile-dropdown-name">${esc(this.currentUser.name || 'READORA Member')}</div>
          <div class="profile-dropdown-handle">${esc(this.currentUser.handle || '')}</div>
          ${this.currentUser.email ? `<div class="profile-dropdown-email">${esc(this.currentUser.email)}</div>` : ''}
        </div>
        <a href="${esc(profileHref)}" class="profile-dropdown-item" id="btn-dropdown-view-profile" role="menuitem">
          <span>View Profile</span>
        </a>
        <a href="#/connections" class="profile-dropdown-item" id="btn-dropdown-connections" role="menuitem">
          <span>Connections &amp; Requests</span>
        </a>
        <a href="#/settings" class="profile-dropdown-item" id="btn-dropdown-settings" role="menuitem">
          <span>Settings</span>
        </a>
        ${this.currentUser.is_admin ? `
          <a href="#/moderation" class="profile-dropdown-item" id="btn-dropdown-moderation" role="menuitem">
            <span>Moderation Dashboard</span>
          </a>
        ` : ''}
        <button type="button" class="profile-dropdown-item profile-dropdown-item-danger" id="btn-dropdown-logout" role="menuitem">
          <span>Sign Out</span>
        </button>
      `;

      const viewProf = document.getElementById('btn-dropdown-view-profile');
      if (viewProf) viewProf.addEventListener('click', () => this.setProfileDropdownOpen(false));
      const connLink = document.getElementById('btn-dropdown-connections');
      if (connLink) connLink.addEventListener('click', () => this.setProfileDropdownOpen(false));
      const settingsLink = document.getElementById('btn-dropdown-settings');
      if (settingsLink) settingsLink.addEventListener('click', () => this.setProfileDropdownOpen(false));
      const modLink = document.getElementById('btn-dropdown-moderation');
      if (modLink) modLink.addEventListener('click', () => this.setProfileDropdownOpen(false));
      const logoutBtn = document.getElementById('btn-dropdown-logout');
      if (logoutBtn) {
        logoutBtn.addEventListener('click', () => this.logout());
      }
    } else {
      dropdown.innerHTML = `
        <div class="profile-dropdown-guest-note">
          Sign in with Google to publish essays, follow writers, and join conversations.
        </div>
        <a href="login.html" class="profile-dropdown-item profile-dropdown-item-primary" id="btn-dropdown-login" role="menuitem">
          <span>Login to READORA</span>
        </a>
        <a href="account.html" class="profile-dropdown-item" id="btn-dropdown-signup" role="menuitem" style="justify-content:center;">
          <span>Create account</span>
        </a>
      `;
    }
  }

  async logout() {
    try {
      await fetch(`${this.apiBase}/api/auth/logout`, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include'
      });
    } catch (e) {}

    this.token = null;
    this.currentUser = null;
    localStorage.removeItem('readora_token');
    localStorage.removeItem('readora_current_user');

    this.setProfileDropdownOpen(false);
    this.updateUserUI();
    this.renderProfileDropdown();

    const notifBadge = document.getElementById('notif-badge');
    const msgBadge = document.getElementById('msg-badge');
    const mobMsgBadge = document.getElementById('mob-msg-badge');
    if (notifBadge) notifBadge.style.display = 'none';
    if (msgBadge) msgBadge.style.display = 'none';
    if (mobMsgBadge) mobMsgBadge.style.display = 'none';

    this.render();
    this.handleRoute();
    this.syncPostsWithBackend();
    this.fetchFeaturedWriters();
    this.showToast('Signed out of READORA.');
  }

  initTheme() {
    const saved = localStorage.getItem('readora_theme') || 'light';
    this.applyTheme(saved);

    const toggleBtn = document.getElementById('btn-theme-toggle');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', () => {
        const current = document.documentElement.getAttribute('data-theme') || 'light';
        const next = current === 'dark' ? 'light' : 'dark';
        this.applyTheme(next);
      });
    }
  }

  applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    document.body.classList.toggle('dark-mode', theme === 'dark');
    localStorage.setItem('readora_theme', theme);

    const sun = document.getElementById('theme-toggle-icon-sun');
    const moon = document.getElementById('theme-toggle-icon-moon');
    if (sun && moon) {
      sun.style.display = theme === 'dark' ? 'block' : 'none';
      moon.style.display = theme === 'dark' ? 'none' : 'block';
    }
  }

  bindEvents() {
    // Search input with 250ms debounce & grouped dropdown (Phase 10)
    if (this.searchInput) {
      let timer = null;
      const dropdown = document.getElementById('search-results-dropdown');

      this.searchInput.addEventListener('input', (e) => {
        clearTimeout(timer);
        const query = e.target.value.trim();
        this.activeSearchQuery = query.toLowerCase();

        if (!query) {
          if (dropdown) dropdown.style.display = 'none';
          this.render();
          return;
        }

        timer = setTimeout(async () => {
          this.render();
          await this.executeGroupedSearch(query);
        }, 250);
      });

      // Close search dropdown on click outside
      document.addEventListener('click', (e) => {
        if (!e.target.closest('.header-search') && dropdown) {
          dropdown.style.display = 'none';
        }
      });
    }

    // Topic filter buttons (updates URL query string /?tab=...)
    const filterBar = document.getElementById('editorial-filter-bar');
    if (filterBar) {
      filterBar.addEventListener('click', (e) => {
        const btn = e.target.closest('.filter-text-btn');
        if (!btn) return;
        this.setTabFilter(btn.dataset.filter || 'all');
      });
    }

    // Primary Write Action in Header
    const writeBtn = document.getElementById('btn-open-write-article');
    if (writeBtn) {
      writeBtn.addEventListener('click', () => this.openWriteModal());
    }

    const mobWriteBtn = document.getElementById('mob-nav-write');
    if (mobWriteBtn) {
      mobWriteBtn.addEventListener('click', () => this.openWriteModal());
    }

    // Close modals cleanly (using history.back() when modal pushed a hash entry so Back/Forward stays natural)
    const closeActiveModals = () => {
      if (this.readerModal) this.readerModal.classList.remove('active');
      if (this.writeModal) this.writeModal.classList.remove('active');
      const notifModal = document.getElementById('notifications-modal');
      if (notifModal) notifModal.classList.remove('active');
      const callModal = document.getElementById('call-modal');
      if (callModal) callModal.classList.remove('active');
      const curHash = window.location.hash || '';
      if (/^#\/?(write|notifications|article|essay|post)/i.test(curHash)) {
        if (this.visitedNavIds && this.visitedNavIds.size > 1 && window.history.length > 1) {
          window.history.back();
        } else {
          window.location.hash = '#/';
        }
      }
    };

    document.querySelectorAll('.modal-close-btn').forEach(btn => {
      btn.addEventListener('click', closeActiveModals);
    });

    // Close modals on escape key
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const anyModal = document.querySelector('.modal-scrim.active, .reader-modal-canvas.active');
        if (anyModal) {
          closeActiveModals();
        }
      }
    });

    // Formatting toolbar buttons in editor
    document.querySelectorAll('.btn-format-cmd').forEach(btn => {
      btn.addEventListener('click', () => {
        const fmt = btn.dataset.format;
        if (fmt) this.applyFormatting(fmt);
      });
    });

    // Save draft button & on-blur autosave
    const saveDraftBtn = document.getElementById('btn-save-draft');
    if (saveDraftBtn) {
      saveDraftBtn.addEventListener('click', () => this.saveDraft(false));
    }

    // Write form submit
    const writeForm = document.getElementById('publish-article-form');
    if (writeForm) {
      writeForm.addEventListener('submit', (e) => this.handlePublishEssay(e));
    }

    // Word counter & on blur autosave in write modal
    const bodyInput = document.getElementById('article-body-input');
    if (bodyInput) {
      bodyInput.addEventListener('input', () => this.updateWordCount());
      bodyInput.addEventListener('blur', () => this.saveDraft(true));
    }

    // Notifications modal trigger
    const notifBtn = document.getElementById('btn-notifications');
    const notifModal = document.getElementById('notifications-modal');
    if (notifBtn && notifModal) {
      notifBtn.addEventListener('click', () => {
        if (window.location.hash !== '#/notifications') {
          window.location.hash = '#/notifications';
        } else {
          notifModal.classList.add('active');
          this.loadNotifications();
        }
      });
    }

    const markAllReadBtn = document.getElementById('btn-mark-all-read');
    if (markAllReadBtn) {
      markAllReadBtn.addEventListener('click', () => this.markAllNotificationsRead());
    }

    // Call controls
    const callMuteBtn = document.getElementById('btn-call-mute');
    if (callMuteBtn) callMuteBtn.addEventListener('click', () => this.toggleCallMute());

    const callVideoBtn = document.getElementById('btn-call-video');
    if (callVideoBtn) callVideoBtn.addEventListener('click', () => this.toggleCallVideo());

    const callEndBtn = document.getElementById('btn-call-end');
    if (callEndBtn) callEndBtn.addEventListener('click', () => this.endCall());

    const reportForm = document.getElementById('report-content-form');
    if (reportForm) {
      reportForm.addEventListener('submit', (e) => {
        e.preventDefault();
        this.submitReport();
      });
    }

    const appealForm = document.getElementById('submit-appeal-form');
    if (appealForm) {
      appealForm.addEventListener('submit', (e) => {
        e.preventDefault();
        this.submitAppeal();
      });
    }

    // AI Assistant Panel Toggle & Interactions
    const toggleAiBtn = document.getElementById('btn-toggle-ai-panel');
    const closeAiBtn = document.getElementById('btn-close-ai-panel');
    const minimizeAiBtn = document.getElementById('btn-minimize-ai-panel');
    const aiTriggerWrap = document.getElementById('readora-ai-trigger-wrap');
    const sendAiBtn = document.getElementById('btn-send-ai-chat');
    const aiInput = document.getElementById('ai-chat-input');
    const aiChipsWrap = document.getElementById('readora-ai-chips');

    const setAiPanelOpen = (isOpen) => {
      if (!this.aiPanel) return;
      this.aiPanel.classList.toggle('open', isOpen);
      this.aiPanel.setAttribute('aria-hidden', String(!isOpen));
      if (toggleAiBtn) toggleAiBtn.setAttribute('aria-expanded', String(isOpen));
      if (aiTriggerWrap) aiTriggerWrap.classList.toggle('panel-open', isOpen);
      if (isOpen && aiInput) {
        setTimeout(() => aiInput.focus(), 120);
      }
    };

    if (toggleAiBtn && this.aiPanel) {
      toggleAiBtn.addEventListener('click', () => {
        setAiPanelOpen(!this.aiPanel.classList.contains('open'));
      });
    }
    if (closeAiBtn && this.aiPanel) {
      closeAiBtn.addEventListener('click', () => setAiPanelOpen(false));
    }
    if (minimizeAiBtn && this.aiPanel) {
      minimizeAiBtn.addEventListener('click', () => setAiPanelOpen(false));
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.aiPanel && this.aiPanel.classList.contains('open')) {
        setAiPanelOpen(false);
      }
    });

    // AI Chat Input (auto-resize, Enter to send, Shift+Enter for newline, loading state)
    this.isAiLoading = false;
    this.updateAiInputState = () => {
      if (!sendAiBtn || !aiInput) return;
      const hasText = aiInput.value.trim().length > 0;
      sendAiBtn.disabled = this.isAiLoading || !hasText;
      sendAiBtn.classList.toggle('is-loading', this.isAiLoading);
      aiInput.disabled = this.isAiLoading;
      if (aiChipsWrap) {
        aiChipsWrap.querySelectorAll('.readora-ai-chip').forEach((chip) => {
          chip.disabled = this.isAiLoading;
        });
      }
    };

    const resizeAiInput = () => {
      if (!aiInput) return;
      aiInput.style.height = 'auto';
      aiInput.style.height = `${Math.min(aiInput.scrollHeight, 112)}px`;
    };

    const submitAiPrompt = (rawText) => {
      const text = (rawText || '').trim();
      if (!text || this.isAiLoading) return;
      if (aiChipsWrap) aiChipsWrap.classList.add('hidden');
      this.appendAiMessage('user', text);
      if (aiInput) {
        aiInput.value = '';
        resizeAiInput();
      }
      this.triggerAiResponse(text);
    };

    if (sendAiBtn && aiInput) {
      sendAiBtn.addEventListener('click', () => submitAiPrompt(aiInput.value));
      aiInput.addEventListener('input', () => {
        resizeAiInput();
        this.updateAiInputState();
      });
      aiInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          submitAiPrompt(aiInput.value);
        }
      });
      this.updateAiInputState();
    }

    if (aiChipsWrap) {
      aiChipsWrap.querySelectorAll('.readora-ai-chip').forEach((chip) => {
        chip.addEventListener('click', () => {
          const prompt = chip.getAttribute('data-prompt');
          if (prompt) submitAiPrompt(prompt);
        });
      });
    }

    // User badge click -> fetch current auth state & toggle profile dropdown
    const userBadge = document.getElementById('user-profile-badge');
    const profileDropdown = document.getElementById('user-profile-dropdown');
    if (userBadge && profileDropdown) {
      userBadge.addEventListener('click', async (e) => {
        e.stopPropagation();
        const willOpen = !profileDropdown.classList.contains('open');
        if (willOpen) {
          await this.refreshAuthState({ force: !this.currentUser });
          this.renderProfileDropdown();
        }
        this.setProfileDropdownOpen(willOpen);
      });

      document.addEventListener('click', (e) => {
        if (!e.target.closest('#user-profile-menu-wrap')) {
          this.setProfileDropdownOpen(false);
        }
      });

      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && profileDropdown.classList.contains('open')) {
          this.setProfileDropdownOpen(false);
        }
      });
    }

    // Mobile bottom bar Profile button -> navigate via hash so Back navigation stays intact
    const mobProfileBtn = document.getElementById('mob-nav-profile');
    if (mobProfileBtn) {
      mobProfileBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        if (!this.currentUser) {
          await this.refreshAuthState({ force: false });
        }
        if (this.currentUser) {
          window.location.hash = profileLink(this.currentUser.id || this.currentUser.handle);
        } else {
          window.location.hash = '#/profile';
        }
      });
    }
  }

  showToast(message) {
    if (!this.toast) return;
    const txt = document.getElementById('toast-text-content');
    if (txt) txt.textContent = message;
    this.toast.classList.add('visible');
    setTimeout(() => this.toast.classList.remove('visible'), 2800);
  }

  handleRoute(navCtx = {}) {
    const rawHash = window.location.hash || '';
    const hash = rawHash.replace(/\/$/, '');
    const m = /^#\/(u|profile)\/(.+)$/.exec(hash) || /^#(u|profile)\/(.+)$/.exec(hash);
    const artM = /^#\/(article|post|essay)\/(.+)$/.exec(hash) || /^#(article|post|essay)\/(.+)$/.exec(hash);
    const msgM = /^#\/(messages|message)(?:\/(.+))?$/.exec(hash) || /^#(messages|message)(?:\/(.+))?$/.exec(hash);
    const connM = /^#\/?(connections|requests)(?:\/(.+))?$/.exec(hash);

    // Preserve feed underlying view only for modal routes (article/write/notifications)
    const isModalOverlayRoute = Boolean(artM || hash === '#/write' || hash === '#write' || hash === '#/notifications' || hash === '#notifications');
    const prevBaseViewId = this.lastBaseViewId || 'feed-view';

    ['feed-view', 'explore-view', 'saved-view', 'dashboard-view', 'settings-view', 'profile-view', 'messages-view', 'connections-view', 'moderation-view'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.display = 'none';
    });

    if (!artM && this.readerModal) this.readerModal.classList.remove('active');
    if (hash !== '#/write' && hash !== '#write' && this.writeModal) this.writeModal.classList.remove('active');
    const notifModal = document.getElementById('notifications-modal');
    if (hash !== '#/notifications' && hash !== '#notifications' && notifModal) notifModal.classList.remove('active');

    if (!msgM || !msgM[2]) {
      this.stopActiveChatPolling();
    }

    if (artM) {
      const postId = decodeURIComponent(artM[2]);
      const baseEl = document.getElementById(prevBaseViewId) || document.getElementById('feed-view');
      if (baseEl) baseEl.style.display = 'block';
      this.openFullArticle(postId, { pushHash: false });
    } else if (hash === '#/profile' || hash === '#profile') {
      this.lastBaseViewId = 'profile-view';
      if (this.currentUser) {
        this.renderProfileView(this.currentUser.id || this.currentUser.handle, navCtx);
      } else {
        const profView = document.getElementById('profile-view');
        if (profView) {
          profView.style.display = 'block';
          profView.innerHTML = this.authHydrated ? `
            <div class="editorial-empty-state" style="padding: 3rem 1rem;">
              <h3 class="empty-state-title">Profile</h3>
              <p class="empty-state-text">Sign in to view your READORA profile and published essays.</p>
              <a href="login.html" class="empty-state-action" style="display:inline-block; margin-top:1rem; text-decoration:none;">Login to READORA →</a>
            </div>
          ` : `<p style="color:var(--ink-muted); padding:2rem 0;">Loading profile...</p>`;
        }
        this.applyNavigationScroll(navCtx);
      }
    } else if (m) {
      this.lastBaseViewId = 'profile-view';
      const identifier = decodeURIComponent(m[2]);
      this.renderProfileView(identifier, navCtx);
    } else if (connM) {
      this.lastBaseViewId = 'connections-view';
      const connTab = connM[2] ? decodeURIComponent(connM[2]) : (connM[1] === 'requests' ? 'received' : this.connectionsState.tab || 'connections');
      const connView = document.getElementById('connections-view');
      if (connView) connView.style.display = 'block';
      this.renderConnectionsView(connTab, navCtx);
    } else if (msgM) {
      this.lastBaseViewId = 'messages-view';
      const convId = msgM[2] ? decodeURIComponent(msgM[2]) : null;
      const msgView = document.getElementById('messages-view');
      if (msgView) msgView.style.display = 'block';
      this.renderMessagesView(convId, navCtx);
    } else if (hash === '#/explore' || hash === '#explore') {
      this.lastBaseViewId = 'explore-view';
      const exp = document.getElementById('explore-view');
      if (exp) exp.style.display = 'block';
      this.renderExplore();
      this.applyNavigationScroll(navCtx);
    } else if (hash === '#/saved' || hash === '#saved') {
      this.lastBaseViewId = 'saved-view';
      const saved = document.getElementById('saved-view');
      if (saved) saved.style.display = 'block';
      this.renderSaved(navCtx);
    } else if (hash === '#/settings' || hash === '#settings') {
      this.lastBaseViewId = 'settings-view';
      const sett = document.getElementById('settings-view');
      if (sett) sett.style.display = 'block';
      this.renderSettings();
      this.applyNavigationScroll(navCtx);
    } else if (hash === '#/moderation' || hash === '#moderation') {
      this.lastBaseViewId = 'moderation-view';
      const modView = document.getElementById('moderation-view');
      if (modView) modView.style.display = 'block';
      this.renderModerationView(navCtx);
    } else if (hash === '#/notifications' || hash === '#notifications') {
      const baseEl = document.getElementById(prevBaseViewId) || document.getElementById('feed-view');
      if (baseEl) baseEl.style.display = 'block';
      if (notifModal) {
        notifModal.classList.add('active');
        this.loadNotifications();
      }
    } else if (hash === '#/write' || hash === '#write') {
      const baseEl = document.getElementById(prevBaseViewId) || document.getElementById('feed-view');
      if (baseEl) baseEl.style.display = 'block';
      this.openWriteModal();
    } else {
      this.lastBaseViewId = 'feed-view';
      const feed = document.getElementById('feed-view');
      if (feed) feed.style.display = 'block';
      if (!isModalOverlayRoute) {
        this.applyNavigationScroll(navCtx);
      }
    }

    this.updateNavActive(hash);
  }

  updateNavActive(hash) {
    const home = document.getElementById('nav-home-btn');
    const explore = document.getElementById('nav-explore-btn');
    const connections = document.getElementById('nav-connections-btn');
    const saved = document.getElementById('nav-saved-btn');
    const settings = document.getElementById('nav-settings-btn');
    const moderation = document.getElementById('nav-moderation-btn');
    const messages = document.getElementById('nav-messages-btn');
    const mobMessages = document.getElementById('mob-nav-messages');

    if (home) home.classList.toggle('active', !hash || hash === '#/' || hash === '#' || hash === '#home' || hash === '#/write' || hash === '#/notifications');
    if (explore) explore.classList.toggle('active', hash === '#/explore' || hash === '#explore');
    if (connections) connections.classList.toggle('active', /^#\/?(connections|requests)/.test(hash));
    if (saved) saved.classList.toggle('active', hash === '#/saved' || hash === '#saved');
    if (settings) settings.classList.toggle('active', hash === '#/settings' || hash === '#settings');
    if (moderation) moderation.classList.toggle('active', hash === '#/moderation' || hash === '#moderation');
    if (messages) messages.classList.toggle('active', /^#\/?(messages|message)/.test(hash));
    if (mobMessages) mobMessages.classList.toggle('active', /^#\/?(messages|message)/.test(hash));
  }

  // ------------------------------------------------------------------------
  // TYPOGRAPHIC COVER GENERATOR (No Stock Photography)
  // ------------------------------------------------------------------------
  renderTypographicCover(title, author, category, isLead = false) {
    const initials = (author || 'CR').split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();
    if (isLead) {
      return `
        <div class="typographic-cover-box" onclick="window.readoraApp && window.readoraApp.openLeadArticle()">
          <div class="typographic-cover-label">READORA · JOURNAL ESSAY · ${esc(category || 'PHILOSOPHY')}</div>
          <div class="typographic-cover-title">“${esc(title)}”</div>
          <div class="typographic-cover-foot">
            <span>By ${esc(author)}</span>
            <span class="tabular-nums">${esc(category || 'ESSAY')}</span>
          </div>
        </div>
      `;
    }

    return `
      <div class="essay-card-thumb">
        <span class="essay-thumb-monogram">${esc(initials)}</span>
        <span class="essay-thumb-word">${esc(category || 'ESSAY')}</span>
      </div>
    `;
  }

  // ------------------------------------------------------------------------
  // RENDER LEAD ESSAY
  // ------------------------------------------------------------------------
  renderLeadEssay(lead) {
    if (!this.leadContainer || !lead) return;
    this.currentLeadId = lead.id;

    const hasCustomCover = lead.coverImage && safeUrl(lead.coverImage);
    const coverHtml = hasCustomCover
      ? `<div class="lead-essay-visual"><img src="${esc(lead.coverImage)}" width="800" height="450" style="width:100%; height:100%; max-height:360px; aspect-ratio:16/9; object-fit:cover; border:1px solid var(--rule);" alt="Essay Cover" fetchpriority="high" /></div>`
      : `<div class="lead-essay-visual">${this.renderTypographicCover(lead.title, lead.author, lead.category, true)}</div>`;

    const formattedDate = formatIndianDate(lead.createdAt || lead.timestamp);
    const isLiked = Boolean(lead.likedByUser);
    const isBookmarked = Boolean(lead.bookmarkedByUser);
    const likesCount = Number(lead.likes || 0);

    this.leadContainer.innerHTML = `
      <div class="lead-essay-body">
        <div class="lead-essay-topic">${esc(lead.category || 'Philosophy')}</div>
        <h2 class="lead-essay-title" onclick="window.readoraApp.openFullArticle('${esc(lead.id)}')">${esc(lead.title)}</h2>
        <p class="lead-essay-deck">${esc(lead.subtitle || lead.excerpt)}</p>
        ${coverHtml}
        <div class="lead-author-meta">
          <div class="lead-meta-line">
            <a class="author-avatar-link author-link" href="${profileLink({ id: lead.author_id, handle: lead.handle })}">
              ${renderAvatarBadge({ name: lead.author, avatar: lead.avatar, avatar_url: lead.author_avatar_url }, 24, '0.68rem')}
              <strong class="author-link-name">${esc(lead.author)}</strong>
            </a>
            <span class="essay-meta-dot">·</span>
            <span class="essay-date tabular-nums">${esc(formattedDate || 'Recently')}</span>
            <span class="essay-meta-dot">·</span>
            <span class="essay-readtime tabular-nums">${esc(lead.readTime || '8 min read')}</span>
          </div>
          <div style="display:flex; align-items:center; gap:0.65rem;">
            <button type="button" class="essay-action-like ${isLiked ? 'liked' : ''}"
                    title="${isLiked ? 'Unlike essay' : 'Like essay'}"
                    aria-pressed="${isLiked}"
                    onclick="event.stopPropagation(); window.readoraApp.toggleLike('${esc(lead.id)}')">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="${isLiked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.7"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>
              <span class="tabular-nums">${formatIndianNumber(likesCount)}</span>
            </button>
            <button type="button" class="essay-action-bookmark ${isBookmarked ? 'bookmarked' : ''}"
                    title="${isBookmarked ? 'Remove bookmark' : 'Bookmark essay'}"
                    aria-pressed="${isBookmarked}"
                    onclick="event.stopPropagation(); window.readoraApp.toggleBookmark('${esc(lead.id)}')">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="${isBookmarked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.6"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"></path></svg>
            </button>
            <button type="button" class="btn-lead-read" onclick="window.readoraApp.openFullArticle('${esc(lead.id)}')">
              <span>${esc(t('read_essay', 'Read essay'))}</span> ➔
            </button>
          </div>
        </div>
      </div>
    `;
  }

  openLeadArticle() {
    if (this.currentLeadId) {
      this.openFullArticle(this.currentLeadId);
    }
  }

  // ------------------------------------------------------------------------
  // RENDER FEED STREAM ITEMS
  // ------------------------------------------------------------------------
  renderPostCard(post) {
    const hasCustomCover = post.coverImage && safeUrl(post.coverImage);
    const thumbHtml = hasCustomCover
      ? `<img src="${esc(post.coverImage)}" class="essay-card-img-thumb" width="120" height="90" style="aspect-ratio:4/3;" alt="Thumb" loading="lazy" />`
      : this.renderTypographicCover(post.title, post.author, post.category, false);

    const isBookmarked = Boolean(post.bookmarkedByUser);
    const isLiked = Boolean(post.likedByUser);
    const likesCount = Number(post.likes || 0);
    const displayTitle = post.title || (post.type === 'thought' ? 'Thought Reflection' : 'Untitled');
    const formattedDate = formatIndianDate(post.createdAt || post.timestamp);

    return `
      <article class="essay-card" data-id="${esc(post.id)}">
        <div class="essay-card-main">
          <h3 class="essay-card-title" onclick="window.readoraApp.openFullArticle('${esc(post.id)}')">${esc(displayTitle)}</h3>
          <p class="essay-card-deck">${esc(post.subtitle || post.excerpt || post.content)}</p>
          <div class="essay-card-meta">
            <a class="author-avatar-link author-link" href="${profileLink({ id: post.author_id, handle: post.handle })}">
              ${renderAvatarBadge({ name: post.author, avatar: post.avatar, avatar_url: post.author_avatar_url }, 22, '0.62rem')}
              <span class="author-link-name">${esc(post.author)}</span>
            </a>
            <span class="essay-meta-dot">·</span>
            <span class="essay-date tabular-nums">${esc(formattedDate || 'Recently')}</span>
            <span class="essay-meta-dot">·</span>
            <span class="essay-readtime tabular-nums">${esc(post.readTime || '6 min read')}</span>
            <span class="essay-meta-dot">·</span>
            <span class="essay-topic-tag">${esc(post.category || 'General')}</span>

            <button type="button" class="essay-action-like ${isLiked ? 'liked' : ''}"
                    title="${isLiked ? 'Unlike essay' : 'Like essay'}"
                    aria-pressed="${isLiked}"
                    onclick="event.stopPropagation(); window.readoraApp.toggleLike('${esc(post.id)}')">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="${isLiked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.7"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>
              <span class="tabular-nums">${formatIndianNumber(likesCount)}</span>
            </button>

            <button type="button" class="essay-action-bookmark ${isBookmarked ? 'bookmarked' : ''}" 
                    title="${isBookmarked ? 'Remove bookmark' : 'Bookmark essay'}"
                    aria-pressed="${isBookmarked}"
                    onclick="event.stopPropagation(); window.readoraApp.toggleBookmark('${esc(post.id)}')">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="${isBookmarked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.6"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"></path></svg>
            </button>
            ${(!this.currentUser || this.currentUser.id !== post.author_id) ? `
              <button type="button" class="btn-report-inline" title="Report post"
                      onclick="event.stopPropagation(); window.readoraApp.openReportModal('${esc(post.type === 'image' ? 'image' : 'article')}', '${esc(post.id)}', '${esc(displayTitle)}')">
                🚩 Report
              </button>
            ` : ''}
          </div>
        </div>
        <div onclick="window.readoraApp.openFullArticle('${esc(post.id)}')">
          ${thumbHtml}
        </div>
      </article>
    `;
  }

  // ------------------------------------------------------------------------
  // RENDER SIDEBAR: TRENDING (01-05 in oxblood), TOPICS, WRITERS
  // ------------------------------------------------------------------------
  renderTrending() {
    if (!this.trendingContainer) return;
    // Deduplicate: ensure lead essay is never repeated in Trending
    const pool = this.posts.filter(p => p.id !== this.currentLeadId);
    const top5 = pool.slice(0, 5);

    this.trendingContainer.innerHTML = top5.map((post, idx) => {
      const num = String(idx + 1).padStart(2, '0');
      return `
        <div class="trending-essay-row" onclick="window.readoraApp.openFullArticle('${esc(post.id)}')">
          <span class="trending-num tabular-nums">${num}</span>
          <div class="trending-essay-content">
            <h4 class="trending-essay-title">${esc(post.title)}</h4>
            <div class="trending-essay-excerpt">${esc(post.subtitle || post.excerpt)}</div>
            <div class="trending-essay-byline">
              <a class="author-link" href="${profileLink({ id: post.author_id, handle: post.handle })}" onclick="event.stopPropagation();">${esc(post.author)}</a>
              · <span class="tabular-nums">${esc(post.readTime || '7 min read')}</span>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  renderTopics() {
    if (!this.topicsContainer) return;

    this.topicsContainer.innerHTML = this.topics.map(t => `
      <div class="topic-volume-row" onclick="window.readoraApp.filterByTopic('${esc(t.name)}')">
        <div class="topic-volume-header">
          <span class="topic-name-link">${esc(t.name)}</span>
          <span class="topic-count-num tabular-nums">${formatIndianNumber(t.count)} essays</span>
        </div>
        <div class="topic-bar-track">
          <div class="topic-bar-fill" style="width: ${t.pct}%;"></div>
        </div>
      </div>
    `).join('');
  }

  renderWriters() {
    if (!this.writersContainer) return;

    if (!this.writers || this.writers.length === 0) {
      this.writersContainer.innerHTML = `
        <p style="font-size:0.84rem; color:var(--ink-muted); padding:0.4rem 0;">
          ${this.writersLoaded ? 'No other registered writers yet.' : 'Loading writers...'}
        </p>
      `;
      return;
    }

    this.writersContainer.innerHTML = this.writers.map((w, idx) => {
      const followersLabel = w.readers || `${formatIndianNumber(Number(w.followers || 0))} ${Number(w.followers || 0) === 1 ? 'reader' : 'readers'}`;
      const connStatus = w.connectionStatus || (w.isFollowing ? 'friends' : 'none');
      let btnText = t('follow', 'Follow');
      let btnClass = 'btn-follow-text';
      let ariaLabel = `Follow ${w.name}`;
      if (connStatus === 'pending_outgoing') {
        btnText = 'Requested';
        btnClass = 'btn-follow-text following';
        ariaLabel = `Requested connection with ${w.name}. Click to cancel request.`;
      } else if (connStatus === 'pending_incoming') {
        btnText = 'Accept';
        ariaLabel = `Accept connection request from ${w.name}`;
      } else if (connStatus === 'friends') {
        btnText = 'Connected ✓';
        btnClass = 'btn-follow-text following';
        ariaLabel = `Connected with ${w.name}`;
      }

      return `
      <div class="writer-entry-row">
        <div class="writer-details">
          <a class="author-avatar-link writer-name" href="${profileLink({ id: w.id, handle: w.handle })}">
            ${renderAvatarBadge(w, 26, '0.7rem')}
            <span class="author-link-name">${esc(w.name)}</span>
          </a>
          <div class="writer-handle-meta">${esc(w.handle)} · <span class="tabular-nums">${esc(followersLabel)}</span></div>
        </div>
        <button type="button" class="${btnClass}" 
                aria-live="polite"
                aria-label="${esc(ariaLabel)}"
                onclick="window.readoraApp.toggleFollowWriter(${idx})">
          ${esc(btnText)}
        </button>
      </div>
      `;
    }).join('');
  }

  async toggleFollowWriter(idx) {
    const writer = this.writers[idx];
    if (!writer) return;

    if (!this.currentUser) {
      this.showToast('Please sign in to connect with writers.');
      return;
    }

    const targetUserId = writer.id;
    if (!targetUserId) return;
    const status = writer.connectionStatus || 'none';

    if (status === 'friends') {
      window.location.hash = profileLink({ id: targetUserId, handle: writer.handle });
      return;
    }

    try {
      let endpoint = `${this.apiBase}/api/friends/request`;
      let payload = { targetUserId };
      if (status === 'pending_outgoing') {
        endpoint = `${this.apiBase}/api/friends/cancel`;
      } else if (status === 'pending_incoming') {
        endpoint = `${this.apiBase}/api/friends/accept`;
        payload = { requesterId: targetUserId };
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include',
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (res.ok && data.success) {
        writer.connectionStatus = data.status || 'none';
        writer.isFollowing = writer.connectionStatus === 'friends';
        this.showToast(data.message || 'Connection updated.');
      } else {
        this.showToast(data.message || 'Action failed.');
      }
    } catch (e) {
      this.showToast('Network error while updating connection.');
    }
    this.renderWriters();
  }

  filterByTopic(topic) {
    this.setTabFilter(topic);
  }

  // ------------------------------------------------------------------------
  // PHASE 5: FOLLOWING FEED (Cursor-based pagination)
  // ------------------------------------------------------------------------
  async fetchFollowingFeed(loadMore = false) {
    if (!this.currentUser) {
      if (this.postsContainer) {
        this.postsContainer.innerHTML = `
          <div class="editorial-empty-state">
            <h4 class="empty-state-title">Sign in to view your feed</h4>
            <p class="empty-state-text">Sign in to read latest essays from writers and authors you follow.</p>
            <a href="login.html" class="empty-state-action" style="display:inline-block; margin-top:1rem; text-decoration:none;">Log In to Readora →</a>
          </div>
        `;
      }
      return;
    }

    let url = `${this.apiBase}/api/posts/following?limit=20`;
    if (loadMore && this.followingNextCursor) {
      url += `&cursor=${encodeURIComponent(this.followingNextCursor)}`;
    }

    try {
      const res = await fetch(url, { headers: this.authHeaders() });
      if (res.ok) {
        const data = await res.json();
        if (data.success) {
          this.followingNextCursor = data.nextCursor;
          if (loadMore) {
            this.followingPosts = [...(this.followingPosts || []), ...(data.posts || [])];
          } else {
            this.followingPosts = data.posts || [];
          }
          this.renderFollowingStream();
        }
      }
    } catch (e) {
      console.error('Failed to fetch following feed', e);
    }
  }

  renderFollowingStream() {
    if (!this.postsContainer) return;

    if (!this.followingPosts || this.followingPosts.length === 0) {
      this.postsContainer.innerHTML = `
        <div class="editorial-empty-state">
          <h4 class="empty-state-title">Your Following Feed is Quiet</h4>
          <p class="empty-state-text">You are not following anyone yet. Explore writers to find people whose essays you like.</p>
          <button type="button" class="empty-state-action" onclick="window.location.hash='#/explore'">
            Explore Writers & Topics →
          </button>
        </div>
      `;
      return;
    }

    let html = this.followingPosts.map(p => this.renderPostCard(p)).join('');
    if (this.followingNextCursor) {
      html += `
        <div style="text-align:center; padding:2rem 0;">
          <button type="button" id="btn-load-more-following" class="empty-state-action" onclick="window.readoraApp.fetchFollowingFeed(true)">
            Load more essays
          </button>
        </div>
      `;
    }
    this.postsContainer.innerHTML = html;
  }

  // ------------------------------------------------------------------------
  // MAIN RENDER PIPELINE
  // ------------------------------------------------------------------------
  render() {
    if (!this.postsContainer) return;

    if (this.currentFilter === 'following') {
      if (this.leadContainer) this.leadContainer.style.display = 'none';
      this.fetchFollowingFeed(false);
      this.renderTrending();
      this.renderTopics();
      this.renderWriters();
      return;
    }

    // Filter posts
    let filtered = this.posts.filter(p => {
      // Category / Topic filter
      if (this.currentFilter !== 'all') {
        if (this.currentFilter === 'saved' && !p.bookmarkedByUser) return false;
        if (this.currentFilter === 'following' && !p.isFollowingAuthor) return false;
        if (!['all', 'saved', 'following'].includes(this.currentFilter.toLowerCase())) {
          if ((p.category || '').toLowerCase() !== this.currentFilter.toLowerCase()) return false;
        }
      }

      // Search query
      if (this.activeSearchQuery) {
        const q = this.activeSearchQuery;
        const inTitle = (p.title || '').toLowerCase().includes(q);
        const inAuthor = (p.author || '').toLowerCase().includes(q);
        const inContent = (p.content || '').toLowerCase().includes(q);
        const inCategory = (p.category || '').toLowerCase().includes(q);
        if (!inTitle && !inAuthor && !inContent && !inCategory) return false;
      }

      return true;
    });

    // Populate Lead Essay (first long-form essay with title if on All filter without search query)
    let leadPost = null;
    if (this.currentFilter === 'all' && !this.activeSearchQuery && filtered.length > 0) {
      leadPost = filtered.find(p => (p.type === 'article' || !p.type) && p.title) || filtered[0];
      this.currentLeadId = leadPost ? leadPost.id : null;
      if (this.leadContainer && leadPost) {
        this.leadContainer.style.display = 'block';
        this.renderLeadEssay(leadPost);
      }
    } else {
      this.currentLeadId = null;
      if (this.leadContainer) {
        this.leadContainer.style.display = 'none';
      }
    }

    // Stream items (skip the lead if on 'all' without search so it is never repeated)
    const streamItems = leadPost
      ? filtered.filter(p => p.id !== leadPost.id)
      : filtered;

    if (streamItems.length === 0) {
      const message = this.currentFilter === 'saved'
        ? 'Your reading list is currently empty. Bookmark essays to return to them later.'
        : (this.activeSearchQuery
          ? 'No essays found matching your search. Try a different author, keyword, or topic.'
          : 'No essays on this topic yet. Be the first to write one.');

      this.postsContainer.innerHTML = `
        <div class="editorial-empty-state">
          <h4 class="empty-state-title">Quiet in this section</h4>
          <p class="empty-state-text">${esc(message)}</p>
          <button type="button" class="empty-state-action" onclick="window.readoraApp.openWriteModal()">
            Write an essay on this subject →
          </button>
        </div>
      `;
    } else {
      this.postsContainer.innerHTML = streamItems.map(p => this.renderPostCard(p)).join('');
    }

    // Sidebar widgets
    this.renderTrending();
    this.renderTopics();
    this.renderWriters();
  }

  // ------------------------------------------------------------------------
  // FULL ESSAY READER MODAL
  // ------------------------------------------------------------------------
  renderReaderCommentsList(post) {
    const comments = post.comments || [];
    if (comments.length === 0) {
      return '<p style="color:var(--ink-muted); font-size:0.88rem; margin-top:0.5rem;">No reflections yet. Be the first to share a thoughtful response.</p>';
    }
    return comments.map(c => {
      const canDelete = this.currentUser && (
        (c.user_id && c.user_id === this.currentUser.id) ||
        (post.author_id && post.author_id === this.currentUser.id)
      );
      const formattedTime = formatIndianDate(c.created_at) || 'Recently';
      const commentTarget = c.user_id || c.handle;
      const authorMarkup = commentTarget
        ? `<a class="author-avatar-link reader-comment-author author-link" href="${profileLink({ id: c.user_id, handle: c.handle })}">
             ${renderAvatarBadge({ name: c.author || c.name || 'Reader', avatar: c.avatar, avatar_url: c.avatar_url }, 22, '0.62rem')}
             <span class="author-link-name">${esc(c.author || c.name || 'Reader')}</span>
           </a>`
        : `<span class="reader-comment-author">${esc(c.author || c.name || 'Reader')}</span>`;
      return `
        <div class="reader-comment-entry" data-comment-id="${esc(c.id)}">
          <div class="reader-comment-author-row">
            ${authorMarkup}
            <div style="display:flex; align-items:center; gap:0.65rem;">
              <span class="essay-date tabular-nums">${esc(formattedTime)}</span>
              ${(!this.currentUser || this.currentUser.id !== c.user_id) ? `<button type="button" class="btn-report-inline" title="Report reflection" onclick="window.readoraApp.openReportModal('comment', '${esc(c.id)}', 'Comment by ${esc(c.author || c.name || 'Reader')}')">🚩 Report</button>` : ''}
              ${canDelete ? `<button type="button" class="btn-icon-quiet btn-delete-comment" style="font-size:0.75rem; color:var(--accent); padding:0.15rem 0.4rem;" onclick="window.readoraApp.deleteComment('${esc(post.id)}', '${esc(c.id)}')">Delete</button>` : ''}
            </div>
          </div>
          <div class="reader-comment-body">${esc(c.text)}</div>
        </div>
      `;
    }).join('');
  }

  renderReaderActionBar(post) {
    const isLiked = Boolean(post.likedByUser);
    const isBookmarked = Boolean(post.bookmarkedByUser);
    const likesCount = Number(post.likes || 0);
    const bookmarksCount = Number(post.bookmarks || 0);
    return `
      <div class="reader-engagement-bar" id="reader-engagement-bar">
        <button type="button" id="reader-btn-like" class="essay-action-like ${isLiked ? 'liked' : ''}"
                aria-pressed="${isLiked}"
                onclick="window.readoraApp.toggleLike('${esc(post.id)}')">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="${isLiked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.7"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>
          <span>${isLiked ? 'Liked' : 'Like'}</span>
          <span class="tabular-nums">(${formatIndianNumber(likesCount)})</span>
        </button>
        <button type="button" id="reader-btn-bookmark" class="essay-action-bookmark ${isBookmarked ? 'bookmarked' : ''}"
                aria-pressed="${isBookmarked}"
                onclick="window.readoraApp.toggleBookmark('${esc(post.id)}')">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="${isBookmarked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.6"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"></path></svg>
          <span>${isBookmarked ? 'Saved' : 'Save'}</span>
          <span class="tabular-nums">(${formatIndianNumber(bookmarksCount)})</span>
        </button>
        ${(!this.currentUser || this.currentUser.id !== post.author_id) ? `
          <button type="button" class="btn-report-inline" style="margin-left:auto;"
                  onclick="window.readoraApp.openReportModal('${esc(post.type === 'image' ? 'image' : 'article')}', '${esc(post.id)}', '${esc(post.title || 'Essay')}')">
            🚩 Report Content
          </button>
        ` : ''}
      </div>
    `;
  }

  async openFullArticle(postId, options = { pushHash: true }) {
    const targetHash = `#/article/${encodeURIComponent(postId)}`;
    if (options.pushHash !== false && window.location.hash !== targetHash) {
      window.location.hash = targetHash;
      return;
    }

    let post = this.posts.find(p => String(p.id) === String(postId));
    try {
      const res = await fetch(`${this.apiBase}/api/posts/single/${encodeURIComponent(postId)}`, {
        headers: this.authHeaders(),
        credentials: 'include',
        cache: 'no-store'
      });
      if (res.ok) {
        const d = await res.json();
        if (d && d.success && d.post) {
          post = d.post;
          const idx = this.posts.findIndex(p => String(p.id) === String(postId));
          if (idx >= 0) this.posts[idx] = post;
          else this.posts.unshift(post);
        }
      }
    } catch (e) {}

    if (!post) return;
    this.activeReaderPostId = post.id;

    if (!this.readerModal || !this.readerContainer) return;

    const navTitle = document.getElementById('reader-nav-title');
    if (navTitle) navTitle.textContent = post.title || 'Essay';

    const markdownHtml = renderSafeMarkdown(post.content || post.excerpt);
    const formattedDate = formatIndianDate(post.createdAt || post.timestamp) || 'Recently';

    this.readerContainer.innerHTML = `
      <article>
        <div class="reader-category-stamp">${esc(post.category || 'Essay')}</div>
        <h1 class="reader-main-title">${esc(post.title || (post.type === 'thought' ? 'Thought Reflection' : 'Essay'))}</h1>
        ${post.subtitle ? `<div class="reader-main-subtitle">${esc(post.subtitle)}</div>` : ''}

        <div class="reader-byline-bar">
          <div>
            By <a class="author-avatar-link reader-byline-author author-link" href="${profileLink({ id: post.author_id, handle: post.handle })}">
              ${renderAvatarBadge({ name: post.author, avatar: post.avatar, avatar_url: post.author_avatar_url }, 22, '0.62rem')}
              <span class="author-link-name">${esc(post.author)}</span>
            </a>
            <span class="essay-meta-dot">·</span>
            <span class="tabular-nums">${esc(formattedDate)}</span>
          </div>
          <div class="tabular-nums">
            ${esc(post.readTime || '8 min read')}
          </div>
        </div>

        <div class="reader-essay-content">
          ${markdownHtml}
        </div>

        ${this.renderReaderActionBar(post)}

        <div class="reader-discussion-section">
          <h3 class="reader-discussion-title">Reader Reflections &amp; Margin Notes</h3>
          ${this.currentUser ? `
            <div class="reader-comment-box">
              <textarea id="reader-comment-input" class="reader-comment-input" placeholder="Add a thoughtful reflection to this essay..."></textarea>
              <button type="button" id="btn-post-comment" class="btn-post-comment" onclick="window.readoraApp.addComment('${esc(post.id)}')">Post Reflection</button>
            </div>
          ` : `
            <div class="reader-comment-box" style="padding:1rem; border:1px solid var(--rule); border-radius:var(--radius-sm); display:flex; align-items:center; justify-content:space-between; gap:1rem; flex-wrap:wrap;">
              <span style="font-size:0.88rem; color:var(--ink-muted);">Sign in with Google to add reflections, like, or save this essay.</span>
              <a href="login.html" class="empty-state-action" style="text-decoration:none;">Login to READORA →</a>
            </div>
          `}

          <div class="reader-comments-stream" id="reader-comments-stream">
            ${this.renderReaderCommentsList(post)}
          </div>
        </div>
      </article>
    `;

    this.readerModal.classList.add('active');
    this.readerModal.scrollTo({ top: 0, behavior: 'instant' });

    // Record deduplicated article view
    fetch(`${this.apiBase}/api/posts/${encodeURIComponent(post.id)}/view`, {
      method: 'POST',
      headers: this.authHeaders(),
      credentials: 'include'
    }).catch(() => {});

    // Track scroll for reading progress bar
    const bar = document.getElementById('reading-progress-bar');
    this.readerModal.onscroll = () => {
      const st = this.readerModal.scrollTop;
      const sh = this.readerModal.scrollHeight - this.readerModal.clientHeight;
      if (bar && sh > 0) {
        const pct = Math.min(100, Math.max(0, (st / sh) * 100));
        bar.style.width = pct + '%';
      }
    };
  }

  async addComment(postId) {
    if (!this.currentUser) {
      this.showToast('Please sign in to post a reflection.');
      return;
    }

    const input = document.getElementById('reader-comment-input');
    const postBtn = document.getElementById('btn-post-comment');
    if (!input || !input.value.trim()) {
      this.showToast('Please write a reflection before posting.');
      return;
    }

    const text = input.value.trim();
    if (postBtn) {
      postBtn.disabled = true;
      postBtn.textContent = 'Posting...';
    }

    try {
      const res = await fetch(`${this.apiBase}/api/posts/${encodeURIComponent(postId)}/comment`, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include',
        body: JSON.stringify({ text })
      });
      const data = await res.json();

      if (res.ok && data.success && data.comment) {
        const enrichedComment = {
          ...data.comment,
          handle: data.comment.handle || (this.currentUser ? this.currentUser.handle : null),
          avatar: data.comment.avatar || (this.currentUser ? this.currentUser.avatar : null),
          avatar_url: data.comment.avatar_url || (this.currentUser ? this.currentUser.avatar_url : null)
        };
        const post = this.posts.find(p => String(p.id) === String(postId));
        if (post) {
          if (!Array.isArray(post.comments)) post.comments = [];
          post.comments.push(enrichedComment);
          const stream = document.getElementById('reader-comments-stream');
          if (stream) stream.innerHTML = this.renderReaderCommentsList(post);
        }
        input.value = '';
        this.showToast('Reflection posted.');
      } else {
        this.showModerationFeedback(data.message || 'Failed to post reflection.', data.moderation);
      }
    } catch (err) {
      this.showToast('Network error while posting reflection.');
    } finally {
      if (postBtn) {
        postBtn.disabled = false;
        postBtn.textContent = 'Post Reflection';
      }
    }
  }

  async deleteComment(postId, commentId) {
    if (!this.currentUser) {
      this.showToast('Please sign in to delete reflections.');
      return;
    }
    if (!confirm('Delete this reflection?')) return;

    try {
      const res = await fetch(`${this.apiBase}/api/posts/comments/${encodeURIComponent(commentId)}`, {
        method: 'DELETE',
        headers: this.authHeaders(),
        credentials: 'include'
      });
      const data = await res.json();
      if (res.ok && data.success) {
        const post = this.posts.find(p => String(p.id) === String(postId));
        if (post && Array.isArray(post.comments)) {
          post.comments = post.comments.filter(c => String(c.id) !== String(commentId));
          const stream = document.getElementById('reader-comments-stream');
          if (stream) stream.innerHTML = this.renderReaderCommentsList(post);
        }
        this.showToast('Reflection deleted.');
      } else {
        this.showToast(data.message || 'Could not delete reflection.');
      }
    } catch (err) {
      this.showToast('Network error while deleting reflection.');
    }
  }

  async toggleLike(postId) {
    if (!this.currentUser) {
      this.showToast('Please sign in to like essays.');
      return;
    }
    const key = String(postId);
    if (this.pendingLikes.has(key)) return;
    this.pendingLikes.add(key);

    try {
      const res = await fetch(`${this.apiBase}/api/posts/${encodeURIComponent(postId)}/like`, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include'
      });
      const data = await res.json();
      if (res.ok && data.success) {
        const post = this.posts.find(p => String(p.id) === key);
        if (post) {
          post.likedByUser = Boolean(data.liked);
          post.likes = Number(data.likes || 0);
          if (this.readerModal && this.readerModal.classList.contains('active') && String(this.activeReaderPostId) === key) {
            const bar = document.getElementById('reader-engagement-bar');
            if (bar) bar.outerHTML = this.renderReaderActionBar(post);
          }
        }
        this.render();
        this.showToast(data.liked ? 'Essay liked.' : 'Like removed.');
      } else {
        this.showToast(data.message || 'Unable to update like.');
      }
    } catch (err) {
      this.showToast('Network error while updating like.');
    } finally {
      this.pendingLikes.delete(key);
    }
  }

  async toggleBookmark(postId) {
    if (!this.currentUser) {
      this.showToast('Please sign in to bookmark essays.');
      return;
    }
    const key = String(postId);
    if (this.pendingBookmarks.has(key)) return;
    this.pendingBookmarks.add(key);

    try {
      const res = await fetch(`${this.apiBase}/api/posts/${encodeURIComponent(postId)}/bookmark`, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include'
      });
      const data = await res.json();
      if (res.ok && data.success) {
        const post = this.posts.find(p => String(p.id) === key);
        if (post) {
          post.bookmarkedByUser = Boolean(data.bookmarked);
          post.bookmarks = Number(data.bookmarks || 0);
          if (this.readerModal && this.readerModal.classList.contains('active') && String(this.activeReaderPostId) === key) {
            const bar = document.getElementById('reader-engagement-bar');
            if (bar) bar.outerHTML = this.renderReaderActionBar(post);
          }
        }
        this.render();
        if (window.location.hash === '#/saved' || window.location.hash === '#saved') {
          this.renderSaved();
        }
        this.showToast(data.bookmarked ? 'Saved to reading list.' : 'Removed from reading list.');
      } else {
        this.showToast(data.message || 'Unable to update bookmark.');
      }
    } catch (err) {
      this.showToast('Network error while updating bookmark.');
    } finally {
      this.pendingBookmarks.delete(key);
    }
  }

  // ------------------------------------------------------------------------
  // WRITE ESSAY MANUSCRIPT MODAL
  // ------------------------------------------------------------------------
  async openWriteModal() {
    if (!this.writeModal) return;
    this.writeModal.classList.add('active');
    const titleInput = document.getElementById('article-title-input');
    if (titleInput) titleInput.focus();

    // Restore draft if available
    if (this.currentUser) {
      try {
        const res = await fetch(`${this.apiBase}/api/posts/draft`, { headers: this.authHeaders() });
        if (res.ok) {
          const data = await res.json();
          if (data.success && data.draft) {
            const d = data.draft;
            if (titleInput && !titleInput.value) titleInput.value = d.title || '';
            const subInput = document.getElementById('article-subtitle-input');
            if (subInput && !subInput.value) subInput.value = d.subtitle || '';
            const catInput = document.getElementById('article-category-input');
            if (catInput && d.category) catInput.value = d.category;
            const bodyInput = document.getElementById('article-body-input');
            if (bodyInput && !bodyInput.value) bodyInput.value = d.content || '';
            this.updateWordCount();
            const ind = document.getElementById('draft-status-indicator');
            if (ind) ind.textContent = 'Restored draft';
          }
        }
      } catch (e) {}
    }

    // Start 10s autosave interval while write modal is active
    if (this.draftAutosaveTimer) clearInterval(this.draftAutosaveTimer);
    this.draftAutosaveTimer = setInterval(() => {
      if (this.writeModal && this.writeModal.classList.contains('active')) {
        this.saveDraft(true);
      }
    }, 10000);
  }

  updateWordCount() {
    const bodyInput = document.getElementById('article-body-input');
    if (!bodyInput) return;
    const words = (bodyInput.value.trim().match(/\S+/g) || []).length;
    const readTime = Math.max(1, Math.ceil(words / 180));
    const wcEl = document.getElementById('article-word-count');
    const rtEl = document.getElementById('article-read-time');
    if (wcEl) wcEl.textContent = `${formatIndianNumber(words)} words`;
    if (rtEl) rtEl.textContent = `~${readTime} min read`;
  }

  async saveDraft(isSilent = false) {
    if (!this.currentUser) return;
    const title = document.getElementById('article-title-input')?.value || '';
    const subtitle = document.getElementById('article-subtitle-input')?.value || '';
    const category = document.getElementById('article-category-input')?.value || 'Philosophy';
    const content = document.getElementById('article-body-input')?.value || '';
    const coverImage = document.getElementById('article-cover-input')?.value || '';

    if (!title && !content) return;

    try {
      const res = await fetch(`${this.apiBase}/api/posts/draft`, {
        method: 'POST',
        headers: this.authHeaders(),
        body: JSON.stringify({ title, subtitle, category, content, coverImage })
      });
      if (res.ok) {
        const ind = document.getElementById('draft-status-indicator');
        const now = new Date();
        const timeStr = now.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true });
        if (ind) ind.textContent = `Draft saved at ${timeStr}`;
        if (!isSilent) this.showToast('Draft saved securely.');
      }
    } catch (e) {}
  }

  applyFormatting(cmd) {
    const textarea = document.getElementById('article-body-input');
    if (!textarea) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selected = textarea.value.substring(start, end);
    let replacement = '';

    switch (cmd) {
      case 'h2': replacement = `\n## ${selected || 'Heading'}\n`; break;
      case 'h3': replacement = `\n### ${selected || 'Subheading'}\n`; break;
      case 'bold': replacement = `**${selected || 'bold text'}**`; break;
      case 'italic': replacement = `*${selected || 'italic text'}*`; break;
      case 'quote': replacement = `\n> ${selected || 'Quotation'}\n`; break;
      case 'link': replacement = `[${selected || 'Link Title'}](https://example.com)`; break;
      default: return;
    }

    textarea.setRangeText(replacement, start, end, 'end');
    textarea.focus();
    this.updateWordCount();
  }

  async handlePublishEssay(e) {
    e.preventDefault();
    if (!this.currentUser) {
      this.showToast('Please sign in to publish essays.');
      return;
    }

    const title = document.getElementById('article-title-input').value.trim();
    const subtitle = document.getElementById('article-subtitle-input').value.trim();
    const category = document.getElementById('article-category-input').value;
    const coverImage = document.getElementById('article-cover-input').value.trim();
    const content = document.getElementById('article-body-input').value.trim();
    const publishBtn = document.getElementById('btn-submit-publish');
    const modBox = document.getElementById('write-moderation-feedback');
    if (modBox) {
      modBox.style.display = 'none';
      modBox.innerHTML = '';
    }

    if (!title || !content) {
      this.showToast('Please provide both an essay title and prose content.');
      return;
    }

    if (publishBtn) {
      publishBtn.disabled = true;
      publishBtn.textContent = 'Publishing...';
    }

    try {
      const res = await fetch(`${this.apiBase}/api/posts/article`, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include',
        body: JSON.stringify({
          title,
          subtitle,
          content,
          category,
          coverImage
        })
      });
      const data = await res.json();

      if (res.ok && data.success && data.post) {
        this.posts.unshift(data.post);
        this.render();
        if (this.writeModal) this.writeModal.classList.remove('active');
        document.getElementById('publish-article-form').reset();
        this.showToast('Essay published successfully.');
        this.openFullArticle(data.post.id);
      } else {
        this.showModerationFeedback(data.message || 'Could not publish essay.', data.moderation, 'write-moderation-feedback');
      }
    } catch (err) {
      this.showToast('Network error while publishing essay.');
    } finally {
      if (publishBtn) {
        publishBtn.disabled = false;
        publishBtn.textContent = 'Publish Essay';
      }
    }
  }

  // ------------------------------------------------------------------------
  // AI READER ASSISTANT CONVERSATION (Gemini API / Local Knowledge)
  // ------------------------------------------------------------------------
  appendAiMessage(sender, text) {
    const container = document.getElementById('ai-chat-messages');
    if (!container) return;
    const bubble = document.createElement('div');
    bubble.className = `ai-bubble ai-bubble-${sender}`;
    bubble.innerHTML = `<span>${esc(text)}</span>`;
    container.appendChild(bubble);
    container.scrollTop = container.scrollHeight;
  }

  showAiTypingIndicator() {
    const container = document.getElementById('ai-chat-messages');
    if (!container) return null;
    const existing = document.getElementById('ai-typing-indicator');
    if (existing) existing.remove();
    const typing = document.createElement('div');
    typing.id = 'ai-typing-indicator';
    typing.className = 'ai-bubble ai-bubble-bot ai-bubble-typing';
    typing.setAttribute('aria-label', 'Readora AI is typing');
    typing.innerHTML = '<div class="readora-ai-typing-dots"><span></span><span></span><span></span></div>';
    container.appendChild(typing);
    container.scrollTop = container.scrollHeight;
    return typing;
  }

  async triggerAiResponse(promptText) {
    this.isAiLoading = true;
    if (typeof this.updateAiInputState === 'function') this.updateAiInputState();
    const typingEl = this.showAiTypingIndicator();

    const finish = (replyText) => {
      if (typingEl && typingEl.parentNode) typingEl.remove();
      this.appendAiMessage('bot', replyText);
      this.isAiLoading = false;
      if (typeof this.updateAiInputState === 'function') this.updateAiInputState();
      const inputEl = document.getElementById('ai-chat-input');
      if (inputEl && this.aiPanel && this.aiPanel.classList.contains('open')) {
        inputEl.focus();
      }
    };

    try {
      if (window.location.origin.startsWith('http')) {
        const res = await fetch(`${this.apiBase}/api/ai/chat`, {
          method: 'POST',
          headers: this.authHeaders(),
          body: JSON.stringify({ message: promptText })
        });
        if (res.ok) {
          const data = await res.json();
          if (data.reply) {
            finish(data.reply);
            return;
          }
        }
      }
    } catch (e) {}

    // Thoughtful contextual fallback
    setTimeout(() => {
      finish(`Reflecting on "${promptText.substring(0, 30)}...": In long-form literature, this connects deeply to how quiet spaces and intentional composition allow complex arguments to unfold. Would you like me to recommend related essays from the archive?`);
    }, 450);
  }

  // ------------------------------------------------------------------------
  // EXPLORE & SAVED VIEWS
  // ------------------------------------------------------------------------
  renderExplore() {
    const grid = document.getElementById('explore-posts-grid');
    if (!grid) return;
    grid.innerHTML = this.posts.map(p => this.renderPostCard(p)).join('');
  }

  async renderSaved(navCtx = {}) {
    const savedView = document.getElementById('saved-view');
    if (!savedView) return;

    if (!this.currentUser) {
      savedView.innerHTML = `
        <div class="editorial-empty-state" style="padding: 3rem 1rem;">
          <h3 class="empty-state-title">Saved Reading List</h3>
          <p class="empty-state-text">Sign in with Google to view your saved essays across devices.</p>
          <a href="login.html" class="empty-state-action" style="display:inline-block; margin-top:1rem; text-decoration:none;">Login to READORA →</a>
        </div>
      `;
      this.applyNavigationScroll(navCtx);
      return;
    }

    let bookmarked = this.posts.filter(p => p.bookmarkedByUser);
    try {
      const res = await fetch(`${this.apiBase}/api/posts?savedOnly=true`, {
        headers: this.authHeaders(),
        credentials: 'include',
        cache: 'no-store'
      });
      if (res.ok) {
        const data = await res.json();
        if (data.success && Array.isArray(data.posts)) {
          bookmarked = data.posts;
        }
      }
    } catch (e) {}

    savedView.innerHTML = `
      <div style="padding-bottom:1.5rem; margin-bottom:1.5rem; border-bottom:1px solid var(--rule);">
        <h2 style="font-family:var(--font-serif); font-size:2rem; font-weight:500; margin-bottom:0.4rem;">Saved Reading List</h2>
        <p style="color:var(--ink-muted); font-size:0.95rem;">Essays and reflections bookmarked for quiet contemplation.</p>
      </div>
      <div>
        ${bookmarked.length > 0
          ? bookmarked.map(p => this.renderPostCard(p)).join('')
          : `<div class="editorial-empty-state"><p class="empty-state-text">Your reading list is currently empty. Bookmark essays from the feed to save them here.</p></div>`}
      </div>
    `;
    this.applyNavigationScroll(navCtx);
  }

  async renderProfileView(identifier, navCtx = {}) {
    const profView = document.getElementById('profile-view');
    if (!profView) return;
    profView.style.display = 'block';

    const rawId = String(identifier || '').trim();
    if (!rawId) return;

    // Immediately reset new profile scroll to top so switching profiles never inherits old offset
    if (!navCtx.isHistoryTraversal && !navCtx.skipScroll) {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    }

    profView.innerHTML = `<div style="padding:2rem 0; color:var(--ink-muted); font-size:0.9rem;">Loading profile...</div>`;
    this.activeProfileIdentifier = rawId;

    let profileData = null;
    let authorEssays = this.posts.filter(p =>
      (p.author_id && String(p.author_id) === rawId) ||
      (p.handle && p.handle.toLowerCase() === (rawId.startsWith('@') ? rawId : '@' + rawId).toLowerCase())
    );

    try {
      const res = await fetch(`${this.apiBase}/api/posts/profile/${encodeURIComponent(rawId)}`, {
        headers: this.authHeaders(),
        credentials: 'include',
        cache: 'no-store'
      });
      if (res.ok) {
        const d = await res.json();
        if (d.success && d.profile) {
          profileData = d.profile;
          if (Array.isArray(d.posts)) {
            authorEssays = d.posts;
          }
        }
      } else if (res.status === 404 && authorEssays.length === 0) {
        if (this.activeProfileIdentifier !== rawId) return;
        profView.innerHTML = `
          <div class="editorial-empty-state" style="padding: 3rem 1rem;">
            <h3 class="empty-state-title">Profile Not Found</h3>
            <p class="empty-state-text">This account may have been removed or the username does not exist.</p>
            <a href="#/" class="empty-state-action" style="display:inline-block; margin-top:1rem; text-decoration:none;">Return to Essays →</a>
          </div>
        `;
        this.applyNavigationScroll(navCtx);
        return;
      }
    } catch (e) {}

    if (this.activeProfileIdentifier !== rawId) return;

    const displayHandle = profileData ? profileData.handle : (authorEssays.length > 0 && authorEssays[0].handle ? authorEssays[0].handle : (rawId.startsWith('@') ? rawId : `@${rawId}`));
    const name = profileData ? profileData.name : (authorEssays.length > 0 ? authorEssays[0].author : displayHandle);
    const bio = (profileData && profileData.bio) ? profileData.bio : 'Writer and essayist contributing to long-form critical inquiry on Readora.';
    const website = (profileData && profileData.website && safeUrl(profileData.website)) ? profileData.website : '';
    const initials = (name || 'CR').split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();
    const avatarUrl = profileData && profileData.avatar_url ? profileData.avatar_url : null;
    const isMe = profileData ? profileData.isMe : (this.currentUser && (String(this.currentUser.id) === rawId || (this.currentUser.handle && this.currentUser.handle.toLowerCase() === displayHandle.toLowerCase())));
    const followers = profileData && profileData.stats ? profileData.stats.followers : 0;
    const connectionsCount = profileData && profileData.stats && typeof profileData.stats.connections === 'number' ? profileData.stats.connections : 0;
    const authorId = profileData ? profileData.id : null;
    const connStatus = profileData && profileData.connectionStatus ? profileData.connectionStatus : 'none';
    this.currentFriendStatus = connStatus;

    const avatarHtml = avatarUrl
      ? `<img src="${esc(avatarUrl)}" alt="Profile photo of ${esc(name)}" style="width:80px; height:80px; border-radius:var(--radius-sm); object-fit:cover; border:1px solid var(--rule);" />`
      : `<div class="user-monogram" style="width:80px; height:80px; font-size:1.6rem; border-radius:var(--radius-sm); border:1px solid var(--rule); display:flex; align-items:center; justify-content:center; background:var(--bg-paper-subtle); color:var(--accent); font-family:var(--font-serif);">${esc(initials)}</div>`;

    let actionButtonsHtml = '';
    if (!isMe && authorId) {
      if (!this.currentUser) {
        actionButtonsHtml = `
          <div style="display:flex; gap:0.75rem; flex-wrap:wrap; align-items:center;">
            <a href="login.html" class="btn-follow-text" style="text-decoration:none;">Sign in to Follow</a>
          </div>
        `;
      } else if (connStatus === 'blocked') {
        actionButtonsHtml = `
          <div style="display:flex; gap:0.75rem; flex-wrap:wrap; align-items:center;">
            <span style="font-size:0.85rem; color:var(--ink-muted);">Interactions unavailable due to privacy settings.</span>
            <button type="button" class="btn-icon-quiet" style="font-size:0.8rem; padding:0.4rem 0.7rem; border:1px solid var(--rule);"
                    onclick="window.readoraApp.unblockUser('${esc(authorId)}').then(() => window.readoraApp.renderProfileView('${esc(authorId)}', { skipScroll: true }))">
              Unblock
            </button>
          </div>
        `;
      } else {
        actionButtonsHtml = `
          <div style="display:flex; gap:0.75rem; flex-wrap:wrap; align-items:center;" id="profile-connection-actions">
            ${this.renderProfileConnectionControls(authorId, name, connStatus)}
            <button type="button" class="btn-icon-quiet" style="font-size:0.8rem; color:var(--ink-muted); padding:0.4rem 0.6rem;"
                    title="Block this user" onclick="window.readoraApp.blockUserFromProfile('${esc(authorId)}')">
              Block
            </button>
            <button type="button" class="btn-report-inline"
                    title="Report this profile" onclick="window.readoraApp.openReportModal('profile', '${esc(authorId)}', '${esc(name)}')">
              🚩 Report Profile
            </button>
          </div>
        `;
      }
    }

    profView.innerHTML = `
      <div style="padding-bottom:1.5rem; margin-bottom:2rem; border-bottom:1px solid var(--rule);">
        <div style="display:flex; gap:1.5rem; align-items:flex-start; flex-wrap:wrap; margin-bottom:1rem;">
          ${avatarHtml}
          <div style="flex:1; min-width:240px;">
            <h2 style="font-family:var(--font-serif); font-size:2.2rem; font-weight:500; margin-bottom:0.25rem;">
              ${esc(name)}
            </h2>
            <div style="font-size:0.85rem; color:var(--ink-muted); margin-bottom:0.6rem;">
              <span>${esc(displayHandle)}</span> · 
              <span class="tabular-nums">${formatIndianNumber(connectionsCount)} connections</span> · 
              <span class="tabular-nums">${formatIndianNumber(followers)} followers</span> · 
              <span class="tabular-nums">${formatIndianNumber(authorEssays.length)} essays</span>
            </div>
            <p style="color:var(--ink-secondary); font-size:0.95rem; max-width:540px; line-height:1.55; margin-bottom:${website ? '0.5rem' : '1rem'};">
              ${esc(bio)}
            </p>
            ${website ? `
              <p style="font-size:0.85rem; margin-bottom:1rem;">
                <a href="${esc(website)}" target="_blank" rel="noopener noreferrer" style="color:var(--accent); text-decoration:underline;">${esc(website)}</a>
              </p>
            ` : ''}
            ${isMe ? `
              <div style="display:flex; gap:0.65rem; flex-wrap:wrap; margin-bottom:0.75rem;">
                <a href="#/settings" class="btn-icon-quiet" style="display:inline-block; text-decoration:none; font-size:0.85rem; padding:0.42rem 0.9rem; border:1px solid var(--rule);">
                  Edit Profile
                </a>
                <a href="#/connections" class="btn-icon-quiet" style="display:inline-block; text-decoration:none; font-size:0.85rem; padding:0.42rem 0.9rem; border:1px solid var(--rule);">
                  Manage Connections
                </a>
              </div>
            ` : ''}
            ${actionButtonsHtml}
          </div>
        </div>
      </div>
      <div class="sidebar-section-header">
        <span class="sidebar-section-title">Published Essays (${formatIndianNumber(authorEssays.length)})</span>
      </div>
      <div class="essay-feed-stream">
        ${authorEssays.length > 0
          ? authorEssays.map(p => this.renderPostCard(p)).join('')
          : '<div class="editorial-empty-state"><p class="empty-state-text">No essays published under this author handle yet.</p></div>'}
      </div>
    `;

    this.applyNavigationScroll(navCtx);
  }

  renderProfileConnectionControls(authorId, name, status) {
    if (status === 'friends') {
      return `
        <span class="btn-follow-text following" style="cursor:default;">Connected ✓</span>
        <button type="button" id="btn-profile-message" class="btn-icon-quiet" style="font-size:0.85rem; padding:0.42rem 0.85rem; border:1px solid var(--rule);"
                onclick="window.readoraApp.openDirectChatWithUser('${esc(authorId)}')">
          💬 ${esc(t('message_friend_btn', 'Message'))}
        </button>
        <button type="button" id="btn-profile-call" class="btn-icon-quiet" style="font-size:0.85rem; padding:0.42rem 0.85rem; border:1px solid var(--rule);"
                onclick="window.readoraApp.initiateCall('${esc(authorId)}', '${esc(name)}')">
          📞 Call
        </button>
        <button type="button" id="btn-profile-friend" class="btn-icon-quiet" style="font-size:0.82rem; padding:0.42rem 0.75rem; border:1px solid var(--rule); color:var(--accent);"
                onclick="window.readoraApp.handleProfileFriendAction('${esc(authorId)}', '${esc(name)}')">
          Remove Connection
        </button>
      `;
    }
    if (status === 'pending_outgoing') {
      return `
        <button type="button" id="btn-profile-friend" class="btn-follow-text following"
                onclick="window.readoraApp.handleProfileFriendAction('${esc(authorId)}', '${esc(name)}')">
          Requested
        </button>
        <button type="button" id="btn-profile-cancel-req" class="btn-icon-quiet" style="font-size:0.82rem; padding:0.42rem 0.75rem; border:1px solid var(--rule);"
                onclick="window.readoraApp.cancelConnectionRequest('${esc(authorId)}', '${esc(name)}')">
          Cancel Request
        </button>
      `;
    }
    if (status === 'pending_incoming') {
      return `
        <button type="button" id="btn-profile-friend" class="btn-write-primary" style="font-size:0.85rem; padding:0.45rem 0.9rem;"
                onclick="window.readoraApp.acceptConnectionRequest('${esc(authorId)}', '${esc(name)}')">
          Accept Request
        </button>
        <button type="button" id="btn-profile-reject-req" class="btn-icon-quiet" style="font-size:0.85rem; padding:0.42rem 0.85rem; border:1px solid var(--rule); color:var(--accent);"
                onclick="window.readoraApp.rejectConnectionRequest('${esc(authorId)}', '${esc(name)}')">
          Reject
        </button>
      `;
    }
    return `
      <button type="button" id="btn-profile-friend" class="btn-follow-text"
              onclick="window.readoraApp.sendConnectionRequest('${esc(authorId)}', '${esc(name)}')">
        Follow
      </button>
    `;
  }

  async renderConnectionsView(tab = 'connections', navCtx = {}) {
    const view = document.getElementById('connections-view');
    if (!view) return;
    view.style.display = 'block';

    const validTabs = ['connections', 'received', 'sent', 'discover'];
    const activeTab = validTabs.includes(tab) ? tab : 'connections';
    this.connectionsState.tab = activeTab;

    if (!this.currentUser) {
      view.innerHTML = this.authHydrated ? `
        <div class="editorial-empty-state" style="padding: 3rem 1rem;">
          <h3 class="empty-state-title">Connections &amp; Requests</h3>
          <p class="empty-state-text">Sign in with Google to connect with READORA writers and readers, manage follow requests, and chat privately.</p>
          <a href="login.html" class="empty-state-action" style="display:inline-block; margin-top:1rem; text-decoration:none;">Login to READORA →</a>
        </div>
      ` : `<p style="color:var(--ink-muted); padding:2rem 0;">Loading connections...</p>`;
      this.applyNavigationScroll(navCtx);
      return;
    }

    view.innerHTML = `
      <div class="connections-header">
        <h2 style="font-family:var(--font-serif); font-size:2rem; font-weight:500; margin-bottom:0.35rem;">Connections</h2>
        <p style="color:var(--ink-muted); font-size:0.95rem;">Manage your accepted connections, pending requests, and discover readers on READORA.</p>
      </div>
      <div class="connections-tabs" role="tablist">
        <button type="button" class="connections-tab-btn ${activeTab === 'connections' ? 'active' : ''}" onclick="window.location.hash='#/connections/connections'">
          My Connections <span class="connections-tab-count" id="conn-count-accepted">…</span>
        </button>
        <button type="button" class="connections-tab-btn ${activeTab === 'received' ? 'active' : ''}" onclick="window.location.hash='#/connections/received'">
          Received Requests <span class="connections-tab-count" id="conn-count-received">…</span>
        </button>
        <button type="button" class="connections-tab-btn ${activeTab === 'sent' ? 'active' : ''}" onclick="window.location.hash='#/connections/sent'">
          Sent Requests <span class="connections-tab-count" id="conn-count-sent">…</span>
        </button>
        <button type="button" class="connections-tab-btn ${activeTab === 'discover' ? 'active' : ''}" onclick="window.location.hash='#/connections/discover'">
          Discover Users
        </button>
      </div>
      <div id="connections-tab-body">
        <p style="color:var(--ink-muted); font-size:0.9rem;">Loading...</p>
      </div>
    `;

    try {
      const [friendsRes, reqsRes, discoverRes] = await Promise.all([
        fetch(`${this.apiBase}/api/friends`, { headers: this.authHeaders(), credentials: 'include', cache: 'no-store' }),
        fetch(`${this.apiBase}/api/friends/requests`, { headers: this.authHeaders(), credentials: 'include', cache: 'no-store' }),
        fetch(`${this.apiBase}/api/friends/discover?q=${encodeURIComponent(this.connectionsState.query || '')}`, { headers: this.authHeaders(), credentials: 'include', cache: 'no-store' })
      ]);

      const friendsData = friendsRes.ok ? await friendsRes.json() : { friends: [] };
      const reqsData = reqsRes.ok ? await reqsRes.json() : { incoming: [], outgoing: [] };
      const discoverData = discoverRes.ok ? await discoverRes.json() : { users: [] };

      this.connectionsState.connections = friendsData.friends || [];
      this.connectionsState.incoming = reqsData.incoming || [];
      this.connectionsState.outgoing = reqsData.outgoing || [];
      this.connectionsState.discovered = discoverData.users || [];

      const cntAccepted = document.getElementById('conn-count-accepted');
      const cntReceived = document.getElementById('conn-count-received');
      const cntSent = document.getElementById('conn-count-sent');
      if (cntAccepted) cntAccepted.textContent = String(this.connectionsState.connections.length);
      if (cntReceived) cntReceived.textContent = String(this.connectionsState.incoming.length);
      if (cntSent) cntSent.textContent = String(this.connectionsState.outgoing.length);

      this.renderConnectionsTabBody(activeTab);
    } catch (e) {
      const body = document.getElementById('connections-tab-body');
      if (body) body.innerHTML = `<p style="color:var(--accent); font-size:0.9rem;">Failed to load connections.</p>`;
    }

    this.applyNavigationScroll(navCtx);
  }

  renderConnectionsTabBody(activeTab) {
    const body = document.getElementById('connections-tab-body');
    if (!body) return;

    const renderPersonCard = (u, actionsHtml) => `
      <div class="connection-card">
        <a class="connection-user-link" href="${profileLink({ id: u.id, handle: u.handle })}">
          ${renderAvatarBadge(u, 44, '1rem')}
          <div class="connection-user-meta">
            <div class="connection-user-name">${esc(u.name)}</div>
            <div class="connection-user-handle">${esc(u.handle)}</div>
            ${u.bio ? `<div class="connection-user-bio">${esc(u.bio)}</div>` : ''}
          </div>
        </a>
        <div class="connection-actions">${actionsHtml}</div>
      </div>
    `;

    if (activeTab === 'connections') {
      const list = this.connectionsState.connections || [];
      body.innerHTML = list.length > 0
        ? `<div class="connections-list">${list.map(u => renderPersonCard(u, `
            <button type="button" class="btn-icon-quiet" style="font-size:0.84rem; padding:0.4rem 0.8rem; border:1px solid var(--rule);"
                    onclick="window.readoraApp.openDirectChatWithUser('${esc(u.id)}')">💬 Message</button>
            <button type="button" class="btn-icon-quiet" style="font-size:0.84rem; padding:0.4rem 0.8rem; border:1px solid var(--rule);"
                    onclick="window.readoraApp.initiateCall('${esc(u.id)}', '${esc(u.name)}')">📞 Call</button>
            <button type="button" class="btn-icon-quiet" style="font-size:0.82rem; padding:0.4rem 0.75rem; border:1px solid var(--rule); color:var(--accent);"
                    onclick="window.readoraApp.removeConnectionFromHub('${esc(u.id)}', '${esc(u.name)}')">Remove Connection</button>
          `)).join('')}</div>`
        : `<div class="editorial-empty-state"><p class="empty-state-text">No connections yet. Discover READORA readers or accept pending requests to unlock private messaging and calls.</p>
           <button type="button" class="empty-state-action" onclick="window.location.hash='#/connections/discover'">Discover Users →</button></div>`;
      return;
    }

    if (activeTab === 'received') {
      const list = this.connectionsState.incoming || [];
      body.innerHTML = list.length > 0
        ? `<div class="connections-list">${list.map(u => renderPersonCard(u, `
            <button type="button" class="btn-write-primary" style="font-size:0.84rem; padding:0.42rem 0.85rem;"
                    onclick="window.readoraApp.acceptConnectionRequest('${esc(u.id)}', '${esc(u.name)}', true)">Accept</button>
            <button type="button" class="btn-icon-quiet" style="font-size:0.84rem; padding:0.4rem 0.8rem; border:1px solid var(--rule); color:var(--accent);"
                    onclick="window.readoraApp.rejectConnectionRequest('${esc(u.id)}', '${esc(u.name)}', true)">Reject</button>
          `)).join('')}</div>`
        : `<div class="editorial-empty-state"><p class="empty-state-text">No received connection requests right now.</p></div>`;
      return;
    }

    if (activeTab === 'sent') {
      const list = this.connectionsState.outgoing || [];
      body.innerHTML = list.length > 0
        ? `<div class="connections-list">${list.map(u => renderPersonCard(u, `
            <span class="btn-follow-text following" style="cursor:default;">Requested</span>
            <button type="button" class="btn-icon-quiet" style="font-size:0.82rem; padding:0.4rem 0.75rem; border:1px solid var(--rule);"
                    onclick="window.readoraApp.cancelConnectionRequest('${esc(u.id)}', '${esc(u.name)}', true)">Cancel Request</button>
          `)).join('')}</div>`
        : `<div class="editorial-empty-state"><p class="empty-state-text">You have no pending sent requests.</p></div>`;
      return;
    }

    // Discover tab
    const list = this.connectionsState.discovered || [];
    body.innerHTML = `
      <form id="connections-discover-form" class="connections-search-bar">
        <input type="text" id="connections-discover-input" class="connections-search-input"
               value="${esc(this.connectionsState.query || '')}" placeholder="Search people by name, @username, or bio..." />
        <button type="submit" class="btn-write-primary" style="padding:0.5rem 1rem; font-size:0.85rem;">Search</button>
      </form>
      ${list.length > 0
        ? `<div class="connections-list">${list.map(u => {
            let act = '';
            if (u.status === 'friends') {
              act = `<span class="btn-follow-text following" style="cursor:default;">Connected ✓</span>
                     <button type="button" class="btn-icon-quiet" style="font-size:0.82rem; padding:0.4rem 0.75rem; border:1px solid var(--rule);"
                             onclick="window.readoraApp.openDirectChatWithUser('${esc(u.id)}')">💬 Message</button>`;
            } else if (u.status === 'pending_outgoing') {
              act = `<span class="btn-follow-text following" style="cursor:default;">Requested</span>
                     <button type="button" class="btn-icon-quiet" style="font-size:0.82rem; padding:0.4rem 0.75rem; border:1px solid var(--rule);"
                             onclick="window.readoraApp.cancelConnectionRequest('${esc(u.id)}', '${esc(u.name)}', true)">Cancel</button>`;
            } else if (u.status === 'pending_incoming') {
              act = `<button type="button" class="btn-write-primary" style="font-size:0.82rem; padding:0.4rem 0.8rem;"
                             onclick="window.readoraApp.acceptConnectionRequest('${esc(u.id)}', '${esc(u.name)}', true)">Accept Request</button>`;
            } else {
              act = `<button type="button" class="btn-follow-text"
                             onclick="window.readoraApp.sendConnectionRequest('${esc(u.id)}', '${esc(u.name)}', true)">Follow</button>`;
            }
            return renderPersonCard(u, act);
          }).join('')}</div>`
        : `<div class="editorial-empty-state"><p class="empty-state-text">No READORA users matched your search.</p></div>`}
    `;

    const form = document.getElementById('connections-discover-form');
    if (form) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const input = document.getElementById('connections-discover-input');
        this.connectionsState.query = input ? input.value.trim() : '';
        this.renderConnectionsView('discover', { skipScroll: true });
      });
    }
  }

  async toggleProfileFollow(authorId, currentlyFollowing) {
    if (!this.currentUser) {
      this.showToast('Please sign in to follow authors.');
      return;
    }
    const method = currentlyFollowing ? 'DELETE' : 'POST';
    try {
      const res = await fetch(`${this.apiBase}/api/users/${encodeURIComponent(authorId)}/follow`, {
        method,
        headers: this.authHeaders(),
        credentials: 'include'
      });
      const data = await res.json();
      if (data.success) {
        this.showToast(data.message);
        // Re-render current profile view
        const hash = window.location.hash || '';
        const m = /^#\/(u|profile)\/(.+)$/.exec(hash);
        if (m) this.renderProfileView(decodeURIComponent(m[2]));
      } else {
        this.showToast(data.message || 'Follow action failed.');
      }
    } catch (e) {
      this.showToast('Failed to update follow status.');
    }
  }

  async blockUserFromProfile(targetUserId) {
    if (!confirm('Are you sure you want to block this user? This will remove friendships and follows both ways.')) return;
    try {
      const res = await fetch(`${this.apiBase}/api/users/${encodeURIComponent(targetUserId)}/block`, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include'
      });
      const data = await res.json();
      if (data.success) {
        this.showToast('User blocked.');
        this.fetchFeaturedWriters();
        window.location.hash = '#/';
      } else {
        this.showToast(data.message || 'Failed to block user.');
      }
    } catch (e) {
      this.showToast('Failed to block user.');
    }
  }

  async renderSettings() {
    const settView = document.getElementById('settings-view');
    if (!settView) return;

    if (!this.currentUser) {
      settView.innerHTML = `
        <div class="editorial-empty-state" style="padding: 3rem 1rem;">
          <h3 class="empty-state-title">Account Login Required</h3>
          <p class="empty-state-text">Please sign in to access your author profile and settings.</p>
          <a href="login.html" class="empty-state-action" style="display:inline-block; margin-top:1rem; text-decoration:none;">Log In to Readora →</a>
        </div>
      `;
      return;
    }

    const initials = (this.currentUser.name || 'CR').split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();
    const avatarImgHtml = this.currentUser.avatar_url
      ? `<img id="settings-avatar-img" src="${esc(this.currentUser.avatar_url)}" alt="Profile photo of ${esc(this.currentUser.name)}" style="width:96px; height:96px; border-radius:var(--radius-sm); object-fit:cover; border:1px solid var(--rule);" />`
      : `<div id="settings-avatar-img" class="user-monogram" style="width:96px; height:96px; font-size:1.8rem; border-radius:var(--radius-sm); border:1px solid var(--rule); display:flex; align-items:center; justify-content:center; background:var(--bg-paper-subtle); color:var(--accent); font-family:var(--font-serif);">${esc(initials)}</div>`;

    settView.innerHTML = `
      <div style="padding-bottom:1.5rem; margin-bottom:2rem; border-bottom:1px solid var(--rule);">
        <h2 style="font-family:var(--font-serif); font-size:2.2rem; font-weight:500; margin-bottom:0.35rem;">
          ${esc(t('nav_settings', 'Account Settings'))}
        </h2>
        <p style="color:var(--ink-muted); font-size:0.95rem;">
          Manage your editorial profile, language preferences, and privacy controls.
        </p>
      </div>

      <!-- Section: Edit Profile -->
      <section style="margin-bottom:2.5rem; padding-bottom:2rem; border-bottom:1px solid var(--rule);">
        <h3 style="font-family:var(--font-serif); font-size:1.4rem; font-weight:500; margin-bottom:1rem;">Profile Details</h3>
        <form id="settings-profile-form" class="settings-profile-form" novalidate>
          <div id="settings-profile-feedback" class="settings-feedback" style="display:none;"></div>
          <div class="settings-form-grid">
            <div class="settings-field">
              <label for="settings-profile-name">Display Name</label>
              <input type="text" id="settings-profile-name" maxlength="50" value="${esc(this.currentUser.name || '')}" required>
            </div>
            <div class="settings-field">
              <label for="settings-profile-username">Username</label>
              <div class="settings-username-wrap">
                <span>@</span>
                <input type="text" id="settings-profile-username" maxlength="25" value="${esc((this.currentUser.handle || '').replace(/^@/, ''))}" required>
              </div>
            </div>
          </div>
          <div class="settings-field" style="margin-top:0.85rem;">
            <label for="settings-profile-bio">Bio</label>
            <textarea id="settings-profile-bio" rows="3" maxlength="200" placeholder="Tell readers what you write about...">${esc(this.currentUser.bio || '')}</textarea>
          </div>
          <div class="settings-field" style="margin-top:0.85rem;">
            <label for="settings-profile-website">Website</label>
            <input type="url" id="settings-profile-website" maxlength="255" placeholder="https://your-website.com" value="${esc(this.currentUser.website || '')}">
          </div>
          <div style="margin-top:1rem;">
            <button type="submit" id="btn-save-profile" class="btn-write-primary" style="padding:0.55rem 1.15rem; font-size:0.88rem;">
              Save Profile
            </button>
          </div>
        </form>
      </section>

      <!-- Section: Profile Picture -->
      <section style="margin-bottom:2.5rem; padding-bottom:2rem; border-bottom:1px solid var(--rule);">
        <h3 style="font-family:var(--font-serif); font-size:1.4rem; font-weight:500; margin-bottom:1rem;">Profile Picture</h3>
        <div style="display:flex; align-items:center; gap:1.5rem; flex-wrap:wrap;">
          <div id="settings-avatar-preview-wrap">
            ${avatarImgHtml}
          </div>
          <div>
            <input type="file" id="settings-avatar-file-input" accept="image/jpeg,image/png,image/webp" style="display:none;" />
            <div style="display:flex; gap:0.75rem; flex-wrap:wrap; margin-bottom:0.5rem;">
              <button type="button" id="btn-pick-avatar" class="btn-icon-quiet" style="padding:0.5rem 1rem; border:1px solid var(--rule); font-size:0.85rem;">
                Choose Photo
              </button>
              <button type="button" id="btn-save-avatar" class="btn-write-primary" style="padding:0.5rem 1rem; font-size:0.85rem; display:none;">
                Save Photo
              </button>
              <button type="button" id="btn-remove-avatar" class="btn-icon-quiet" style="padding:0.5rem 1rem; border:1px solid var(--rule); color:var(--accent); font-size:0.85rem; ${this.currentUser.avatar_url ? '' : 'display:none;'}">
                Remove Photo
              </button>
            </div>
            <p style="font-size:0.8rem; color:var(--ink-muted); margin:0;">
              JPEG, PNG, or WebP. Max 2MB. Square-cropped automatically into 512px and 128px high-density WebP.
            </p>
          </div>
        </div>
      </section>

      <!-- Section: Regional & Language Preferences -->
      <section style="margin-bottom:2.5rem; padding-bottom:2rem; border-bottom:1px solid var(--rule);">
        <h3 style="font-family:var(--font-serif); font-size:1.4rem; font-weight:500; margin-bottom:1rem;">Language & Regional Settings</h3>
        <div style="margin-bottom:1rem;">
          <label style="display:block; font-size:0.85rem; font-weight:500; margin-bottom:0.5rem; color:var(--ink-secondary);">Interface Language</label>
          <div style="display:flex; gap:0.75rem;">
            <button type="button" id="btn-lang-en" class="filter-text-btn ${currentLang === 'en' ? 'active' : ''}">English</button>
            <button type="button" id="btn-lang-hi" class="filter-text-btn ${currentLang === 'hi' ? 'active' : ''}">हिन्दी (Hindi)</button>
          </div>
        </div>
        <div style="font-size:0.85rem; color:var(--ink-muted); margin-top:0.75rem;">
          Default timezone: <strong>Asia/Kolkata (IST, UTC+05:30)</strong>. Timestamps stored in UTC and rendered in Indian Standard Time with Indian digit grouping (e.g. 1,00,000).
        </div>
      </section>

      <!-- Section: Blocked Authors -->
      <section style="margin-bottom:2.5rem; padding-bottom:2rem; border-bottom:1px solid var(--rule);">
        <h3 style="font-family:var(--font-serif); font-size:1.4rem; font-weight:500; margin-bottom:1rem;">Blocked Writers</h3>
        <div id="settings-blocked-list" style="font-size:0.9rem; color:var(--ink-muted);">
          Loading blocked writers...
        </div>
      </section>

      <!-- Section: Session & Danger Zone -->
      <section style="margin-bottom:2.5rem;">
        <h3 style="font-family:var(--font-serif); font-size:1.4rem; font-weight:500; margin-bottom:1rem; color:var(--accent);">Session</h3>
        <button type="button" id="btn-settings-logout" class="btn-icon-quiet" style="padding:0.6rem 1.2rem; border:1px solid var(--accent); color:var(--accent); font-size:0.9rem;">
          Log Out of Readora
        </button>
      </section>
    `;

    // Wire up Profile Details Form
    const profileForm = document.getElementById('settings-profile-form');
    if (profileForm) {
      profileForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const nameInput = document.getElementById('settings-profile-name');
        const usernameInput = document.getElementById('settings-profile-username');
        const bioInput = document.getElementById('settings-profile-bio');
        const websiteInput = document.getElementById('settings-profile-website');
        const saveProfileBtn = document.getElementById('btn-save-profile');
        const fbEl = document.getElementById('settings-profile-feedback');

        const showProfileFeedback = (msg, isError) => {
          if (!fbEl) return;
          fbEl.textContent = msg;
          fbEl.className = 'settings-feedback ' + (isError ? 'error' : 'success');
          fbEl.style.display = 'block';
        };

        const name = nameInput ? nameInput.value.trim() : '';
        const handle = usernameInput ? usernameInput.value.trim().replace(/^@+/, '').toLowerCase() : '';
        const bio = bioInput ? bioInput.value.trim() : '';
        const website = websiteInput ? websiteInput.value.trim() : '';

        if (!name) {
          showProfileFeedback('Display name cannot be empty.', true);
          return;
        }
        if (!handle || !/^[a-z0-9_.]{3,25}$/.test(handle)) {
          showProfileFeedback('Username must be 3-25 characters (letters, numbers, underscores, or dots).', true);
          return;
        }

        if (saveProfileBtn) {
          saveProfileBtn.disabled = true;
          saveProfileBtn.textContent = 'Saving...';
        }

        try {
          const res = await fetch(`${this.apiBase}/api/auth/profile`, {
            method: 'PUT',
            headers: this.authHeaders(),
            credentials: 'include',
            body: JSON.stringify({ name, handle, bio, website })
          });
          const data = await res.json();
          if (res.ok && data.success && data.user) {
            if (data.token) {
              this.token = data.token;
              localStorage.setItem('readora_token', data.token);
            }
            this.currentUser = { ...this.currentUser, ...data.user };
            localStorage.setItem('readora_current_user', JSON.stringify(this.currentUser));
            this.updateUserUI();
            this.renderProfileDropdown();
            this.syncPostsWithBackend();
            this.fetchFeaturedWriters();
            showProfileFeedback('Profile saved successfully.', false);
            this.showToast('Profile updated.');
          } else {
            showProfileFeedback(data.message || 'Unable to update profile.', true);
            this.showModerationFeedback(data.message || 'Unable to update profile.', data.moderation);
          }
        } catch (err) {
          showProfileFeedback('Network error while saving profile.', true);
        } finally {
          if (saveProfileBtn) {
            saveProfileBtn.disabled = false;
            saveProfileBtn.textContent = 'Save Profile';
          }
        }
      });
    }

    // Wire up Avatar File Input & Preview
    let pendingAvatarFile = null;
    const fileInput = document.getElementById('settings-avatar-file-input');
    const pickBtn = document.getElementById('btn-pick-avatar');
    const saveBtn = document.getElementById('btn-save-avatar');
    const removeBtn = document.getElementById('btn-remove-avatar');
    const previewWrap = document.getElementById('settings-avatar-preview-wrap');

    if (pickBtn && fileInput) {
      pickBtn.addEventListener('click', () => fileInput.click());
      fileInput.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        if (file.size > 2 * 1024 * 1024) {
          alert('Image exceeds 2MB limit. Please choose a smaller file.');
          return;
        }
        pendingAvatarFile = file;
        const objectUrl = URL.createObjectURL(file);
        if (previewWrap) {
          previewWrap.innerHTML = `<img src="${objectUrl}" alt="Profile photo preview of ${esc(this.currentUser.name)}" style="width:96px; height:96px; border-radius:var(--radius-sm); object-fit:cover; border:1px solid var(--accent);" />`;
        }
        if (saveBtn) saveBtn.style.display = 'inline-block';
      });
    }

    if (saveBtn) {
      saveBtn.addEventListener('click', async () => {
        if (!pendingAvatarFile) return;
        saveBtn.disabled = true;
        saveBtn.textContent = 'Uploading...';
        const formData = new FormData();
        formData.append('avatar', pendingAvatarFile);
        try {
          const res = await fetch(`${this.apiBase}/api/users/avatar`, {
            method: 'POST',
            headers: this.authHeaders(false),
            credentials: 'include',
            body: formData
          });
          const data = await res.json();
          if (data.success) {
            this.currentUser.avatar_url = data.avatarUrl;
            localStorage.setItem('readora_current_user', JSON.stringify(this.currentUser));
            this.updateUserUI();
            this.showToast('Profile photo updated.');
            this.renderSettings();
          } else {
            this.showModerationFeedback(data.message || 'Failed to upload avatar.', data.moderation);
          }
        } catch (err) {
          alert('Upload failed. Please check network connection.');
        } finally {
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save Photo';
        }
      });
    }

    if (removeBtn) {
      removeBtn.addEventListener('click', async () => {
        if (!confirm('Remove profile photo and revert to monogram initials?')) return;
        try {
          const res = await fetch(`${this.apiBase}/api/users/avatar`, {
            method: 'DELETE',
            headers: this.authHeaders()
          });
          const data = await res.json();
          if (data.success) {
            this.currentUser.avatar_url = null;
            localStorage.setItem('readora_current_user', JSON.stringify(this.currentUser));
            this.updateUserUI();
            this.showToast('Profile photo removed.');
            this.renderSettings();
          }
        } catch (e) {
          alert('Failed to remove photo.');
        }
      });
    }

    // Language switch
    const btnEn = document.getElementById('btn-lang-en');
    const btnHi = document.getElementById('btn-lang-hi');
    if (btnEn) {
      btnEn.addEventListener('click', () => {
        setLanguage('en');
        this.renderSettings();
      });
    }
    if (btnHi) {
      btnHi.addEventListener('click', () => {
        setLanguage('hi');
        this.renderSettings();
      });
    }

    // Blocked list
    try {
      const bRes = await fetch(`${this.apiBase}/api/users/blocked`, { headers: this.authHeaders() });
      if (bRes.ok) {
        const bData = await bRes.json();
        const listEl = document.getElementById('settings-blocked-list');
        if (listEl) {
          if (bData.success && bData.blockedUsers && bData.blockedUsers.length > 0) {
            listEl.innerHTML = bData.blockedUsers.map(u => `
              <div style="display:flex; justify-content:space-between; align-items:center; padding:0.6rem 0; border-bottom:1px solid var(--rule);">
                <div>
                  <strong>${esc(u.name)}</strong> (${esc(u.handle)})
                </div>
                <button type="button" class="btn-icon-quiet" style="font-size:0.8rem; border:1px solid var(--rule); padding:0.3rem 0.6rem;" onclick="window.readoraApp.unblockUser('${esc(u.id)}')">
                  Unblock
                </button>
              </div>
            `).join('');
          } else {
            listEl.textContent = t('blocked_empty', 'You have not blocked any users.');
          }
        }
      }
    } catch (e) {}

    // Logout (clears server httpOnly session cookie + client storage + UI state immediately)
    const logoutBtn = document.getElementById('btn-settings-logout');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', () => this.logout());
    }
  }

  async unblockUser(targetUserId) {
    try {
      const res = await fetch(`${this.apiBase}/api/users/${encodeURIComponent(targetUserId)}/block`, {
        method: 'DELETE',
        headers: this.authHeaders(),
        credentials: 'include'
      });
      const data = await res.json();
      if (data.success) {
        this.showToast('User unblocked.');
        if (window.location.hash === '#/settings') {
          this.renderSettings();
        }
        return true;
      }
    } catch (e) {
      this.showToast('Failed to unblock.');
    }
    return false;
  }

  // ------------------------------------------------------------------------
  // PHASE 7: NOTIFICATIONS (Polling & Modal)
  // ------------------------------------------------------------------------
  initNotifications() {
    if (!this.currentUser) return;
    const notifBtn = document.getElementById('btn-notifications');
    if (notifBtn) notifBtn.style.display = 'inline-flex';

    this.pollNotifications();
    // Poll every 30 seconds, paused when tab is hidden
    if (this.notifPollTimer) clearInterval(this.notifPollTimer);
    this.notifPollTimer = setInterval(() => {
      if (document.visibilityState !== 'hidden') {
        this.pollNotifications();
      }
    }, 30000);
  }

  async pollNotifications() {
    if (!this.currentUser) return;
    try {
      const res = await fetch(`${this.apiBase}/api/notifications/unread-count`, {
        headers: this.authHeaders(),
        credentials: 'include',
        cache: 'no-store'
      });
      if (res.ok) {
        const data = await res.json();
        const badge = document.getElementById('notif-badge');
        if (badge) {
          if (data.count > 0) {
            badge.style.display = 'inline-block';
            badge.textContent = data.count > 99 ? '99+' : data.count;
          } else {
            badge.style.display = 'none';
          }
        }
      }
    } catch (e) {}
  }

  async loadNotifications() {
    const container = document.getElementById('notifications-list-container');
    if (!container) return;
    container.innerHTML = '<p style="color:var(--ink-muted); font-size:0.9rem;">Loading notifications...</p>';

    try {
      const res = await fetch(`${this.apiBase}/api/notifications`, {
        headers: this.authHeaders(),
        credentials: 'include',
        cache: 'no-store'
      });
      if (!res.ok) throw new Error('Failed to fetch');
      const data = await res.json();
      if (!data.success) throw new Error(data.message);

      const { today, this_week, earlier } = data.notifications;
      const total = today.length + this_week.length + earlier.length;

      if (total === 0) {
        container.innerHTML = `
          <div class="editorial-empty-state" style="padding:2rem 0;">
            <p class="empty-state-text">No notifications yet. Activity on your essays, friend requests, and calls will appear here.</p>
          </div>
        `;
        return;
      }

      const renderGroup = (title, items) => {
        if (!items || items.length === 0) return '';
        return `
          <div style="margin-bottom:1.5rem;">
            <div style="font-size:0.75rem; text-transform:uppercase; letter-spacing:0.05em; color:var(--ink-muted); margin-bottom:0.75rem; font-weight:600;">
              ${title}
            </div>
            ${items.map(n => {
              const actorHref = profileLink({ id: n.actor && n.actor.id, handle: n.actor && n.actor.handle });
              const showReqActions = n.type === 'friend_request' && (n.request_status ? n.request_status === 'pending' : !n.read) && n.actor && n.actor.id;
              return `
              <div style="display:flex; gap:0.75rem; align-items:flex-start; padding:0.65rem 0; border-bottom:1px solid var(--rule); ${n.read ? 'opacity:0.75;' : 'font-weight:500;'}">
                <a href="${actorHref}" onclick="document.getElementById('notifications-modal') && document.getElementById('notifications-modal').classList.remove('active');" title="${esc(n.actor.name || 'View profile')}">
                  ${renderAvatarBadge(n.actor, 36, '0.8rem')}
                </a>
                <div style="flex:1;">
                  <div style="font-size:0.85rem; line-height:1.4;">
                    <a href="${actorHref}" class="notif-actor-link" onclick="document.getElementById('notifications-modal') && document.getElementById('notifications-modal').classList.remove('active');">${esc(n.actor.name || 'Reader')}</a>
                    — ${esc(n.message)}
                  </div>
                  <div style="font-size:0.75rem; color:var(--ink-muted); margin-top:0.2rem;" class="tabular-nums">${esc(formatIndianDate(n.created_at))}</div>
                  ${showReqActions ? `
                    <div id="notif-req-actions-${esc(n.id)}" style="display:flex; gap:0.5rem; margin-top:0.5rem;">
                      <button type="button" class="btn-write-primary" style="font-size:0.78rem; padding:0.3rem 0.7rem;"
                              onclick="window.readoraApp.respondToConnectionNotification('${esc(n.actor.id)}', true, '${esc(n.id)}', '${esc(n.actor.name || 'User')}')">Accept</button>
                      <button type="button" class="btn-icon-quiet" style="font-size:0.78rem; padding:0.28rem 0.65rem; border:1px solid var(--rule); color:var(--accent);"
                              onclick="window.readoraApp.respondToConnectionNotification('${esc(n.actor.id)}', false, '${esc(n.id)}', '${esc(n.actor.name || 'User')}')">Reject</button>
                    </div>
                  ` : ''}
                </div>
              </div>
              `;
            }).join('')}
          </div>
        `;
      };

      container.innerHTML = `
        ${renderGroup('Today', today)}
        ${renderGroup('This Week', this_week)}
        ${renderGroup('Earlier', earlier)}
      `;
    } catch (e) {
      container.innerHTML = '<p style="color:var(--accent); font-size:0.9rem;">Failed to load notifications.</p>';
    }
  }

  async respondToConnectionNotification(actorId, accept, notifId = '', actorName = 'User') {
    const actionsRow = notifId ? document.getElementById(`notif-req-actions-${notifId}`) : null;
    if (actionsRow) {
      actionsRow.querySelectorAll('button').forEach(b => { b.disabled = true; });
    }
    if (accept) {
      await this.acceptConnectionRequest(actorId, actorName, false);
    } else {
      await this.rejectConnectionRequest(actorId, actorName, false);
    }
    await this.loadNotifications();
    this.pollNotifications();
  }

  async markAllNotificationsRead() {
    try {
      const res = await fetch(`${this.apiBase}/api/notifications/mark-read`, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include'
      });
      const data = await res.json();
      if (data.success) {
        const badge = document.getElementById('notif-badge');
        if (badge) badge.style.display = 'none';
        this.loadNotifications();
        this.showToast('All notifications marked as read.');
      }
    } catch (e) {}
  }

  // ------------------------------------------------------------------------
  // PHASE 6: CONNECTION & FOLLOW REQUEST CONTROLS
  // ------------------------------------------------------------------------
  async sendConnectionRequest(targetUserId, targetName = 'User', fromConnectionsHub = false) {
    if (!this.currentUser) {
      this.showToast('Please sign in to send connection requests.');
      return;
    }
    try {
      const res = await fetch(`${this.apiBase}/api/friends/request`, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include',
        body: JSON.stringify({ targetUserId })
      });
      const d = await res.json();
      this.showToast(d.message || `Follow request sent to ${targetName}.`);
      this.fetchFeaturedWriters();
      if (fromConnectionsHub) {
        this.renderConnectionsView(this.connectionsState.tab, { skipScroll: true });
      } else {
        this.refreshCurrentProfileIfMatches(targetUserId);
      }
    } catch (e) {
      this.showToast('Failed to send connection request.');
    }
  }

  async cancelConnectionRequest(targetUserId, targetName = 'User', fromConnectionsHub = false) {
    if (!this.currentUser) return;
    try {
      const res = await fetch(`${this.apiBase}/api/friends/cancel`, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include',
        body: JSON.stringify({ targetUserId })
      });
      const d = await res.json();
      this.showToast(d.message || 'Request cancelled.');
      this.fetchFeaturedWriters();
      if (fromConnectionsHub) {
        this.renderConnectionsView(this.connectionsState.tab, { skipScroll: true });
      } else {
        this.refreshCurrentProfileIfMatches(targetUserId);
      }
    } catch (e) {
      this.showToast('Failed to cancel request.');
    }
  }

  async acceptConnectionRequest(requesterId, requesterName = 'User', fromConnectionsHub = false) {
    if (!this.currentUser) return;
    try {
      const res = await fetch(`${this.apiBase}/api/friends/accept`, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include',
        body: JSON.stringify({ requesterId })
      });
      const d = await res.json();
      this.showToast(d.message || `Connected with ${requesterName}.`);
      this.fetchFeaturedWriters();
      if (fromConnectionsHub) {
        this.renderConnectionsView(this.connectionsState.tab, { skipScroll: true });
      } else {
        this.refreshCurrentProfileIfMatches(requesterId);
      }
    } catch (e) {
      this.showToast('Failed to accept request.');
    }
  }

  async rejectConnectionRequest(requesterId, requesterName = 'User', fromConnectionsHub = false) {
    if (!this.currentUser) return;
    try {
      const res = await fetch(`${this.apiBase}/api/friends/decline`, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include',
        body: JSON.stringify({ requesterId })
      });
      const d = await res.json();
      this.showToast(d.message || 'Request rejected.');
      this.fetchFeaturedWriters();
      if (fromConnectionsHub) {
        this.renderConnectionsView(this.connectionsState.tab, { skipScroll: true });
      } else {
        this.refreshCurrentProfileIfMatches(requesterId);
      }
    } catch (e) {
      this.showToast('Failed to reject request.');
    }
  }

  async removeConnectionFromHub(targetUserId, targetName = 'User') {
    if (!confirm(`Remove ${targetName} from your connections?`)) return;
    try {
      const res = await fetch(`${this.apiBase}/api/friends/${encodeURIComponent(targetUserId)}`, {
        method: 'DELETE',
        headers: this.authHeaders(),
        credentials: 'include'
      });
      const d = await res.json();
      this.showToast(d.message || 'Connection removed.');
      this.fetchFeaturedWriters();
      this.renderConnectionsView('connections', { skipScroll: true });
    } catch (e) {
      this.showToast('Failed to remove connection.');
    }
  }

  refreshCurrentProfileIfMatches(targetUserId) {
    const hash = window.location.hash || '';
    const m = /^#\/(u|profile)\/(.+)$/.exec(hash);
    if (m) {
      this.renderProfileView(decodeURIComponent(m[2]), { skipScroll: true });
    } else if (this.activeProfileIdentifier === targetUserId) {
      this.renderProfileView(this.activeProfileIdentifier, { skipScroll: true });
    }
  }

  async checkFriendshipStatus(targetUserId) {
    try {
      const res = await fetch(`${this.apiBase}/api/friends/status/${encodeURIComponent(targetUserId)}`, {
        headers: this.authHeaders(),
        credentials: 'include'
      });
      if (res.ok) {
        const data = await res.json();
        this.currentFriendStatus = data.status;
        const container = document.getElementById('profile-connection-actions');
        if (container) {
          this.refreshCurrentProfileIfMatches(targetUserId);
        }
      }
    } catch (e) {}
  }

  async handleProfileFriendAction(targetUserId, targetName = 'this user') {
    if (!this.currentUser) {
      this.showToast('Please sign in to connect with users.');
      return;
    }

    const st = this.currentFriendStatus || 'none';
    if (st === 'none') {
      await this.sendConnectionRequest(targetUserId, targetName, false);
    } else if (st === 'pending_outgoing') {
      await this.cancelConnectionRequest(targetUserId, targetName, false);
    } else if (st === 'pending_incoming') {
      await this.acceptConnectionRequest(targetUserId, targetName, false);
    } else if (st === 'friends') {
      if (confirm(`Remove ${targetName} from your connections?`)) {
        try {
          const res = await fetch(`${this.apiBase}/api/friends/${encodeURIComponent(targetUserId)}`, {
            method: 'DELETE',
            headers: this.authHeaders(),
            credentials: 'include'
          });
          const d = await res.json();
          this.showToast(d.message || 'Connection removed.');
          this.fetchFeaturedWriters();
          this.refreshCurrentProfileIfMatches(targetUserId);
        } catch (e) {
          this.showToast('Failed to remove connection.');
        }
      }
    }
  }

  // ------------------------------------------------------------------------
  // PHASE 8: AUDIO / VIDEO CALLS (LiveKit, Friends Only)
  // ------------------------------------------------------------------------
  async initiateCall(targetUserId, targetName) {
    if (!this.currentUser) {
      this.showToast('Please sign in to make calls.');
      return;
    }

    const modal = document.getElementById('call-modal');
    const titleEl = document.getElementById('call-title');
    const statusEl = document.getElementById('call-status-text');
    const avatarEl = document.getElementById('call-user-avatar');
    if (modal) modal.classList.add('active');
    if (titleEl) titleEl.textContent = `Call with ${targetName}`;
    if (statusEl) statusEl.textContent = 'Connecting...';
    if (avatarEl) avatarEl.textContent = (targetName || 'RD').substring(0, 2).toUpperCase();

    this.callDurationSec = 0;
    this.isMuted = false;
    this.isVideoEnabled = false;

    try {
      const res = await fetch(`${this.apiBase}/api/calls/token`, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include',
        body: JSON.stringify({ targetUserId })
      });
      const data = await res.json();
      if (!data.success) {
        if (statusEl) statusEl.textContent = data.message;
        setTimeout(() => { if (modal) modal.classList.remove('active'); }, 2500);
        return;
      }

      this.currentCallData = data;
      if (statusEl) statusEl.textContent = 'Connected (Audio-only)';

      // 40 second missed-call timeout if target does not answer
      this.callMissedTimer = setTimeout(async () => {
        if (statusEl && statusEl.textContent === 'Connecting...') {
          statusEl.textContent = 'No answer. Call missed.';
          await fetch(`${this.apiBase}/api/calls/missed`, {
            method: 'POST',
            headers: this.authHeaders(),
            credentials: 'include',
            body: JSON.stringify({ targetUserId, room: data.room })
          }).catch(() => {});
          setTimeout(() => this.endCall(), 2000);
        }
      }, 40000);

      // Start call timer
      if (this.callTimer) clearInterval(this.callTimer);
      const durEl = document.getElementById('call-duration-text');
      this.callTimer = setInterval(() => {
        this.callDurationSec++;
        const mins = String(Math.floor(this.callDurationSec / 60)).padStart(2, '0');
        const secs = String(this.callDurationSec % 60).padStart(2, '0');
        if (durEl) durEl.textContent = `${mins}:${secs}`;
      }, 1000);

    } catch (e) {
      if (statusEl) statusEl.textContent = 'Call failed to connect.';
      setTimeout(() => { if (modal) modal.classList.remove('active'); }, 2000);
    }
  }

  endCall() {
    if (this.callMissedTimer) clearTimeout(this.callMissedTimer);
    if (this.callTimer) clearInterval(this.callTimer);
    if (this.localStream) {
      this.localStream.getTracks().forEach(t => t.stop());
      this.localStream = null;
    }
    const modal = document.getElementById('call-modal');
    if (modal) modal.classList.remove('active');
    const vidContainer = document.getElementById('call-video-container');
    if (vidContainer) vidContainer.style.display = 'none';
    this.showToast('Call ended.');
  }

  async toggleCallVideo() {
    const vidContainer = document.getElementById('call-video-container');
    const videoEl = document.getElementById('call-local-video');
    const btn = document.getElementById('btn-call-video');

    if (this.isVideoEnabled) {
      if (this.localStream) {
        this.localStream.getVideoTracks().forEach(t => t.stop());
      }
      this.isVideoEnabled = false;
      if (vidContainer) vidContainer.style.display = 'none';
      if (btn) btn.textContent = '📷 Camera';
    } else {
      try {
        if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
          const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          this.localStream = stream;
          if (videoEl) videoEl.srcObject = stream;
          if (vidContainer) vidContainer.style.display = 'block';
          this.isVideoEnabled = true;
          if (btn) btn.textContent = '📷 Camera Off';
        } else {
          this.showToast('Camera not available on this device.');
        }
      } catch (e) {
        this.showToast('Unable to access camera.');
      }
    }
  }

  toggleCallMute() {
    const btn = document.getElementById('btn-call-mute');
    this.isMuted = !this.isMuted;
    if (btn) {
      btn.textContent = this.isMuted ? '🔇 Unmute' : '🎤 Mute';
    }
    this.showToast(this.isMuted ? 'Microphone muted.' : 'Microphone unmuted.');
  }

  // ------------------------------------------------------------------------
  // PHASE 10: GROUPED SEARCH DROPDOWN (Essays, Writers, Topics)
  // ------------------------------------------------------------------------
  async executeGroupedSearch(query) {
    const dropdown = document.getElementById('search-results-dropdown');
    if (!dropdown) return;

    try {
      const res = await fetch(`${this.apiBase}/api/search?q=${encodeURIComponent(query)}`, { headers: this.authHeaders() });
      if (!res.ok) return;
      const data = await res.json();
      if (!data.success) return;

      const { essays, writers, topics } = data;
      const total = essays.length + writers.length + topics.length;

      if (total === 0) {
        dropdown.innerHTML = `
          <div style="padding:1rem 0.5rem; text-align:center; color:var(--ink-muted); font-size:0.85rem;">
            No matching essays, writers, or topics found.
          </div>
        `;
        dropdown.style.display = 'block';
        return;
      }

      let html = '';

      if (essays.length > 0) {
        html += `<div class="search-group-header">Essays (${essays.length})</div>`;
        html += essays.map(e => `
          <div class="search-result-item" onclick="window.readoraApp.openFullArticle('${esc(e.id)}'); document.getElementById('search-results-dropdown').style.display='none';">
            <span class="search-item-title">${esc(e.title)}</span>
            <span class="search-item-meta">
              <a class="author-link" href="${profileLink({ id: e.author_id, handle: e.handle })}" onclick="event.stopPropagation(); document.getElementById('search-results-dropdown').style.display='none';">${esc(e.author)}</a>
              · ${esc(e.category)} · ${esc(e.readTime)}
            </span>
          </div>
        `).join('');
      }

      if (writers.length > 0) {
        html += `<div class="search-group-header">Writers (${writers.length})</div>`;
        html += writers.map(w => `
          <a class="search-result-item" href="${profileLink({ id: w.id, handle: w.handle })}" onclick="document.getElementById('search-results-dropdown').style.display='none';">
            <span class="search-item-title" style="display:flex; align-items:center; gap:0.5rem;">
              ${renderAvatarBadge(w, 24, '0.65rem')}
              <span>${esc(w.name)}</span>
              <span style="font-size:0.8rem; color:var(--ink-muted);">${esc(w.handle)}</span>
            </span>
            <span class="search-item-meta">${esc(w.readers)} · ${esc(w.bio || 'Author on Readora')}</span>
          </a>
        `).join('');
      }

      if (topics.length > 0) {
        html += `<div class="search-group-header">Topics (${topics.length})</div>`;
        html += topics.map(tp => `
          <div class="search-result-item" onclick="window.readoraApp.filterByTopic('${esc(tp.name)}'); document.getElementById('search-results-dropdown').style.display='none';">
            <span class="search-item-title">${esc(tp.name)}</span>
            <span class="search-item-meta">${formatIndianNumber(tp.count)} essays published</span>
          </div>
        `).join('');
      }

      dropdown.innerHTML = html;
      dropdown.style.display = 'block';

    } catch (e) {
      console.error('Grouped search error:', e);
    }
  }

  // --------------------------------------------------------------------------
  // PRIVATE DIRECT MESSAGING SYSTEM
  // --------------------------------------------------------------------------
  initMessagesBadge() {
    if (!this.currentUser) return;
    this.pollMessagesBadge();
    if (this.msgBadgePollTimer) clearInterval(this.msgBadgePollTimer);
    this.msgBadgePollTimer = setInterval(() => {
      if (document.visibilityState !== 'hidden') {
        this.pollMessagesBadge();
      }
    }, 30000);
  }

  async pollMessagesBadge() {
    if (!this.currentUser) return;
    try {
      const res = await fetch(`${this.apiBase}/api/messages/unread-count`, {
        headers: this.authHeaders(),
        credentials: 'include',
        cache: 'no-store'
      });
      if (res.ok) {
        const data = await res.json();
        const badge = document.getElementById('msg-badge');
        const mobBadge = document.getElementById('mob-msg-badge');
        const count = data.count || 0;
        if (badge) {
          if (count > 0) {
            badge.style.display = 'inline-block';
            badge.textContent = count > 99 ? '99+' : count;
          } else {
            badge.style.display = 'none';
          }
        }
        if (mobBadge) {
          if (count > 0) {
            mobBadge.style.display = 'inline-block';
            mobBadge.textContent = count > 99 ? '99+' : count;
          } else {
            mobBadge.style.display = 'none';
          }
        }
      }
    } catch (e) {}
  }

  startActiveChatPolling(convId) {
    this.stopActiveChatPolling();
    this.activeChatConvId = convId;
    this.chatPollInterval = setInterval(() => {
      if (document.visibilityState !== 'hidden' && this.activeChatConvId === convId) {
        this.pollActiveChat(convId);
      }
    }, 5000);
  }

  stopActiveChatPolling() {
    if (this.chatPollInterval) {
      clearInterval(this.chatPollInterval);
      this.chatPollInterval = null;
    }
    this.activeChatConvId = null;
  }

  async renderMessagesView(convId, navCtx = {}) {
    const msgView = document.getElementById('messages-view');
    if (!msgView) return;

    if (!this.currentUser) {
      this.stopActiveChatPolling();
      msgView.innerHTML = this.authHydrated ? `
        <div class="editorial-empty-state" style="padding: 3rem 1rem;">
          <h3 class="empty-state-title">${esc(t('nav_messages', 'Direct Messages'))}</h3>
          <p class="empty-state-text">Please sign in to read and send messages.</p>
          <a href="login.html" class="empty-state-action" style="display:inline-block; margin-top:1rem; text-decoration:none;">Log In to Readora →</a>
        </div>
      ` : `<p style="color:var(--ink-muted); padding:2rem 0;">Loading messages...</p>`;
      this.applyNavigationScroll(navCtx);
      return;
    }

    if (convId) {
      await this.renderConversationChat(convId);
      this.applyNavigationScroll(navCtx);
    } else {
      this.stopActiveChatPolling();
      await this.renderConversationList();
      this.applyNavigationScroll(navCtx);
    }
  }

  async renderConversationList() {
    const msgView = document.getElementById('messages-view');
    if (!msgView) return;

    msgView.innerHTML = `
      <div style="display:flex; align-items:flex-end; justify-content:space-between; flex-wrap:wrap; gap:1rem; padding-bottom:1.5rem; margin-bottom:1.5rem; border-bottom:1px solid var(--rule);">
        <div>
          <h2 style="font-family:var(--font-serif); font-size:2rem; font-weight:500; margin-bottom:0.4rem;">
            ${esc(t('messages_title', 'Direct Messages'))}
          </h2>
          <p style="color:var(--ink-muted); font-size:0.95rem;">
            Private discussions between accepted connections.
          </p>
        </div>
        <a href="#/connections" class="btn-icon-quiet" style="text-decoration:none; font-size:0.85rem; padding:0.42rem 0.9rem; border:1px solid var(--rule);">
          Manage Connections →
        </a>
      </div>
      <div id="conversations-list-container">
        <p style="color:var(--ink-muted); font-size:0.9rem;">${esc(t('loading', 'Loading...'))}</p>
      </div>
    `;

    try {
      const res = await fetch(`${this.apiBase}/api/conversations`, {
        headers: this.authHeaders(),
        credentials: 'include',
        cache: 'no-store'
      });
      const data = await res.json();
      const container = document.getElementById('conversations-list-container');
      if (!container) return;

      if (!data.success || !Array.isArray(data.conversations) || data.conversations.length === 0) {
        container.innerHTML = `
          <div class="editorial-empty-state" style="padding: 3rem 1rem;">
            <p class="empty-state-text">${esc(t('messages_empty', 'You have not started any conversations yet. Connect with writers to begin messaging.'))}</p>
            <a href="#/connections/discover" class="empty-state-action" style="display:inline-block; margin-top:1rem; text-decoration:none;">Discover Users →</a>
          </div>
        `;
        return;
      }

      container.innerHTML = `
        <div class="conversation-list">
          ${data.conversations.map(c => {
            const u = c.otherUser || { name: 'Deleted user', handle: '@deleted' };
            const unreadBadge = c.unreadCount > 0
              ? `<span class="conversation-unread-badge">${c.unreadCount}</span>`
              : '';
            const previewText = c.preview || 'No messages yet';
            const timeStr = c.last_message_at ? formatIndianDate(c.last_message_at) : '';
            const hasProfile = u && u.id && u.handle !== '@deleted';

            return `
              <div class="conversation-card ${c.unreadCount > 0 ? 'unread' : ''}" onclick="window.location.hash='#/messages/${esc(c.id)}'">
                ${hasProfile
                  ? `<a href="${profileLink(u)}" onclick="event.stopPropagation();" title="View ${esc(u.name)}'s profile">${renderAvatarBadge(u, 44, '1rem')}</a>`
                  : renderAvatarBadge(u, 44, '1rem')}
                <div class="conversation-card-body">
                  <div class="conversation-card-header">
                    ${hasProfile
                      ? `<a href="${profileLink(u)}" class="conversation-card-name author-link" onclick="event.stopPropagation();">${esc(u.name)}</a>`
                      : `<span class="conversation-card-name">${esc(u.name)}</span>`}
                    <span class="conversation-card-time">${esc(timeStr)}</span>
                  </div>
                  <div style="display:flex; align-items:center; justify-content:space-between; gap:0.5rem;">
                    <span class="conversation-card-preview">${esc(previewText)}</span>
                    ${unreadBadge}
                  </div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;
    } catch (e) {
      const container = document.getElementById('conversations-list-container');
      if (container) {
        container.innerHTML = `<p style="color:var(--accent); font-size:0.9rem;">Failed to load conversations.</p>`;
      }
    }
  }

  async renderConversationChat(convId) {
    const msgView = document.getElementById('messages-view');
    if (!msgView) return;

    this.chatEarlierMessages = [];
    this.chatHasMore = false;

    msgView.innerHTML = `
      <div id="active-chat-wrapper" class="chat-container">
        <div class="chat-header" style="justify-content:space-between;">
          <div class="chat-header-user">
            <a href="#/messages" class="btn-icon-quiet" style="text-decoration:none; display:inline-flex; align-items:center; justify-content:center; font-size:1.1rem; width:32px; height:32px;" title="${esc(t('conversation_back', 'Back to Conversations'))}">
              ←
            </a>
            <div id="chat-header-user-info" style="display:flex; align-items:center; gap:0.6rem;">
              <span style="font-size:0.9rem; color:var(--ink-muted);">${esc(t('loading', 'Loading...'))}</span>
            </div>
          </div>
          <div id="chat-header-actions" style="display:flex; align-items:center; gap:0.5rem;"></div>
        </div>
        <div id="chat-readonly-banner" style="display:none;" class="chat-banner-readonly">
          ${esc(t('conversation_readonly_banner', 'This conversation is read-only because you are no longer connected.'))}
        </div>
        <div id="chat-messages-stream" class="chat-stream">
          <p style="color:var(--ink-muted); font-size:0.9rem; text-align:center;">${esc(t('loading', 'Loading messages...'))}</p>
        </div>
        <div id="chat-composer-wrap" class="chat-composer-wrap">
          <div id="chat-attachment-preview" class="chat-attachment-preview" style="display:none;"></div>
          <textarea id="chat-message-input" class="chat-composer-area" maxlength="2000" placeholder="${esc(t('message_placeholder', 'Write a message... (Shift+Enter for newline)'))}"></textarea>
          <div class="chat-composer-footer">
            <div style="display:flex; align-items:center; gap:0.75rem;">
              <label class="btn-secondary-quiet" style="cursor:pointer; padding:0.35rem 0.65rem; font-size:0.8rem;" title="Attach moderated image">
                <span>📎 Image</span>
                <input type="file" id="chat-attachment-input" accept="image/jpeg,image/png,image/webp,image/gif" style="display:none;">
              </label>
              <span id="chat-char-counter" class="chat-char-count">2000 ${esc(t('chars_remaining', 'characters remaining'))}</span>
            </div>
            <button type="button" id="btn-send-message" class="btn-write-primary" style="padding:0.45rem 1.1rem; font-size:0.85rem;">
              ${esc(t('send_btn', 'Send'))}
            </button>
          </div>
        </div>
      </div>
    `;

    this.pendingChatAttachmentUrl = null;
    // Fetch initial messages and conversation status
    await this.fetchAndRenderMessages(convId, true);

    // Bind composer events
    const textarea = document.getElementById('chat-message-input');
    const sendBtn = document.getElementById('btn-send-message');
    const charCounter = document.getElementById('chat-char-counter');
    const attachInput = document.getElementById('chat-attachment-input');

    if (attachInput) {
      attachInput.addEventListener('change', async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const preview = document.getElementById('chat-attachment-preview');
        if (preview) {
          preview.style.display = 'flex';
          preview.innerHTML = `<span style="color:var(--ink-muted);">Scanning &amp; uploading image...</span>`;
        }
        const fd = new FormData();
        fd.append('image', file);
        try {
          const upRes = await fetch(`${this.apiBase}/api/upload/image`, {
            method: 'POST',
            headers: this.authHeaders(false),
            credentials: 'include',
            body: fd
          });
          const upData = await upRes.json();
          if (upRes.ok && upData.success && upData.url) {
            this.pendingChatAttachmentUrl = upData.url;
            if (preview) {
              preview.innerHTML = `
                <img src="${esc(upData.url)}" alt="Attachment preview">
                <span style="flex:1;">Image ready to send</span>
                <button type="button" class="btn-icon-quiet" style="font-size:0.78rem;" onclick="window.readoraApp.clearPendingChatAttachment()">Remove</button>
              `;
            }
          } else {
            this.pendingChatAttachmentUrl = null;
            if (preview) preview.style.display = 'none';
            this.showModerationFeedback(upData.message || 'Image could not be uploaded.', upData.moderation);
          }
        } catch (err) {
          this.pendingChatAttachmentUrl = null;
          if (preview) preview.style.display = 'none';
          this.showToast('Network error while uploading image.');
        } finally {
          attachInput.value = '';
        }
      });
    }

    if (textarea) {
      textarea.addEventListener('input', () => {
        const remaining = 2000 - textarea.value.length;
        if (charCounter) {
          charCounter.textContent = `${remaining} ${t('chars_remaining', 'characters remaining')}`;
        }
      });

      textarea.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          this.sendMessage(convId);
        }
      });
    }

    if (sendBtn) {
      sendBtn.addEventListener('click', () => this.sendMessage(convId));
    }

    // Start 5-second polling for open conversation
    this.startActiveChatPolling(convId);

    // Mark as read immediately on open
    this.markConversationAsRead(convId);
  }

  async loadOlderMessages(convId) {
    const oldest = (this.chatEarlierMessages && this.chatEarlierMessages[0]) || null;
    const cursor = oldest && oldest.created_at ? oldest.created_at : null;
    if (!cursor) return;
    try {
      const res = await fetch(`${this.apiBase}/api/conversations/${encodeURIComponent(convId)}/messages?limit=100&before=${encodeURIComponent(cursor)}`, {
        headers: this.authHeaders(),
        credentials: 'include',
        cache: 'no-store'
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data.success && Array.isArray(data.messages)) {
        const existingIds = new Set(this.chatEarlierMessages.map(m => m.id));
        const older = data.messages.filter(m => !existingIds.has(m.id));
        this.chatEarlierMessages = [...older, ...this.chatEarlierMessages];
        this.chatHasMore = Boolean(data.hasMore);
        await this.fetchAndRenderMessages(convId, false, true);
      }
    } catch (e) {}
  }

  async fetchAndRenderMessages(convId, isInitialLoad = false, preserveOlderScroll = false) {
    try {
      const res = await fetch(`${this.apiBase}/api/conversations/${encodeURIComponent(convId)}/messages?limit=200`, {
        headers: this.authHeaders(),
        credentials: 'include',
        cache: 'no-store'
      });
      if (!res.ok) {
        if (res.status === 404) {
          const stream = document.getElementById('chat-messages-stream');
          if (stream) {
            stream.innerHTML = `<div class="editorial-empty-state"><p class="empty-state-text">${esc(t('conversation_blocked_banner', 'This conversation is unavailable due to privacy settings.'))}</p></div>`;
          }
          const composer = document.getElementById('chat-composer-wrap');
          if (composer) composer.style.display = 'none';
        }
        return;
      }

      const data = await res.json();
      if (!data.success) return;

      const otherUser = data.otherUser || { name: 'Deleted user', handle: '@deleted' };
      const hasProfile = otherUser && otherUser.id && otherUser.handle !== '@deleted';
      const headerInfo = document.getElementById('chat-header-user-info');
      if (headerInfo) {
        const statusLabel = data.isReadOnly ? '(Read-only)' : '· Connected';
        headerInfo.innerHTML = hasProfile
          ? `<a class="chat-user-link" href="${profileLink(otherUser)}">
               ${renderAvatarBadge(otherUser, 34, '0.85rem')}
               <div>
                 <span class="chat-user-name" style="font-weight:500; font-size:0.94rem; color:var(--ink);">${esc(otherUser.name)}</span>
                 <span style="font-size:0.75rem; color:var(--ink-muted); margin-left:0.35rem;">${statusLabel}</span>
               </div>
             </a>`
          : `${renderAvatarBadge(otherUser, 34, '0.85rem')}
             <div>
               <span style="font-weight:500; font-size:0.94rem; color:var(--ink);">${esc(otherUser.name)}</span>
               <span style="font-size:0.75rem; color:var(--ink-muted); margin-left:0.35rem;">${statusLabel}</span>
             </div>`;
      }

      const headerActions = document.getElementById('chat-header-actions');
      if (headerActions) {
        headerActions.innerHTML = (!data.isReadOnly && hasProfile)
          ? `<button type="button" class="btn-icon-quiet" style="font-size:0.82rem; padding:0.35rem 0.7rem; border:1px solid var(--rule);"
                     onclick="window.readoraApp.initiateCall('${esc(otherUser.id)}', '${esc(otherUser.name)}')">📞 Call</button>`
          : '';
      }

      // Read-only banner & composer toggle
      const roBanner = document.getElementById('chat-readonly-banner');
      const composer = document.getElementById('chat-composer-wrap');
      if (roBanner) roBanner.style.display = data.isReadOnly ? 'block' : 'none';
      if (composer) composer.style.display = data.isReadOnly ? 'none' : 'block';

      // Merge any older loaded slices with latest slice in chronological order
      const latestMessages = data.messages || [];
      const latestIds = new Set(latestMessages.map(m => m.id));
      const olderOnly = (this.chatEarlierMessages || []).filter(m => !latestIds.has(m.id));
      const allMessages = [...olderOnly, ...latestMessages];
      if (olderOnly.length === 0) {
        this.chatEarlierMessages = [...latestMessages];
        this.chatHasMore = Boolean(data.hasMore);
      } else {
        this.chatEarlierMessages = allMessages;
      }

      const stream = document.getElementById('chat-messages-stream');
      if (!stream) return;

      if (allMessages.length === 0) {
        stream.innerHTML = `<p style="color:var(--ink-muted); font-size:0.85rem; text-align:center; margin:auto 0;">No messages yet. Send a note to say hello.</p>`;
        return;
      }

      const loadMoreHtml = this.chatHasMore
        ? `<div class="chat-load-more-wrap"><button type="button" class="btn-icon-quiet" style="font-size:0.8rem; padding:0.35rem 0.75rem; border:1px solid var(--rule);" onclick="window.readoraApp.loadOlderMessages('${esc(convId)}')">Load earlier messages</button></div>`
        : '';

      const msgHtml = loadMoreHtml + allMessages.map(m => {
        const isSent = m.is_mine;
        const rowClass = isSent ? 'sent' : 'received';
        const bubbleClass = m.is_deleted ? 'deleted' : (isSent ? 'sent' : 'received');
        const displayText = m.is_deleted ? esc(t('deleted_message', 'This message was deleted.')) : m.body;
        const safeAttach = (!m.is_deleted && m.attachment_url && (/^(https?:\/\/|\/uploads\/|data:image\/)/i.test(m.attachment_url)))
          ? `<img src="${esc(m.attachment_url)}" alt="Shared image" class="chat-attachment-img">`
          : '';
        const timeIST = formatMessageTimeIST(m.created_at);
        const deleteAction = (isSent && !m.is_deleted)
          ? `<button type="button" class="chat-delete-btn" title="Delete message" onclick="window.readoraApp.deleteMessage('${esc(m.id)}', '${esc(convId)}')">✕ ${esc(t('delete_message_btn', 'Delete'))}</button>`
          : '';
        const reportAction = (!isSent && !m.is_deleted)
          ? `<button type="button" class="btn-report-inline" title="Report message" onclick="window.readoraApp.openReportModal('message', '${esc(m.id)}', 'Direct Message')">🚩 Report</button>`
          : '';

        return `
          <div class="chat-message-row ${rowClass}" id="chat-msg-${esc(m.id)}">
            <div class="chat-bubble ${bubbleClass}">
              <div>${displayText}</div>
              ${safeAttach}
            </div>
            <div class="chat-meta">
              <span>${esc(timeIST)}</span>
              ${deleteAction}
              ${reportAction}
            </div>
          </div>
        `;
      }).join('');

      const prevScrollHeight = stream.scrollHeight;
      const isScrolledToBottom = stream.scrollHeight - stream.clientHeight <= stream.scrollTop + 50;
      stream.innerHTML = msgHtml;

      if (preserveOlderScroll) {
        stream.scrollTop = Math.max(0, stream.scrollHeight - prevScrollHeight);
      } else if (isInitialLoad || isScrolledToBottom) {
        stream.scrollTop = stream.scrollHeight;
      }
    } catch (err) {
      console.error('Fetch messages error:', err);
    }
  }

  async pollActiveChat(convId) {
    if (this.activeChatConvId !== convId) return;
    await this.fetchAndRenderMessages(convId, false);
    await this.markConversationAsRead(convId);
  }

  clearPendingChatAttachment() {
    this.pendingChatAttachmentUrl = null;
    const preview = document.getElementById('chat-attachment-preview');
    if (preview) {
      preview.style.display = 'none';
      preview.innerHTML = '';
    }
  }

  async sendMessage(convId) {
    const input = document.getElementById('chat-message-input');
    const sendBtn = document.getElementById('btn-send-message');
    if (!input || !sendBtn) return;

    const text = input.value.trim();
    const attachmentUrl = this.pendingChatAttachmentUrl || '';
    if (!text && !attachmentUrl) return;

    if (text.length > 2000) {
      this.showToast('Message exceeds 2000 characters limit.');
      return;
    }

    sendBtn.disabled = true;
    sendBtn.textContent = t('sending_btn', 'Sending...');

    try {
      const res = await fetch(`${this.apiBase}/api/conversations/${encodeURIComponent(convId)}/messages`, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include',
        body: JSON.stringify({ body: text, attachmentUrl: attachmentUrl || undefined })
      });

      const data = await res.json();
      if (res.status === 429) {
        this.showToast(t('too_many_messages_err', 'Too many messages. Please slow down.'));
      } else if (res.status === 403 || res.status === 422) {
        this.showModerationFeedback(data.message || t('must_be_friends_err', 'You must be connected to send messages.'), data.moderation);
      } else if (data.success) {
        input.value = '';
        this.clearPendingChatAttachment();
        const charCounter = document.getElementById('chat-char-counter');
        if (charCounter) charCounter.textContent = `2000 ${t('chars_remaining', 'characters remaining')}`;
        await this.fetchAndRenderMessages(convId, true);
      } else {
        this.showModerationFeedback(data.message || 'Failed to send message.', data.moderation);
      }
    } catch (e) {
      this.showToast('Failed to send message. Please check connection.');
    } finally {
      sendBtn.disabled = false;
      sendBtn.textContent = t('send_btn', 'Send');
      input.focus();
    }
  }

  async deleteMessage(msgId, convId) {
    const confirmPrompt = t('confirm_delete_msg', 'Delete this message for everyone?');
    if (!confirm(confirmPrompt)) return;

    try {
      const res = await fetch(`${this.apiBase}/api/messages/${encodeURIComponent(msgId)}`, {
        method: 'DELETE',
        headers: this.authHeaders(),
        credentials: 'include'
      });

      const data = await res.json();
      if (data.success) {
        this.showToast('Message deleted.');
        await this.fetchAndRenderMessages(convId, false);
      } else {
        this.showToast(data.message || 'Unable to delete message.');
      }
    } catch (e) {
      this.showToast('Failed to delete message.');
    }
  }

  async markConversationAsRead(convId) {
    try {
      await fetch(`${this.apiBase}/api/conversations/${encodeURIComponent(convId)}/read`, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include'
      });
      this.pollMessagesBadge();
    } catch (e) {}
  }

  async openDirectChatWithUser(targetUserId) {
    if (!this.currentUser) {
      this.showToast('Please sign in to message connections.');
      return;
    }
    try {
      const res = await fetch(`${this.apiBase}/api/conversations/${encodeURIComponent(targetUserId)}`, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include'
      });
      const data = await res.json();
      if (data.success && data.conversation) {
        window.location.hash = `#/messages/${data.conversation.id}`;
      } else {
        this.showToast(data.message || 'Unable to start conversation.');
      }
    } catch (e) {
      this.showToast('Failed to open conversation.');
    }
  }

  // ------------------------------------------------------------------------
  // REPORTING, ACCOUNT APPEALS & ADMIN MODERATION DASHBOARD
  // ------------------------------------------------------------------------
  openReportModal(targetType, targetId, label = '') {
    if (!this.currentUser) {
      this.showToast('Please sign in to report content.');
      return;
    }
    this.activeReportTarget = { targetType, targetId };
    const modal = document.getElementById('report-modal');
    const lbl = document.getElementById('report-target-label');
    const details = document.getElementById('report-details-input');
    if (lbl) lbl.textContent = `Reporting ${targetType}${label ? `: ${label}` : ''}`;
    if (details) details.value = '';
    if (modal) modal.classList.add('active');
  }

  async submitReport() {
    if (!this.activeReportTarget) return;
    const category = document.getElementById('report-category-select')?.value || 'other';
    const details = document.getElementById('report-details-input')?.value.trim() || '';
    const btn = document.getElementById('btn-submit-report');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Submitting...';
    }
    try {
      const res = await fetch(`${this.apiBase}/api/moderation/reports`, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include',
        body: JSON.stringify({
          targetType: this.activeReportTarget.targetType,
          targetId: this.activeReportTarget.targetId,
          category,
          details
        })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        this.showToast(data.message || 'Report submitted privately.');
        const modal = document.getElementById('report-modal');
        if (modal) modal.classList.remove('active');
      } else {
        this.showToast(data.message || 'Unable to submit report.');
      }
    } catch (e) {
      this.showToast('Network error while submitting report.');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Submit Report';
      }
    }
  }

  async openAppealModal() {
    if (!this.currentUser) {
      window.location.href = 'login.html';
      return;
    }
    const modal = document.getElementById('appeal-modal');
    if (modal) modal.classList.add('active');
    await this.loadAppealModalData();
  }

  async loadAppealModalData() {
    const statusEl = document.getElementById('appeal-modal-status');
    const histEl = document.getElementById('appeal-modal-history');
    const form = document.getElementById('submit-appeal-form');
    if (statusEl) statusEl.textContent = 'Loading account safety details...';

    try {
      const res = await fetch(`${this.apiBase}/api/moderation/appeals`, {
        headers: this.authHeaders(),
        credentials: 'include',
        cache: 'no-store'
      });
      const data = await res.json();
      if (!res.ok || !data.success || !data.account) {
        if (statusEl) statusEl.textContent = data.message || 'Unable to load appeal status.';
        return;
      }

      const acc = data.account;
      const untilTxt = acc.suspended_until ? ` (until ${new Date(acc.suspended_until).toLocaleString()})` : '';
      if (statusEl) {
        statusEl.innerHTML = `
          <div><strong>Account Status:</strong> ${esc(acc.moderation_status)}${esc(untilTxt)} · <strong>Violations:</strong> ${Number(acc.violation_count || 0)}</div>
          ${acc.suspension_reason ? `<div style="margin-top:0.3rem;"><strong>Reason:</strong> ${esc(acc.suspension_reason)}</div>` : ''}
        `;
      }

      const appeals = data.appeals || [];
      const hasPending = appeals.some(a => a.status === 'pending');
      if (form) form.style.display = (acc.moderation_status === 'active' || hasPending) ? 'none' : 'flex';

      if (histEl) {
        histEl.innerHTML = appeals.length > 0
          ? `<div style="font-size:0.8rem; font-weight:600; margin-bottom:0.4rem;">Previous Appeals</div>` + appeals.map(a => `
              <div style="border-top:1px solid var(--rule); padding:0.5rem 0; font-size:0.82rem;">
                <div><strong>${esc(String(a.status).toUpperCase())}</strong> · ${esc(formatIndianDate(a.created_at) || '')}</div>
                <div style="color:var(--ink-secondary);">${esc(a.reason)}</div>
                ${a.admin_response ? `<div style="color:var(--accent); margin-top:0.2rem;">Moderator: ${esc(a.admin_response)}</div>` : ''}
              </div>
            `).join('')
          : `<p style="font-size:0.82rem; color:var(--ink-muted);">No appeals submitted yet.</p>`;
      }
    } catch (e) {
      if (statusEl) statusEl.textContent = 'Network error loading appeal status.';
    }
  }

  async submitAppeal() {
    const reasonEl = document.getElementById('appeal-modal-reason');
    const btn = document.getElementById('btn-submit-appeal');
    const reason = reasonEl ? reasonEl.value.trim() : '';
    if (reason.length < 10) {
      this.showToast('Please enter at least 10 characters explaining your appeal.');
      return;
    }
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Submitting...';
    }
    try {
      const res = await fetch(`${this.apiBase}/api/moderation/appeals`, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include',
        body: JSON.stringify({ reason })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        if (reasonEl) reasonEl.value = '';
        this.showToast(data.message || 'Appeal submitted.');
        await this.loadAppealModalData();
      } else {
        this.showToast(data.message || 'Failed to submit appeal.');
      }
    } catch (e) {
      this.showToast('Network error submitting appeal.');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Submit Appeal';
      }
    }
  }

  async renderModerationView(navCtx = {}) {
    const view = document.getElementById('moderation-view');
    if (!view) return;

    if (!this.currentUser || !this.currentUser.is_admin) {
      view.innerHTML = `
        <div class="editorial-empty-state" style="padding:3rem 1rem;">
          <h3 class="empty-state-title">Administrator Access Required</h3>
          <p class="empty-state-text">Only authorized READORA moderation administrators can access this dashboard.</p>
          <a href="#/" class="empty-state-action" style="display:inline-block; margin-top:1rem; text-decoration:none;">Return to Journal →</a>
        </div>
      `;
      this.applyNavigationScroll(navCtx);
      return;
    }

    this.activeModTab = this.activeModTab || 'events';
    view.innerHTML = `<p style="color:var(--ink-muted); padding:2rem 0;">Loading moderation dashboard...</p>`;

    try {
      const [ovRes, evRes, repRes, appRes, logRes] = await Promise.all([
        fetch(`${this.apiBase}/api/moderation/admin/overview`, { headers: this.authHeaders(), credentials: 'include', cache: 'no-store' }),
        fetch(`${this.apiBase}/api/moderation/admin/events?limit=40`, { headers: this.authHeaders(), credentials: 'include', cache: 'no-store' }),
        fetch(`${this.apiBase}/api/moderation/admin/reports?limit=40`, { headers: this.authHeaders(), credentials: 'include', cache: 'no-store' }),
        fetch(`${this.apiBase}/api/moderation/admin/appeals?limit=40`, { headers: this.authHeaders(), credentials: 'include', cache: 'no-store' }),
        fetch(`${this.apiBase}/api/moderation/admin/audit-logs?limit=40`, { headers: this.authHeaders(), credentials: 'include', cache: 'no-store' })
      ]);

      if (ovRes.status === 403 || ovRes.status === 401) {
        view.innerHTML = `<div class="editorial-empty-state"><p class="empty-state-text">Authorization denied by backend.</p></div>`;
        return;
      }

      const [ov, evData, repData, appData, logData] = await Promise.all([
        ovRes.json(), evRes.json(), repRes.json(), appRes.json(), logRes.json()
      ]);

      const stats = (ov && ov.stats) || {};
      const events = (evData && evData.events) || [];
      const reports = (repData && repData.reports) || [];
      const appeals = (appData && appData.appeals) || [];
      const logs = (logData && logData.logs) || [];

      const tab = this.activeModTab;
      let tabBody = '';

      if (tab === 'events') {
        tabBody = events.length === 0
          ? `<div class="editorial-empty-state"><p class="empty-state-text">No moderation events recorded yet.</p></div>`
          : events.map(e => `
            <div class="moderation-card">
              <div style="display:flex; justify-content:space-between; gap:0.75rem; flex-wrap:wrap; align-items:center;">
                <div>
                  <span class="moderation-badge sev-${esc(e.severity)}">${esc(e.severity)} · ${esc(e.category)}</span>
                  <strong style="margin-left:0.5rem;">${esc(e.user_name)}</strong>
                  <span style="color:var(--ink-muted); font-size:0.84rem;">${esc(e.user_handle)} (${esc(e.user_moderation_status)} · ${Number(e.violation_count || 0)} violations)</span>
                </div>
                <span style="font-size:0.78rem; color:var(--ink-muted);">${esc(formatIndianDate(e.created_at) || e.created_at)}</span>
              </div>
              <div style="font-size:0.8rem; color:var(--ink-muted); margin-top:0.35rem;">
                Type: ${esc(e.content_type)} · Score: ${Number(e.severity_score || 0).toFixed(2)} · Status: <strong>${esc(e.status)}</strong> · Provider: ${esc(e.ai_provider || 'rule')}
              </div>
              ${e.content_excerpt ? `<div class="moderation-excerpt">${esc(e.content_excerpt)}</div>` : ''}
              ${e.reason ? `<div style="font-size:0.83rem; color:var(--ink-secondary); margin-top:0.25rem;">Reason: ${esc(e.reason)}</div>` : ''}
              <div class="moderation-actions-row">
                ${e.has_quarantined_image ? `<button type="button" class="btn-secondary-quiet" style="font-size:0.78rem;" onclick="window.readoraApp.viewQuarantinedImage('${esc(e.id)}')">Preview Quarantined Media</button>` : ''}
                ${e.user_id ? `<button type="button" class="btn-secondary-quiet" style="font-size:0.78rem;" onclick="window.readoraApp.inspectUserModerationHistory('${esc(e.user_id)}')">User History</button>` : ''}
                <button type="button" class="btn-secondary-quiet" style="font-size:0.78rem;" onclick="window.readoraApp.decideModerationEvent('${esc(e.id)}', 'approve')">Approve Content</button>
                <button type="button" class="btn-secondary-quiet" style="font-size:0.78rem;" onclick="window.readoraApp.decideModerationEvent('${esc(e.id)}', 'reject')">Reject Content</button>
                <button type="button" class="btn-secondary-quiet" style="font-size:0.78rem;" onclick="window.readoraApp.decideModerationEvent('${esc(e.id)}', 'warn')">Warn User</button>
                <button type="button" class="btn-secondary-quiet" style="font-size:0.78rem; color:#b45309;" onclick="window.readoraApp.decideModerationEvent('${esc(e.id)}', 'suspend')">Suspend</button>
                <button type="button" class="btn-secondary-quiet" style="font-size:0.78rem; color:var(--accent);" onclick="window.readoraApp.decideModerationEvent('${esc(e.id)}', 'ban')">Permanent Ban</button>
                <button type="button" class="btn-secondary-quiet" style="font-size:0.78rem;" onclick="window.readoraApp.decideModerationEvent('${esc(e.id)}', 'restore')">Restore Account</button>
              </div>
            </div>
          `).join('');
      } else if (tab === 'reports') {
        tabBody = reports.length === 0
          ? `<div class="editorial-empty-state"><p class="empty-state-text">No user safety reports found.</p></div>`
          : reports.map(r => `
            <div class="moderation-card">
              <div style="display:flex; justify-content:space-between; gap:0.75rem; flex-wrap:wrap;">
                <div>
                  <span class="moderation-badge sev-medium">${esc(r.category)}</span>
                  <strong style="margin-left:0.5rem;">${esc(r.target_type)} (${esc(r.target_id)})</strong>
                </div>
                <span style="font-size:0.78rem; color:var(--ink-muted);">Status: <strong>${esc(r.status)}</strong> · ${esc(formatIndianDate(r.created_at) || '')}</span>
              </div>
              <div style="font-size:0.82rem; color:var(--ink-secondary); margin-top:0.35rem;">
                Reported User: ${esc(r.target_user_name || 'N/A')} ${esc(r.target_user_handle || '')} (${esc(r.target_user_status || 'active')}) · Reporter: ${esc(r.reporter_name || 'Member')}
              </div>
              ${r.details ? `<div class="moderation-excerpt">${esc(r.details)}</div>` : ''}
              <div class="moderation-actions-row">
                ${r.target_user_id ? `<button type="button" class="btn-secondary-quiet" style="font-size:0.78rem;" onclick="window.readoraApp.inspectUserModerationHistory('${esc(r.target_user_id)}')">User History</button>` : ''}
                <button type="button" class="btn-secondary-quiet" style="font-size:0.78rem;" onclick="window.readoraApp.resolveModerationReport('${esc(r.id)}', 'upheld', 'warn')">Uphold &amp; Warn</button>
                <button type="button" class="btn-secondary-quiet" style="font-size:0.78rem; color:#b45309;" onclick="window.readoraApp.resolveModerationReport('${esc(r.id)}', 'upheld', 'suspend')">Uphold &amp; Suspend</button>
                <button type="button" class="btn-secondary-quiet" style="font-size:0.78rem;" onclick="window.readoraApp.resolveModerationReport('${esc(r.id)}', 'dismissed', '')">Dismiss Report</button>
              </div>
            </div>
          `).join('');
      } else if (tab === 'appeals') {
        tabBody = appeals.length === 0
          ? `<div class="editorial-empty-state"><p class="empty-state-text">No moderation appeals submitted.</p></div>`
          : appeals.map(a => `
            <div class="moderation-card">
              <div style="display:flex; justify-content:space-between; gap:0.75rem; flex-wrap:wrap;">
                <div>
                  <strong>${esc(a.user_name || 'User')}</strong> <span style="color:var(--ink-muted);">${esc(a.user_handle || '')}</span>
                  <span class="moderation-badge sev-medium" style="margin-left:0.4rem;">${esc(a.user_moderation_status || '')}</span>
                </div>
                <span style="font-size:0.78rem; color:var(--ink-muted);">Appeal: <strong>${esc(a.status)}</strong></span>
              </div>
              <div class="moderation-excerpt">${esc(a.reason)}</div>
              ${a.admin_response ? `<div style="font-size:0.82rem; color:var(--ink-muted);">Response: ${esc(a.admin_response)}</div>` : ''}
              <div class="moderation-actions-row">
                <button type="button" class="btn-secondary-quiet" style="font-size:0.78rem;" onclick="window.readoraApp.inspectUserModerationHistory('${esc(a.user_id)}')">User History</button>
                <button type="button" class="btn-secondary-quiet" style="font-size:0.78rem;" onclick="window.readoraApp.reviewModerationAppeal('${esc(a.id)}', 'approved')">Approve &amp; Restore Account</button>
                <button type="button" class="btn-secondary-quiet" style="font-size:0.78rem; color:var(--accent);" onclick="window.readoraApp.reviewModerationAppeal('${esc(a.id)}', 'rejected')">Reject Appeal</button>
              </div>
            </div>
          `).join('');
      } else {
        tabBody = logs.length === 0
          ? `<div class="editorial-empty-state"><p class="empty-state-text">No audit logs recorded yet.</p></div>`
          : logs.map(l => `
            <div class="moderation-card">
              <div style="display:flex; justify-content:space-between; gap:0.5rem; flex-wrap:wrap; font-size:0.84rem;">
                <strong>${esc(l.action)}</strong>
                <span style="color:var(--ink-muted);">${esc(l.actor_role || 'system')} (${esc(l.actor_id || '')}) · ${esc(formatIndianDate(l.created_at) || l.created_at)}</span>
              </div>
              <div style="font-size:0.8rem; color:var(--ink-secondary); margin-top:0.25rem;">
                Target: ${esc(l.target_type || '')} ${esc(l.target_id || '')} · User: ${esc(l.target_user_id || 'N/A')}
              </div>
            </div>
          `).join('');
      }

      view.innerHTML = `
        <div style="padding-bottom:1.25rem; margin-bottom:1.5rem; border-bottom:1px solid var(--rule);">
          <h2 style="font-family:var(--font-serif); font-size:2rem; font-weight:500; margin-bottom:0.35rem;">Moderation &amp; Safety Console</h2>
          <p style="color:var(--ink-muted); font-size:0.92rem;">Review AI-flagged content, user reports, suspensions, and appeals.</p>
        </div>
        <div class="moderation-kpi-grid">
          <div class="moderation-kpi-card"><div class="moderation-kpi-value tabular-nums">${Number(stats.pendingEvents || 0)}</div><div class="moderation-kpi-label">Pending Review</div></div>
          <div class="moderation-kpi-card"><div class="moderation-kpi-value tabular-nums">${Number(stats.escalatedEvents || 0)}</div><div class="moderation-kpi-label">Escalated</div></div>
          <div class="moderation-kpi-card"><div class="moderation-kpi-value tabular-nums">${Number(stats.openReports || 0)}</div><div class="moderation-kpi-label">Open Reports</div></div>
          <div class="moderation-kpi-card"><div class="moderation-kpi-value tabular-nums">${Number(stats.pendingAppeals || 0)}</div><div class="moderation-kpi-label">Pending Appeals</div></div>
          <div class="moderation-kpi-card"><div class="moderation-kpi-value tabular-nums">${Number(stats.suspendedUsers || 0)}</div><div class="moderation-kpi-label">Suspended</div></div>
          <div class="moderation-kpi-card"><div class="moderation-kpi-value tabular-nums">${Number(stats.bannedUsers || 0)}</div><div class="moderation-kpi-label">Banned</div></div>
        </div>
        <div class="moderation-tabs">
          <button type="button" class="filter-text-btn ${tab === 'events' ? 'active' : ''}" onclick="window.readoraApp.switchModerationTab('events')">Flagged Content (${events.length})</button>
          <button type="button" class="filter-text-btn ${tab === 'reports' ? 'active' : ''}" onclick="window.readoraApp.switchModerationTab('reports')">User Reports (${reports.length})</button>
          <button type="button" class="filter-text-btn ${tab === 'appeals' ? 'active' : ''}" onclick="window.readoraApp.switchModerationTab('appeals')">Appeals (${appeals.length})</button>
          <button type="button" class="filter-text-btn ${tab === 'audit' ? 'active' : ''}" onclick="window.readoraApp.switchModerationTab('audit')">Audit Log (${logs.length})</button>
        </div>
        <div id="moderation-user-history-drawer"></div>
        <div>${tabBody}</div>
      `;
    } catch (e) {
      view.innerHTML = `<p style="color:var(--accent); padding:1.5rem 0;">Failed to load moderation dashboard.</p>`;
    }
    this.applyNavigationScroll(navCtx);
  }

  switchModerationTab(tab) {
    this.activeModTab = tab;
    this.renderModerationView({ skipScroll: true });
  }

  async decideModerationEvent(eventId, action) {
    try {
      const res = await fetch(`${this.apiBase}/api/moderation/admin/events/${encodeURIComponent(eventId)}/decision`, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include',
        body: JSON.stringify({ action })
      });
      const data = await res.json();
      this.showToast(data.message || `Action ${action} applied.`);
      if (res.ok) this.renderModerationView({ skipScroll: true });
    } catch (e) {
      this.showToast('Failed to apply moderation decision.');
    }
  }

  async resolveModerationReport(reportId, decision, actionOnUser) {
    try {
      const res = await fetch(`${this.apiBase}/api/moderation/admin/reports/${encodeURIComponent(reportId)}/resolve`, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include',
        body: JSON.stringify({ decision, actionOnUser })
      });
      const data = await res.json();
      this.showToast(data.message || 'Report updated.');
      if (res.ok) this.renderModerationView({ skipScroll: true });
    } catch (e) {
      this.showToast('Failed to resolve report.');
    }
  }

  async reviewModerationAppeal(appealId, decision) {
    try {
      const res = await fetch(`${this.apiBase}/api/moderation/admin/appeals/${encodeURIComponent(appealId)}/review`, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include',
        body: JSON.stringify({ decision })
      });
      const data = await res.json();
      this.showToast(data.message || 'Appeal reviewed.');
      if (res.ok) this.renderModerationView({ skipScroll: true });
    } catch (e) {
      this.showToast('Failed to review appeal.');
    }
  }

  async inspectUserModerationHistory(userId) {
    const drawer = document.getElementById('moderation-user-history-drawer');
    if (!drawer) return;
    drawer.innerHTML = `<div class="moderation-card">Loading user history...</div>`;
    try {
      const res = await fetch(`${this.apiBase}/api/moderation/admin/users/${encodeURIComponent(userId)}/history`, {
        headers: this.authHeaders(),
        credentials: 'include',
        cache: 'no-store'
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        drawer.innerHTML = `<div class="moderation-card">Unable to load user history.</div>`;
        return;
      }
      const u = data.user;
      drawer.innerHTML = `
        <div class="moderation-card" style="border-color:var(--accent);">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem;">
            <strong>User History: ${esc(u.name)} (${esc(u.handle)})</strong>
            <button type="button" class="btn-icon-quiet" onclick="document.getElementById('moderation-user-history-drawer').innerHTML=''">✕ Close</button>
          </div>
          <div style="font-size:0.83rem; margin-top:0.35rem;">
            Status: <strong>${esc(u.moderation_status || 'active')}</strong> · Total Violations: ${Number(u.violation_count || 0)} · Serious Violations: ${Number(u.serious_violation_count || 0)}
          </div>
          <div style="font-size:0.8rem; color:var(--ink-muted); margin-top:0.4rem;">
            Events: ${(data.events || []).length} · Suspensions: ${(data.suspensions || []).length} · Reports Against User: ${(data.reports || []).length}
          </div>
          <div class="moderation-actions-row">
            <button type="button" class="btn-secondary-quiet" style="font-size:0.78rem;" onclick="window.readoraApp.adminUserAccountAction('${esc(u.id)}', 'restore')">Restore Account</button>
            <button type="button" class="btn-secondary-quiet" style="font-size:0.78rem; color:#b45309;" onclick="window.readoraApp.adminUserAccountAction('${esc(u.id)}', 'suspend')">Suspend (72h)</button>
            <button type="button" class="btn-secondary-quiet" style="font-size:0.78rem; color:var(--accent);" onclick="window.readoraApp.adminUserAccountAction('${esc(u.id)}', 'ban')">Permanent Ban</button>
          </div>
        </div>
      `;
    } catch (e) {
      drawer.innerHTML = `<div class="moderation-card">Failed to load user history.</div>`;
    }
  }

  async adminUserAccountAction(userId, action) {
    try {
      const res = await fetch(`${this.apiBase}/api/moderation/admin/users/${encodeURIComponent(userId)}/action`, {
        method: 'POST',
        headers: this.authHeaders(),
        credentials: 'include',
        body: JSON.stringify({ action })
      });
      const data = await res.json();
      this.showToast(data.message || `User ${action} applied.`);
      if (res.ok) this.renderModerationView({ skipScroll: true });
    } catch (e) {
      this.showToast('Failed to update account status.');
    }
  }

  async viewQuarantinedImage(eventId) {
    try {
      const res = await fetch(`${this.apiBase}/api/moderation/admin/quarantine/${encodeURIComponent(eventId)}`, {
        headers: this.authHeaders(false),
        credentials: 'include'
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        this.showToast(errData.message || 'Quarantined image unavailable.');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const drawer = document.getElementById('moderation-user-history-drawer');
      if (drawer) {
        drawer.innerHTML = `
          <div class="moderation-card" style="border-color:var(--accent);">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <strong>Quarantined Media Preview (Sanitized Admin View)</strong>
              <button type="button" class="btn-icon-quiet" onclick="document.getElementById('moderation-user-history-drawer').innerHTML=''">✕ Close</button>
            </div>
            <img src="${url}" alt="Quarantined media" style="max-width:320px; max-height:260px; margin-top:0.75rem; border-radius:6px; filter:blur(8px);" onclick="this.style.filter = this.style.filter ? '' : 'blur(8px)'" title="Click to toggle blur">
            <div style="font-size:0.75rem; color:var(--ink-muted); margin-top:0.35rem;">Blurred by default. Click image to toggle unblur.</div>
          </div>
        `;
      }
    } catch (e) {
      this.showToast('Failed to load quarantined image.');
    }
  }
}

// Instantiate on DOM readiness
document.addEventListener('DOMContentLoaded', () => {
  window.readoraApp = new ReadoraApp();
});
