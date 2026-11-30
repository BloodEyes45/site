import { DAYS, COURSE_COLORS, NOTE_MOODS } from './data.js';
import {
  loadState,
  saveState,
  saveStateSoon,
  createId,
  getInitials,
  minutesFromTime,
} from './state.js';
import {
  dateKey,
  dayNumber,
  formatClock,
  formatDayMonth,
  formatHour,
  formatLongDate,
  formatWeekday,
  greeting,
  isDaytime,
  lessonStatus,
  nextLesson,
  nowMinutes,
  relativeLessonLabel,
  sortedLessons,
  todaySummary,
  weekDates,
} from './time.js';
import { icon, weatherArt } from './icons.js';
import {
  clamp,
  escapeHtml,
  formatCoords,
  formatRelativeTime,
  hashString,
} from './utils.js';
import {
  currentWeather,
  dailyForecast,
  fetchWeather,
  hourlyForecast,
  reverseGeocode,
  weatherKey,
  weatherMood,
} from './weather.js';
import { createMap } from './tilemap.js';
import {
  clearPresence,
  cloudEnabled,
  fetchSpace,
  prettySyncError,
  writeEvent,
  writePresence,
} from './sync.js';
import {
  initNotes,
  notesLoaded,
  notesPageHtml,
  notesSetFilter,
  notesSetSearch,
  openNoteEditor,
  refreshNotesList,
} from './notes.js';
import {
  LEAD_OPTIONS,
  disablePush,
  enablePush,
  pushPermission,
  pushBlockedReason,
  pushDebugInfo,
  pushHealth,
  noteReminderShown,
  pushSupported,
  reminderSettings,
  sendTestNotification,
  setReminderSettings,
  startReminderRuntime,
  syncSchedule,
  updatePushDevice,
} from './reminders.js';
import {
  buyFish,
  cleanAquarium,
  ensureAquarium,
  feedAquarium,
  refreshAquarium,
  renderAquariumInto,
  setAquariumTheme,
  startAquariumPolling,
  stopAquariumPolling,
} from './aquarium.js';
import { openReleaseSheet, releasePending } from './release.js';

const APP_VERSION = '1.8.0';
const WEATHER_TTL = 15 * 60 * 1000;
const TABS = [
  { id: 'today', label: 'Bugün', icon: 'today' },
  { id: 'schedule', label: 'Dersler', icon: 'calendar' },
  { id: 'notes', label: 'Notlar', icon: 'notes' },
  { id: 'us', label: 'Biz', icon: 'heart' },
];
const THEME_META = { light: '#eef4fa', dark: '#080d16' };

let state = loadState();
let activeTab = tabFromHash();
let weatherLoading = false;
let weatherError = '';
let miniMap = null;
let sheetMap = null;
let clockTimer = null;
let weatherTimer = null;
let cloudTimer = null;
let heartbeatTimer = null;
let systemThemeQuery = null;
let locationWatchId = null;
let locationPromptTimer = null;
let reverseLookupPending = false;
let notesInitStarted = false;
let scrollFrame = 0;

const ui = {
  scheduleDay: dayNumber(),
  noteMood: 'love',
  sheet: null,
  sheetKind: '',
  cloudState: cloudEnabled() ? 'connecting' : 'local',
  cloudError: '',
  syncing: false,
  seenPulse: Number(state.couple.seenPulse) || 0,
  todaySignature: '',
  lastDateKey: dateKey(new Date()),
  locationState: 'idle',
  locationError: '',
  mapFollow: true,
  usSignature: '',
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

/* -------------------------------------------------------------------------- */
/*  init                                                                      */
/* -------------------------------------------------------------------------- */

applyTheme();
renderAll();
showTab(activeTab, { updateHash: false });
bindGlobalEvents();
startClock();
startCloudRuntime();
setTimeout(() => {
  const boot = $('#boot');
  boot?.classList.add('is-done');
  setTimeout(() => boot?.remove(), 700);
}, 380);

refreshWeather();
setTimeout(() => startLiveLocation(), 650);
weatherTimer = setInterval(() => {
  if (document.visibilityState === 'visible' && navigator.onLine) refreshWeather();
}, 10 * 60 * 1000);
registerServiceWorker();
updateOnlineStatus();

const bootAction = takeBootAction();
initNotes()
  .catch(() => {})
  .finally(() => {
    if (!bootAction.action && !bootAction.lessonId) return;
    setTimeout(() => {
      if (bootAction.action === 'note') {
        showTab('notes');
        openNoteEditor(null, 'text');
      } else if (bootAction.action === 'mine') {
        showTab('schedule');
        setScheduleOwner('mine');
      }
      if (bootAction.lessonId) focusLesson(bootAction.lessonId);
    }, 650);
  });
startReminderRuntime({ getState: () => state, onDue: showReminderBanner });
if (cloudEnabled()) {
  syncSchedule(state);
  updatePushDevice(state);
}
setTimeout(() => {
  if (releasePending()) openReleaseSheet(openSheet);
}, 1200);

/* -------------------------------------------------------------------------- */
/*  state helpers                                                             */
/* -------------------------------------------------------------------------- */

function takeBootAction() {
  let url;
  try {
    url = new URL(location.href);
  } catch {
    return { action: '', lessonId: '' };
  }
  const action = url.searchParams.get('go') || '';
  const lessonId = url.searchParams.get('lesson') || '';
  if (!action && !lessonId) return { action: '', lessonId: '' };
  url.searchParams.delete('go');
  url.searchParams.delete('lesson');
  history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  return { action, lessonId };
}

function tabFromHash() {
  const hash = location.hash.replace('#', '');
  if (hash === 'dersler' || hash === 'schedule') return 'schedule';
  if (hash === 'notlar' || hash === 'notes') return 'notes';
  if (hash === 'biz' || hash === 'us') return 'us';
  return 'today';
}

function resolvedTheme() {
  if (state.settings.theme === 'dark') return 'dark';
  if (state.settings.theme === 'system') {
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

function applyTheme() {
  const theme = resolvedTheme();
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.season = 'winter';
  document.documentElement.dataset.reduceMotion = state.settings.reduceMotion ? 'true' : 'false';
  const meta = $('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_META[theme]);
  const iosStatus = $('meta[name="apple-mobile-web-app-status-bar-style"]');
  if (iosStatus) {
    iosStatus.setAttribute('content', theme === 'dark' ? 'black-translucent' : 'default');
  }
  if (miniMap) miniMap.setTheme(theme);
  if (sheetMap) sheetMap.setTheme(theme);
}

function persist() {
  saveState(state);
}

function persistSoon() {
  saveStateSoon(state);
}

function scheduleOwner() {
  return state.ui.scheduleOwner === 'mine' ? 'mine' : 'sema';
}

function ownerLessons(owner = scheduleOwner()) {
  return owner === 'mine' ? state.myLessons || [] : state.lessons || [];
}

function setScheduleOwner(owner) {
  state.ui.scheduleOwner = owner === 'mine' ? 'mine' : 'sema';
  persistSoon();
  if (activeTab === 'schedule') renderSchedule();
}

function courseColor(title = '') {
  return COURSE_COLORS[hashString(title) % COURSE_COLORS.length];
}

function courseStyle(title) {
  const color = courseColor(title);
  return `--course-a:${color.from};--course-b:${color.to};--course-rgb:${color.soft};`;
}

function formatDuration(totalMinutes) {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours && minutes) return `${hours} saat ${minutes} dk`;
  if (hours) return `${hours} saat`;
  return `${minutes} dk`;
}

function formatTemp(value) {
  return Number.isFinite(value) ? `${Math.round(value)}°` : '—°';
}

function hasLocation() {
  const { lat, lon } = state.location;
  // 0,0 eski sürümlerden kalan boş varsayılandır; gerçek konum sayılmaz.
  return Number.isFinite(lat) && Number.isFinite(lon) && !(lat === 0 && lon === 0);
}

function locationLabel() {
  if (ui.locationState === 'denied') return 'Konum izni gerekli';
  if (ui.locationState === 'unsupported') return 'Konum desteklenmiyor';
  if (ui.locationState === 'error') return 'Konum alınamadı';
  if (hasLocation()) return state.location.name || 'Konumun';
  return 'Canlı konum';
}

function locationHint() {
  if (ui.locationState === 'denied') return 'İzin vermek için dokun';
  if (ui.locationState === 'unsupported') return 'Bu cihaz desteklemiyor';
  if (ui.locationState === 'error') return 'Tekrar denemek için dokun';
  if (ui.locationState === 'requesting') return 'Konum alınıyor…';
  return 'Canlı takip';
}

function distanceMeters(aLat, aLon, bLat, bLon) {
  if (![aLat, aLon, bLat, bLon].every(Number.isFinite)) return Infinity;
  const earth = 6371000;
  const toRad = (value) => (value * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLon = toRad(bLon - aLon);
  const lat1 = toRad(aLat);
  const lat2 = toRad(bLat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * earth * Math.asin(Math.sqrt(h));
}

function weatherData() {
  if (!hasLocation() || !state.weather?.data) return null;
  return state.weather.data;
}

function weatherIsFresh() {
  return Boolean(
    weatherData() && Date.now() - (state.weather.fetchedAt || 0) < WEATHER_TTL,
  );
}

function goldenHour(forecast, now) {
  if (!forecast) return null;
  const moment = now.getTime();
  const sunrise = forecast.sunrise ? new Date(forecast.sunrise).getTime() : NaN;
  const sunset = forecast.sunset ? new Date(forecast.sunset).getTime() : NaN;
  if (Number.isFinite(sunrise) && moment >= sunrise - 20 * 60000 && moment <= sunrise + 60 * 60000) {
    return 'sunrise';
  }
  if (Number.isFinite(sunset) && moment >= sunset - 60 * 60000 && moment <= sunset + 20 * 60000) {
    return 'sunset';
  }
  return null;
}

function skyState(data = weatherData(), now = new Date()) {
  const current = currentWeather(data);
  const daylight = current ? Boolean(current.is_day) : isDaytime(now);
  if (!current) return daylight ? 'clear-day' : 'clear-night';

  const kind = current.kind;
  if (kind === 'storm') return 'storm';
  if (kind === 'snow') return 'snow';
  if (kind === 'rain' || kind === 'drizzle') return 'rain';
  if (kind === 'fog') return 'fog';

  const forecast = data ? dailyForecast(data, 1)[0] : null;
  const golden = goldenHour(forecast, now);
  if (golden && ['clear', 'partly', 'cloudy'].includes(kind)) return golden;

  if (kind === 'cloudy') return 'cloudy';
  return `${kind}-${daylight ? 'day' : 'night'}`;
}

function applySkyState() {
  const sky = skyState();
  document.documentElement.dataset.sky = sky;
  $$('.hero').forEach((element) => {
    element.dataset.sky = sky;
  });
}

function initials(name) {
  return getInitials(name) || 'S';
}

/* -------------------------------------------------------------------------- */
/*  derived couple state                                                      */
/* -------------------------------------------------------------------------- */

function deriveCouple(now = new Date()) {
  const events = [...state.couple.events].sort((a, b) => (a.ts || 0) - (b.ts || 0));
  const uid = state.couple.uid;
  const today = dateKey(now);
  const deleted = new Set(
    events.filter((event) => event.type === 'note-delete').map((event) => event.targetId),
  );
  const notes = events
    .filter(
      (event) =>
        event.type === 'note' &&
        event.text &&
        !deleted.has(event.id) &&
        !deleted.has(event.targetId),
    )
    .slice(-30)
    .reverse();

  const presence = state.couple.presence || {};
  const otherUidFromPresence = Object.keys(presence).find((key) => key !== uid);
  const otherUidFromEvents = [...events]
    .reverse()
    .map((event) => event.uid)
    .find((eventUid) => eventUid && eventUid !== uid);
  const partnerUid = otherUidFromPresence || otherUidFromEvents || null;

  const partnerPresence = partnerUid ? presence[partnerUid] : null;
  const partnerOnline = Boolean(
    partnerPresence?.ts && Date.now() - Number(partnerPresence.ts) < 120000,
  );
  const presenceName = partnerPresence?.name;
  const partnerName =
    presenceName && presenceName !== state.profile.name
      ? presenceName
      : state.profile.partnerName || 'Aşkım';

  const latestNote = notes[0] || null;
  const pulses = state.couple.pulses || {};

  return {
    uid,
    partnerUid,
    partnerName,
    partnerOnline,
    partnerPresence,
    events,
    notes,
    latestNote,
    pulses,
  };
}

/* -------------------------------------------------------------------------- */
/*  render: shell and tabs                                                    */
/* -------------------------------------------------------------------------- */

function renderAll() {
  renderToday();
  renderSchedule();
  renderNotesPage();
  renderUs();
  renderTabbar();
}

function renderTabbar() {
  const tabbar = $('#tabbar');
  if (!tabbar) return;
  tabbar.innerHTML = TABS.map(
    (tab) => `
      <button class="tabbar__item ${tab.id === activeTab ? 'is-active' : ''}"
        data-tab="${tab.id}" aria-label="${tab.label}"
        ${tab.id === activeTab ? 'aria-current="page"' : ''}>
        ${icon(tab.icon)}
        <span>${tab.label}</span>
      </button>`,
  ).join('');
}

function showTab(tabId, { updateHash = true } = {}) {
  if (!TABS.some((tab) => tab.id === tabId)) tabId = 'today';
  const changed = activeTab !== tabId;
  const fromIndex = TABS.findIndex((tab) => tab.id === activeTab);
  const toIndex = TABS.findIndex((tab) => tab.id === tabId);
  const slide = toIndex > fromIndex ? 'next' : 'prev';
  activeTab = tabId;

  $$('.view').forEach((view) => {
    const visible = view.dataset.view === tabId;
    view.hidden = !visible;
    if (!visible) {
      view.classList.remove('is-entering');
      return;
    }
    if (!changed) {
      delete view.dataset.slide;
      return;
    }
    view.dataset.slide = slide;
    view.classList.remove('is-entering');
    void view.offsetWidth;
    view.classList.add('is-entering');
    const from = slide === 'next' ? 46 : -46;
    view.animate?.(
      [
        { opacity: 0, transform: `translate3d(${from}px, 0, 0) scale(0.984)` },
        { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
      ],
      { duration: 430, easing: 'cubic-bezier(0.22, 0.9, 0.28, 1)' },
    );
    clearTimeout(view._enterTimer);
    view._enterTimer = setTimeout(() => view.classList.remove('is-entering'), 520);
  });

  renderTabbar();

  if (tabId === 'today') {
    requestAnimationFrame(() => {
      if (miniMap) miniMap.invalidate();
      else mountMiniMap();
    });
  }
  if (tabId === 'notes') renderNotesPage();
  if (tabId === 'us' && cloudEnabled()) {
    syncNow();
    ensureAquarium().then(() => renderAquariumInto(state)).catch(() => {});
    startAquariumPolling(state, () => renderAquariumInto(state));
  }
  if (tabId !== 'us') stopAquariumPolling();

  if (changed) window.scrollTo({ top: 0, behavior: 'instant' });
  syncScrollChrome();
  if (updateHash) {
    const hash =
      tabId === 'today' ? 'bugun' : tabId === 'schedule' ? 'dersler' : tabId === 'notes' ? 'notlar' : 'biz';
    history.replaceState(null, '', `#${hash}`);
  }
  state.ui.lastTab = tabId;
  persistSoon();
}

function syncScrollChrome() {
  const today = $('#view-today .today');
  if (!today) return;
  today.classList.toggle('is-scrolled', window.scrollY > 96);
}

function playWeatherOrbFx(element) {
  const orb = element.closest('.weather-orb');
  if (!orb || orb.classList.contains('is-wx')) return;
  const current = currentWeather(weatherData());
  const kind = current?.kind || 'clear';
  const fx = ['rain', 'drizzle', 'storm'].includes(kind)
    ? 'rain'
    : kind === 'snow'
      ? 'snow'
      : current && !current.isDay
        ? 'moon'
        : 'sun';
  orb.dataset.wx = fx;
  orb.classList.add('is-wx');
  clearTimeout(orb._wxTimer);
  orb._wxTimer = setTimeout(() => orb.classList.remove('is-wx'), 1150);
}

function upcomingReminder(now = new Date()) {
  const settings = reminderSettings(state);
  if (!settings.enabled) return null;
  const today = dayNumber(now);
  const minutes = nowMinutes(now);
  const list = [
    ...(settings.sema ? state.lessons : []),
    ...(settings.mine ? state.myLessons : []),
  ];
  const lesson = sortedLessons(list, today).find((item) => {
    const remaining = minutesFromTime(item.start) - minutes;
    return remaining > 0 && remaining <= 90;
  });
  if (!lesson) return null;
  return {
    lesson,
    remaining: minutesFromTime(lesson.start) - minutes,
    owner: state.myLessons.some((item) => item.id === lesson.id) ? 'mine' : 'sema',
  };
}

function renderReminderStrip(now = new Date()) {
  const upcoming = upcomingReminder(now);
  if (!upcoming) return '';
  const { lesson, remaining, owner } = upcoming;
  return `
    <button class="next-reminder" data-reminder-strip data-action="focus-lesson" data-id="${escapeHtml(lesson.id)}" aria-label="${escapeHtml(lesson.title)} dersine git">
      <span class="next-reminder__ring" aria-hidden="true"><span></span></span>
      <span class="next-reminder__copy">
        <span class="next-reminder__eyebrow">${owner === 'mine' ? 'Benim dersim' : 'Sırada'} · ${escapeHtml(lesson.start)}</span>
        <strong>${escapeHtml(lesson.title)}</strong>
        <small>${lesson.place ? `${escapeHtml(lesson.place)} · ` : ''}${remaining} dk sonra hatırlatma</small>
      </span>
      <span class="next-reminder__time" data-countdown>${remaining}<small>dk</small></span>
    </button>`;
}

function updateReminderStrip(now = new Date()) {
  const element = $('[data-reminder-strip]');
  const upcoming = upcomingReminder(now);
  if (!upcoming) {
    element?.remove();
    return;
  }
  if (!element) {
    renderToday();
    return;
  }
  const countdown = $('[data-countdown]', element);
  if (countdown) countdown.innerHTML = `${upcoming.remaining}<small>dk</small>`;
}

function focusLesson(id) {
  if (!id) return;
  const mine = (state.myLessons || []).find((lesson) => lesson.id === id);
  const lesson = mine || (state.lessons || []).find((item) => item.id === id);
  if (!lesson) {
    showToast('Bu ders artık programda yok.', { type: 'error' });
    return;
  }
  const owner = mine ? 'mine' : 'sema';
  const today = dayNumber();
  const showOnSchedule = owner === 'mine' || Number(lesson.day) !== today;

  if (showOnSchedule) {
    ui.scheduleDay = Number(lesson.day) || today;
    state.ui.scheduleDay = ui.scheduleDay;
    state.ui.scheduleOwner = owner;
    showTab('schedule');
    renderSchedule();
    setTimeout(() => flashLesson(id), 420);
    return;
  }

  showTab('today', { updateHash: false });
  setTimeout(() => flashLesson(id), 420);
}

function flashLesson(id) {
  const target = $$('[data-action="edit-lesson"]').find((element) => element.dataset.id === id);
  if (!target) return;
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  target.classList.remove('is-flash');
  void target.offsetWidth;
  target.classList.add('is-flash');
  setTimeout(() => target.classList.remove('is-flash'), 2600);
}

function openQuickActionsSheet() {
  openSheet({
    title: 'Hızlı git',
    subtitle: 'Alt çubuğa veya başlığa basılı tutunca açılır.',
    kind: 'quick',
    content: `
      <div class="quick-actions">
        <button class="quick-action" data-action="quick-today">${icon('today')}<span><strong>Bugün</strong><small>Günün özeti ve yaklaşan ders</small></span>${icon('chevronRight')}</button>
        <button class="quick-action" data-action="quick-schedule">${icon('calendar')}<span><strong>Dersler</strong><small>${escapeHtml(state.profile.name)}'in haftalık programı</small></span>${icon('chevronRight')}</button>
        <button class="quick-action" data-action="quick-mine">${icon('calendar')}<span><strong>Benim programım</strong><small>Kendi derslerin ve saatlerin</small></span>${icon('chevronRight')}</button>
        <button class="quick-action" data-action="quick-note">${icon('plus')}<span><strong>Yeni not</strong><small>Deftere hızlıca bir şey yaz</small></span>${icon('chevronRight')}</button>
      </div>`,
  });
}

/* -------------------------------------------------------------------------- */
/*  render: today                                                             */
/* -------------------------------------------------------------------------- */

function renderToday() {
  if (miniMap) {
    miniMap.destroy();
    miniMap = null;
  }

  const view = $('#view-today');
  if (!view) return;

  const now = new Date();
  applyDaypart(now);
  const summary = todaySummary(state.lessons, now);
  const next = nextLesson(state.lessons, now);
  const data = weatherData();
  const current = currentWeather(data);
  const forecast = data ? dailyForecast(data, 1)[0] : null;
  const greetingText = greeting(now);
  const isDay = current ? Boolean(current.is_day) : isDaytime(now);
  const nameLength = state.profile.name.length;
  const nameClass = nameLength > 11 ? 'is-very-long' : nameLength > 8 ? 'is-long' : '';
  const sky = skyState(data, now);
  const located = hasLocation();
  const locationName = located ? state.location.name || 'Konumun' : locationLabel();
  const locationDetail = located ? locationDetailText() : locationHint();

  ui.todaySignature = `${dateKey(now)}|${greetingText}|${summary.kind}|${summary.lesson?.id || ''}|${next?.lesson?.id || ''}`;

  const summaryText = buildHeroSummary(summary, next, now);
  const orb = renderWeatherOrb(current, weatherLoading, located);

  view.innerHTML = `
    <div class="today">
      <header class="home-top">
        <div class="home-top__date">
          <span class="live-dot"></span>
          <span class="home-top__full">${escapeHtml(formatLongDate(now))}</span>
          <span class="home-top__compact">${escapeHtml(state.profile.name)} · günün ritmi</span>
        </div>
        <div class="home-top__right">
          <time class="home-clock" data-clock>${formatClock(now)}</time>
          <button class="round-btn" data-action="open-reminders" aria-label="Ders hatırlatıcıları">
            ${icon('bell')}
          </button>
          <button class="round-btn" data-action="toggle-theme" aria-label="Temayı değiştir">
            ${icon(resolvedTheme() === 'dark' ? 'sun' : 'moon')}
          </button>
        </div>
      </header>

      <section class="hero glass" data-sky="${sky}" aria-label="Günlük özet">
        <div class="hero-sky" aria-hidden="true">
          <span class="hero-sky__stars"></span>
          <span class="hero-sky__glow"></span>
          <span class="hero-sky__cloud hero-sky__cloud--one"></span>
          <span class="hero-sky__cloud hero-sky__cloud--two"></span>
          <span class="hero-sky__rain"></span>
          <span class="hero-sky__snow"></span>
          <span class="hero-sky__fog"></span>
          <span class="hero-sky__flash"></span>
        </div>
        <div class="hero__top">
          <div class="hero__intro">
            <p class="hero__eyebrow">${icon('sparkles')} günün ritmi</p>
            <h1 class="hero__title">${greetingText},<br /><span class="hero__name ${nameClass}">${escapeHtml(state.profile.name)}</span></h1>
            <p class="hero__summary">${summaryText}</p>
          </div>
          <div class="hero__orb-slot" id="weatherOrbSlot">${orb}</div>
        </div>
        <div class="hero__bottom">
          <button class="location-chip ${located ? '' : 'location-chip--action'}" data-action="${located ? 'open-map' : 'request-location'}" aria-label="${located ? 'Canlı konumu haritada gör' : 'Konum izni ver'}">
            <span class="location-chip__pin">${icon(located ? 'pin' : 'locate')}</span>
            <span class="location-chip__copy">
              <strong data-location-name>${escapeHtml(locationName)}</strong>
              <small data-location-detail>${escapeHtml(locationDetail)}</small>
            </span>
            ${icon(located ? 'chevronRight' : 'arrowRight')}
          </button>
          <div class="hero__mood" data-weather-mood style="--hint-color:${isDay ? 'var(--accent-3)' : 'var(--accent-2)'}">
            ${icon(located ? (isDay ? 'sun' : 'moon') : 'locate')}
            <span>${escapeHtml(located ? weatherMood(current) : 'Canlı konumun hazırlanıyor')}</span>
          </div>
        </div>
      </section>

      ${renderReminderStrip(now)}

      <section class="section" aria-labelledby="today-classes-title">
        <div class="section-head">
          <h2 id="today-classes-title">Bugünkü derslerimiz</h2>
          <button class="text-link" data-tab="schedule">Haftaya bak ${icon('chevronRight')}</button>
        </div>
        ${renderTodayClasses(summary, next, now)}
      </section>

      <section class="section" aria-labelledby="location-title">
        <div class="section-head">
          <h2 id="location-title">Canlı konumun</h2>
          ${located ? `<button class="text-link" data-action="open-map">Haritada aç ${icon('chevronRight')}</button>` : ''}
        </div>
        ${
          located
            ? `<button class="map-card" data-action="open-map" aria-label="Canlı konumunu haritada aç">
                <div id="miniMap" class="mini-map"></div>
                <span class="map-card__shade"></span>
                <span class="map-card__top">
                  <span class="map-card__label">
                    <span class="live-dot"></span>
                    <span class="map-card__label-copy">
                      <strong data-location-name>${escapeHtml(locationName)}</strong>
                      <small data-location-detail>${escapeHtml(locationDetail)}</small>
                    </span>
                  </span>
                </span>
                <span class="map-card__bottom">
                  <span class="map-card__coords" data-location-coords>${escapeHtml(formatCoords(state.location.lat, state.location.lon))}</span>
                  <span class="map-card__cta">Canlı ${icon('arrowUpRight')}</span>
                </span>
              </button>`
            : renderLocationGate()
        }
      </section>

      <section class="section" aria-labelledby="us-preview-title">
        ${renderUsPreview()}
      </section>

      ${forecast ? `<p class="schedule-note">${icon('locate')} Hava durumu canlı konumuna göre ${formatRelativeTime(state.weather.fetchedAt)} güncellendi.</p>` : ''}
    </div>
  `;

  applySkyState();
  syncScrollChrome();
  mountMiniMap();
}

function updateLiveProgress(lesson, now) {
  const bar = $('.class-focus .class-progress span');
  if (!bar) return;
  const start = minutesFromTime(lesson.start);
  const end = minutesFromTime(lesson.end);
  const percent = clamp(((nowMinutes(now) - start) / Math.max(1, end - start)) * 100, 0, 100);
  const remaining = Math.max(0, end - nowMinutes(now));
  bar.style.width = `${percent}%`;
  const labels = $$('.class-focus__progress-label span');
  if (labels[0]) labels[0].textContent = `${Math.round(percent)}% tamamlandı`;
  if (labels[1]) labels[1].textContent = `${remaining} dk kaldı`;
}

function buildHeroSummary(summary, next, now) {
  const count = summary.items.length;
  if (summary.kind === 'live') {
    return `Şu an <strong>${escapeHtml(summary.lesson.title)}</strong> dersindesin. Bitiş: <strong>${summary.lesson.end}</strong>.`;
  }
  if (summary.kind === 'upcoming') {
    const countText = `${count} dersin`;
    return `Bugün <strong>${countText}</strong> var. İlk ders <strong>${summary.lesson.start}</strong>, ${escapeHtml(summary.lesson.title)}.`;
  }
  if (summary.kind === 'done') {
    if (next) {
      return `Bugünkü dersler tamam. Sıradaki ders ${relativeLessonLabel(next.day, next.dateOffset)} <strong>${next.lesson.start}</strong>.`;
    }
    return 'Bugünkü dersler tamam. Gerisi tamamen senin.';
  }
  if (next) {
    return `Bugün ders yok. Sıradaki ders ${relativeLessonLabel(next.day, next.dateOffset)} <strong>${next.lesson.start}</strong>.`;
  }
  return 'Ders programın henüz boş. İlk dersini ekleyerek başlayalım.';
}

function renderWeatherOrb(current, loading, located) {
  if (current) {
    return `
      <button class="weather-orb" data-action="open-weather" aria-label="7 günlük hava durumunu aç">
        <span class="weather-orb__art">${weatherArt(current.kind, current.isDay)}</span>
        <span class="weather-orb__temp">${formatTemp(current.temperature)}</span>
        <span class="weather-orb__label">${escapeHtml(current.name)}</span>
        <span class="weather-orb__cta">7 gün ${icon('chevronRight')}</span>
      </button>`;
  }
  if (!located) {
    const denied = ui.locationState === 'denied' || ui.locationState === 'unsupported';
    if (ui.locationState === 'requesting') {
      return `
        <div class="weather-orb" aria-label="Konum alınıyor">
          <span class="weather-orb__art">${weatherArt('partly', true)}</span>
          <span class="weather-orb__temp">—°</span>
          <span class="weather-orb__label">Canlı konum alınıyor</span>
          <span class="weather-orb__cta">izin bekleniyor</span>
        </div>`;
    }
    return `
      <button class="weather-orb" data-action="request-location" aria-label="Konum izni ver">
        <span class="weather-orb__art">${weatherArt('partly', true)}</span>
        <span class="weather-orb__temp">—°</span>
        <span class="weather-orb__label">${denied ? 'Konum izni gerekli' : 'Konumunu bulalım'}</span>
        <span class="weather-orb__cta">izin ver ${icon('arrowRight')}</span>
      </button>`;
  }
  if (loading) {
    return `
      <div class="weather-orb" aria-label="Hava durumu yükleniyor">
        <span class="weather-orb__art">${weatherArt('cloudy', true)}</span>
        <span class="weather-orb__temp">—°</span>
        <span class="weather-orb__label">Gökyüzü hazırlanıyor</span>
        <span class="weather-orb__cta">yükleniyor</span>
      </div>`;
  }
  return `
    <button class="weather-orb" data-action="open-weather" aria-label="Hava durumu">
      <span class="weather-orb__art">${weatherArt('cloudy', true)}</span>
      <span class="weather-orb__temp">—°</span>
      <span class="weather-orb__label">Hava durumu alınamadı</span>
      <span class="weather-orb__cta">dene ${icon('chevronRight')}</span>
    </button>`;
}

function renderLocationGate() {
  if (['denied', 'unsupported', 'error'].includes(ui.locationState)) {
    return `
      <div class="location-gate">
        <span class="location-gate__icon">${icon('locate')}</span>
        <div>
          <h3>Canlı konum kapalı</h3>
          <p>${escapeHtml(ui.locationError || 'Hava durumu ve harita için konum izni gerekiyor.')}</p>
        </div>
        <button class="secondary" data-action="request-location">${icon('locate')} Konumu aç</button>
      </div>`;
  }
  if (ui.locationState === 'idle') {
    return `
      <div class="location-gate">
        <span class="location-gate__icon">${icon('locate')}</span>
        <div>
          <h3>Canlı konum</h3>
          <p>Bulunduğun yeri bulalım; hava durumu ve harita canlı olarak burada görünecek.</p>
        </div>
        <button class="secondary" data-action="request-location">${icon('locate')} Konumumu kullan</button>
      </div>`;
  }
  return `
    <div class="location-gate is-loading">
      <span class="location-gate__icon">${icon('locate')}</span>
      <div>
        <h3>Konumun alınıyor</h3>
        <p>Bulunduğun yer bulununca hava durumu ve harita burada görünecek.</p>
      </div>
    </div>`;
}

function renderTodayClasses(summary, next, now) {
  const { items, lesson } = summary;
  if (!items.length) {
    return `
      <div class="empty-day">
        <div class="empty-day__art">${icon('sun')}<span>Serbest gün</span></div>
        <h3>Bugün ders yok</h3>
        <p>${next ? 'Sıradaki derse kadar gün senin. İstersen programına yeni bir ders ekleyebilirsin.' : 'Haftalık programın boş görünüyor. İlk dersini ekleyerek başlayabilirsin.'}</p>
        ${
          next
            ? `<div class="next-peek">
                <div class="next-peek__date">
                  <strong>${next.lesson.start.slice(0, 2)}</strong>
                  <small>${next.day.short}</small>
                </div>
                <div class="next-peek__copy">
                  <strong>${escapeHtml(next.lesson.title)}</strong>
                  <small>${relativeLessonLabel(next.day, next.dateOffset)} · ${next.lesson.start}–${next.lesson.end}${next.lesson.place ? ` · ${escapeHtml(next.lesson.place)}` : ''}</small>
                </div>
              </div>`
            : `<button class="secondary" style="margin-top:14px" data-action="add-lesson" data-day="${dayNumber(now)}">${icon('plus')} Ders ekle</button>`
        }
      </div>`;
  }

  const focus = summary.kind === 'live' || summary.kind === 'upcoming' ? lesson : null;
  const focusHtml = focus ? renderFocusClass(focus, summary.kind === 'live', now) : '';
  const rows = items.filter((item) => item.id !== focus?.id);
  const rowsHtml = rows
    .map((item) => {
      const status = lessonStatus(item, now);
      return renderClassRow(item, status);
    })
    .join('');

  const doneBanner =
    summary.kind === 'done'
      ? `<div class="done-banner">${icon('check')} Bugünkü dersler tamamlandı${next ? ` · sıradaki ${relativeLessonLabel(next.day, next.dateOffset)}` : ''}</div>`
      : '';

  return `${focusHtml}${rows.length ? `<div class="class-list">${rowsHtml}</div>` : ''}${doneBanner}`;
}

function renderFocusClass(lesson, isLive, now) {
  const status = lessonStatus(lesson, now);
  const start = minutesFromTime(lesson.start);
  const end = minutesFromTime(lesson.end);
  const percent = isLive
    ? clamp(((nowMinutes(now) - start) / Math.max(1, end - start)) * 100, 0, 100)
    : 0;
  const remaining = Math.max(0, end - nowMinutes(now));
  const place = lesson.place || 'Derslik ekle';
  const badge = isLive ? 'Şimdi' : 'Sırada';
  return `
    <button class="class-focus" style="${courseStyle(lesson.title)}" data-action="edit-lesson" data-id="${escapeHtml(lesson.id)}" aria-label="${escapeHtml(lesson.title)} dersini düzenle">
      <div class="class-focus__top">
        <span class="status-badge ${isLive ? 'status-badge--live' : ''}">${badge}</span>
        <span class="class-focus__time">${lesson.start} – ${lesson.end}</span>
      </div>
      <h3>${escapeHtml(lesson.title)}</h3>
      <div class="class-focus__meta">
        <span class="${lesson.place ? '' : 'is-missing'}">${icon('pin')} ${escapeHtml(place)}</span>
        <span>${icon('clock')} ${formatDuration(end - start)}</span>
      </div>
      ${
        isLive
          ? `<div class="class-progress"><span style="width:${percent}%"></span></div>
             <div class="class-focus__progress-label"><span>${Math.round(percent)}% tamamlandı</span><span>${remaining} dk kaldı</span></div>`
          : ''
      }
    </button>`;
}

function renderClassRow(lesson, status) {
  const statusLabel = status === 'live' ? 'Şimdi' : status === 'done' ? 'Bitti' : '';
  const place = lesson.place || 'Derslik ekle';
  return `
    <button class="class-row ${status === 'live' ? 'is-live' : ''} ${status === 'done' ? 'is-done' : ''}" style="${courseStyle(lesson.title)}" data-action="edit-lesson" data-id="${escapeHtml(lesson.id)}">
      <span class="class-row__time">${lesson.start}<small>${lesson.end}</small></span>
      <span class="class-row__body">
        <strong>${escapeHtml(lesson.title)}</strong>
        <small>${icon('pin')} <span class="${lesson.place ? '' : 'is-missing'}">${escapeHtml(place)}</span></small>
      </span>
      ${statusLabel ? `<span class="class-row__status">${statusLabel}</span>` : icon('chevronRight', 'icon--sm')}
    </button>`;
}

function renderUsPreview() {
  const couple = deriveCouple();
  const note = couple.latestNote;
  const copy = note
    ? `${note.uid === state.couple.uid ? 'Sen' : couple.partnerName}: ${note.text}`
    : 'Birlikte küçük notlar bırakın; eşin bir sonraki açılışında görsün.';
  return `
    <button class="us-preview" data-tab="us" aria-labelledby="us-preview-title">
      <span class="us-preview__art">${icon('heartFilled')}</span>
      <span class="us-preview__copy">
        <span class="eyebrow" id="us-preview-title">Biz</span>
        <span class="us-preview__title">Küçük notlar</span>
        <span class="us-preview__desc">${escapeHtml(copy)}</span>
      </span>
      <span class="us-preview__arrow">${icon('arrowUpRight')}</span>
    </button>`;
}

/* -------------------------------------------------------------------------- */
/*  render: notes                                                             */
/* -------------------------------------------------------------------------- */

function renderNotesPage() {
  const view = $('#view-notes');
  if (!view) return;
  if (!notesLoaded()) {
    view.innerHTML = `
      <div class="notes-page">
        <header class="page-head">
          <div><p class="eyebrow">Kişisel defter</p><h1>Notlar</h1><p class="page-head__sub">Defter açılıyor…</p></div>
        </header>
        <div class="notes-loading"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></div>
      </div>`;
    if (!notesInitStarted) {
      notesInitStarted = true;
      initNotes()
        .catch(() => {})
        .finally(() => {
          if (activeTab === 'notes') renderNotesPage();
        });
    }
    return;
  }
  view.innerHTML = notesPageHtml();
}

function mountMiniMap() {
  const element = $('#miniMap');
  if (!element || !hasLocation() || !element.isConnected) return;
  if (miniMap && miniMap.el === element) {
    miniMap.invalidate();
    return;
  }
  if (miniMap) {
    miniMap.destroy();
    miniMap = null;
  }
  requestAnimationFrame(() => {
    const current = $('#miniMap');
    // Render bu arada değiştiyse kopmuş elementi haritalamaya çalışma.
    if (!current || current !== element || !element.isConnected) return;
    miniMap = createMap(element, {
      lat: state.location.lat,
      lon: state.location.lon,
      zoom: 14,
      interactive: false,
      showPin: true,
      theme: resolvedTheme(),
    });
    miniMap.invalidate();
  });
}

/* -------------------------------------------------------------------------- */
/*  render: schedule                                                          */
/* -------------------------------------------------------------------------- */

function renderSchedule() {
  const view = $('#view-schedule');
  if (!view) return;

  const today = dayNumber();
  if (!ui.scheduleDay) ui.scheduleDay = today;
  const selected = Number(ui.scheduleDay) || today;
  const week = weekDates(new Date());
  const selectedWeekDay = week.find((day) => day.id === selected) || week[0];
  const owner = scheduleOwner();
  const list = ownerLessons(owner);
  const lessons = sortedLessons(list, selected);
  const totalMinutes = lessons.reduce(
    (total, lesson) => total + Math.max(0, minutesFromTime(lesson.end) - minutesFromTime(lesson.start)),
    0,
  );
  const weekLessonCount = list.length;
  const day = DAYS[selected - 1];
  const isMine = owner === 'mine';

  view.innerHTML = `
    <div class="schedule-page ${isMine ? 'is-mine' : ''}">
      <header class="page-head">
        <div>
          <p class="eyebrow">${isMine ? 'Kişisel program' : 'Haftalık program'}</p>
          <h1>Dersler</h1>
          <p class="page-head__sub">${weekLessonCount} ders · ${lessons.length ? `${lessons.length} tanesi ${day.name.toLocaleLowerCase('tr-TR')}` : `${day.name} boş`}</p>
        </div>
        <div class="page-head__actions">
          <button class="round-btn" data-action="toggle-theme" aria-label="Temayı değiştir">${icon(resolvedTheme() === 'dark' ? 'sun' : 'moon')}</button>
          <button class="round-btn round-btn--accent" data-action="add-lesson" aria-label="Yeni ders ekle">${icon('plus')}</button>
        </div>
      </header>

      <div class="schedule-owner" role="tablist" aria-label="Hangi ders programı">
        <button class="schedule-owner__item ${owner === 'sema' ? 'is-active' : ''}" role="tab" aria-selected="${owner === 'sema'}"
          data-action="schedule-owner" data-owner="sema">
          <span class="schedule-owner__avatar">${escapeHtml(initials(state.profile.name))}</span>
          <span class="schedule-owner__copy"><strong>${escapeHtml(state.profile.name)}</strong><small>${state.lessons.length} ders</small></span>
        </button>
        <button class="schedule-owner__item ${isMine ? 'is-active' : ''}" role="tab" aria-selected="${isMine}"
          data-action="schedule-owner" data-owner="mine">
          <span class="schedule-owner__avatar schedule-owner__avatar--mine">${icon('calendar')}</span>
          <span class="schedule-owner__copy"><strong>Benim</strong><small>${state.myLessons.length} ders</small></span>
        </button>
      </div>

      ${isMine ? `<p class="owner-note">${icon('info')} Bu senin programın; yalnızca bu cihazda düzenlenir. ${reminderSettings(state).mine ? 'Hatırlatıcıları açık.' : 'Hatırlatıcıları kapalı.'}</p>` : ''}

      <div class="week-strip" role="tablist" aria-label="Haftanın günleri">
        ${week
          .map((dayItem) => {
            const count = sortedLessons(list, dayItem.id).length;
            return `
              <button class="day-chip ${dayItem.id === selected ? 'is-selected' : ''} ${dayItem.id === today ? 'is-today' : ''} ${count ? 'has-lesson' : ''}"
                role="tab" aria-selected="${dayItem.id === selected}" aria-label="${dayItem.name}, ${formatDayMonth(dayItem.date)}, ${count} ders"
                data-action="select-day" data-day="${dayItem.id}">
                <span class="day-chip__name">${dayItem.short}</span>
                <span class="day-chip__date">${dayItem.date.getDate()}</span>
                <span class="day-chip__dot"></span>
              </button>`;
          })
          .join('')}
      </div>

      <div class="day-head">
        <div>
          <h2>${day.name}</h2>
          <p>${formatDayMonth(selectedWeekDay.date)}${selected === today ? ' · bugün' : ''}</p>
        </div>
        ${lessons.length ? `<span class="day-head__total">${icon('clock')} ${formatDuration(totalMinutes)}</span>` : ''}
      </div>

      ${
        lessons.length
          ? `<div class="lesson-stack">
              ${lessons.map((lesson, index) => renderLessonCard(lesson, selected, today, index)).join('')}
             </div>`
          : `<div class="empty-state">
              <div class="empty-state__icon">${icon('calendar')}</div>
              <h3>Bu gün boş</h3>
              <p>${day.name} için ${isMine ? 'kendi programında' : 'henüz'} ders yok. Saatini ve yerini ekleyerek tamamla.</p>
              <button class="primary" data-action="add-lesson">${icon('plus')} Ders ekle</button>
            </div>`
      }

      <button class="add-lesson-inline" data-action="add-lesson">${icon('plus')} ${isMine ? 'Benim programıma ders ekle' : 'Yeni ders ekle'}</button>
      <p class="schedule-note">${icon('info')} Ders kartına dokunarak adı, saatini veya derslik bilgisini düzenleyebilirsin.</p>
    </div>
  `;
}

function renderLessonCard(lesson, selectedDay, today, index = 0) {
  const status = lessonStatus(lesson, new Date(), selectedDay);
  const place = lesson.place || 'Derslik ekle';
  return `
    <button class="lesson-card" style="${courseStyle(lesson.title)}--i:${index}" data-action="edit-lesson" data-id="${escapeHtml(lesson.id)}" aria-label="${escapeHtml(lesson.title)} dersini düzenle">
      <span class="lesson-card__time">
        <strong>${lesson.start}</strong>
        <span>${lesson.end}</span>
      </span>
      <span class="lesson-card__body">
        <h3>${escapeHtml(lesson.title)}</h3>
        <p class="${lesson.place ? '' : 'is-missing'}">${icon('pin')} ${escapeHtml(place)}</p>
      </span>
      <span class="lesson-card__chevron">${icon('chevronRight')}</span>
      ${status === 'live' ? '<span class="lesson-card__now">şimdi</span>' : ''}
    </button>`;
}

/* -------------------------------------------------------------------------- */
/*  render: us                                                                */
/* -------------------------------------------------------------------------- */

function renderUs() {
  const view = $('#view-us');
  if (!view) return;

  const couple = deriveCouple();
  const cloud = cloudEnabled();
  const signature = `${state.couple.events.length}|${state.couple.events.at(-1)?.id || ''}|${couple.latestNote?.id || ''}|${couple.partnerOnline}|${couple.partnerPresence?.ts || 0}|${ui.cloudState}`;
  if (ui.usSignature === signature && view.innerHTML.trim()) {
    renderAquariumInto(state);
    return;
  }
  ui.usSignature = signature;
  const needsPermission = /izin|izni|permission/i.test(ui.cloudError || '');
  const syncLabel = !cloud
    ? 'Yerel'
    : ui.cloudState === 'connected'
      ? couple.partnerOnline
        ? `${couple.partnerName} burada`
        : 'Bağlı'
      : ui.cloudState === 'connecting'
        ? 'Bağlanıyor'
        : needsPermission
          ? 'İzin gerekli'
          : 'Bağlantı yok';

  view.innerHTML = `
    <div class="us-page">
      <header class="page-head">
        <div>
          <p class="eyebrow">Ortak alan</p>
          <h1>Biz</h1>
          <p class="page-head__sub">${escapeHtml(state.profile.name)} &amp; ${escapeHtml(couple.partnerName)}</p>
        </div>
        <div class="page-head__actions">
          <button class="round-btn" data-action="toggle-theme" aria-label="Temayı değiştir">${icon(resolvedTheme() === 'dark' ? 'sun' : 'moon')}</button>
          <span class="sync-pill ${cloud && ui.cloudState === 'connected' ? 'is-live' : ''} ${cloud && ['error', 'offline'].includes(ui.cloudState) ? 'is-error' : ''}">
            <span class="sync-pill__dot"></span>
            ${escapeHtml(syncLabel)}
          </span>
        </div>
      </header>

      ${
        cloud && ui.cloudState !== 'connected'
          ? `<p class="cloud-note">${icon('cloud')} ${
              needsPermission
                ? 'Firebase Realtime Database izni gerekiyor; o açılana kadar notlar bu cihazda saklanıyor.'
                : 'Bulut bağlantısı kurulamadı; notlar şimdilik bu cihazda saklanıyor.'
            }</p>`
          : ''
      }

      <div id="aquariumSlot"></div>

      <section class="notes-section" aria-labelledby="notes-title">
        <div class="section-head">
          <h2 id="notes-title">Küçük notlar</h2>
          <button class="text-link" data-action="add-note">${icon('plus')} Not bırak</button>
        </div>
        ${renderNotes(couple)}
      </section>
    </div>
  `;

  applySkyState();
  renderAquariumInto(state);
}

function renderNotes(couple) {
  if (!couple.notes.length) {
    return `
      <div class="notes-empty">
        ${icon('heart')}
        <p>Henüz küçük bir not yok. Aklına gelen ilk şeyi bırak; eşin bir sonraki açılışında görsün.</p>
      </div>`;
  }

  return `
    <div class="notes-list">
      ${couple.notes
        .map((note) => {
          const mine = note.uid === state.couple.uid;
          const mood = NOTE_MOODS.find((item) => item.id === note.mood);
          return `
            <article class="note-card ${mine ? 'note-card--mine' : 'note-card--partner'}">
              <span class="note-card__avatar">${escapeHtml(initials(mine ? state.profile.name : couple.partnerName))}</span>
              <div class="note-card__body">
                <div class="note-card__meta">
                  <strong>${escapeHtml(mine ? 'Sen' : couple.partnerName)}</strong>
                  <span>·</span>
                  <span>${formatRelativeTime(note.ts)}</span>
                  ${mood ? `<span class="note-card__mood">${mood.emoji}</span>` : ''}
                </div>
                <p class="note-card__text">${escapeHtml(note.text)}</p>
              </div>
              ${mine ? `<button class="note-card__delete" data-action="delete-note" data-id="${escapeHtml(note.id)}" aria-label="Notu sil">${icon('trash')}</button>` : ''}
            </article>`;
        })
        .join('')}
    </div>`;
}

/* -------------------------------------------------------------------------- */
/*  clock / online / theme                                                    */
/* -------------------------------------------------------------------------- */

function applyDaypart(now = new Date()) {
  const hour = now.getHours();
  const part = hour < 6 ? 'night' : hour < 11 ? 'morning' : hour < 17 ? 'day' : hour < 21 ? 'evening' : 'night';
  if (document.documentElement.dataset.daypart !== part) {
    document.documentElement.dataset.daypart = part;
  }
}

function startClock() {
  clearInterval(clockTimer);
  clockTimer = setInterval(() => {
    const now = new Date();
    $$('[data-clock]').forEach((element) => {
      element.textContent = formatClock(now);
    });
    applyDaypart(now);
    applySkyState();
    updateReminderStrip(now);
    if (dateKey(now) !== ui.lastDateKey) {
      ui.lastDateKey = dateKey(now);
      ui.scheduleDay = dayNumber(now);
      state.ui.scheduleDay = ui.scheduleDay;
      renderAll();
      refreshWeather({ force: true });
      return;
    }
    const summary = todaySummary(state.lessons, now);
    const next = nextLesson(state.lessons, now);
    const signature = `${dateKey(now)}|${greeting(now)}|${summary.kind}|${summary.lesson?.id || ''}|${next?.lesson?.id || ''}`;
    if (signature !== ui.todaySignature) renderToday();
    else if (activeTab === 'today' && summary.kind === 'live') updateLiveProgress(summary.lesson, now);
  }, 20000);

  if (window.matchMedia) {
    systemThemeQuery = window.matchMedia('(prefers-color-scheme: dark)');
    systemThemeQuery.addEventListener?.('change', () => {
      if (state.settings.theme === 'system') {
        applyTheme();
        renderAll();
      }
    });
  }
}

function updateOnlineStatus() {
  const pill = $('#offlinePill');
  if (!pill) return;
  pill.hidden = navigator.onLine;
  if (navigator.onLine) {
    if (cloudEnabled()) syncNow();
    if (hasLocation() && !weatherIsFresh()) refreshWeather();
  }
}

/* -------------------------------------------------------------------------- */
/*  live location                                                             */
/* -------------------------------------------------------------------------- */

const LOCATION_OPTIONS = {
  enableHighAccuracy: true,
  timeout: 30000,
  maximumAge: 15000,
};

function startLiveLocation({ force = false } = {}) {
  if (!navigator.geolocation) {
    ui.locationState = 'unsupported';
    ui.locationError = 'Bu tarayıcı konum servisini desteklemiyor.';
    renderToday();
    return;
  }
  if (locationWatchId !== null && !force) return;
  if (locationWatchId !== null) {
    navigator.geolocation.clearWatch(locationWatchId);
    locationWatchId = null;
  }

  ui.locationState = 'requesting';
  ui.locationError = '';
  if (!hasLocation()) renderToday();
  else updateLocationTexts();

  clearTimeout(locationPromptTimer);
  locationPromptTimer = setTimeout(() => {
    if (!hasLocation() && ui.locationState === 'requesting') {
      ui.locationState = 'idle';
      renderToday();
    }
  }, 12000);

  try {
    locationWatchId = navigator.geolocation.watchPosition(
      handleLivePosition,
      handleLocationError,
      LOCATION_OPTIONS,
    );
  } catch {
    ui.locationState = 'error';
    ui.locationError = 'Konum takibi başlatılamadı.';
    renderToday();
  }
}

let lastLocationPaint = 0;

function handleLivePosition(position) {
  clearTimeout(locationPromptTimer);
  const { latitude: lat, longitude: lon, accuracy } = position.coords;
  const previous = hasLocation() ? { lat: state.location.lat, lon: state.location.lon } : null;
  const first = !previous;
  const moved = previous ? distanceMeters(previous.lat, previous.lon, lat, lon) : Infinity;
  const now = Date.now();

  // Aynı noktada titreyen GPS'i yok say: harita her saniye yeniden çizilmesin.
  if (!first && moved < 6 && now - lastLocationPaint < 4000) return;

  state.location = {
    ...state.location,
    lat,
    lon,
    accuracy: Number.isFinite(accuracy) ? accuracy : null,
    updatedAt: now,
    source: 'live',
  };
  if (!state.location.name || state.location.name === 'Konumun') {
    state.location.name = 'Konumun';
    state.location.detail = 'Canlı konum';
  }
  if (!state.location.detail) state.location.detail = 'Canlı konum';

  const wasDenied = ui.locationState === 'denied' || ui.locationState === 'error';
  ui.locationState = 'live';
  ui.locationError = '';
  persistSoon();
  lastLocationPaint = now;

  const needsStructure = first || wasDenied || !$('#miniMap');
  if (needsStructure) {
    renderToday();
    refreshWeather({ force: true });
    reverseLocationName();
    return;
  }

  updateTodayLocation();
  updateMapLivePanel();
  if (sheetMap && ui.mapFollow) sheetMap.setView(lat, lon, sheetMap.getCenter().zoom, false);
  if (sheetMap) sheetMap.setMarker(lat, lon);

  if (moved > 1200) reverseLocationName();
  if (moved > 1800) refreshWeather({ force: true });
  else if (!weatherIsFresh()) refreshWeather();
}

function handleLocationError(error) {
  clearTimeout(locationPromptTimer);
  const denied = error?.code === 1;
  const message = denied
    ? 'Konum izni kapalı. Tarayıcı ayarlarından bu siteye izin ver.'
    : error?.code === 3
      ? 'Konum isteği zaman aşımına uğradı. Tekrar deneyelim.'
      : 'Konum şu an alınamıyor. Biraz sonra tekrar dene.';
  ui.locationError = message;
  if (denied && locationWatchId !== null) {
    navigator.geolocation.clearWatch(locationWatchId);
    locationWatchId = null;
  }
  if (!hasLocation()) {
    ui.locationState = denied ? 'denied' : 'error';
    renderToday();
  } else {
    // Konum bir kez alındıysa haritayı boşaltma; yalnız metni güncelle.
    updateLocationTexts();
  }
  updateMapLivePanel();
}

async function reverseLocationName() {
  if (!hasLocation() || reverseLookupPending) return;
  reverseLookupPending = true;
  const point = { lat: state.location.lat, lon: state.location.lon };
  try {
    const place = await reverseGeocode(point.lat, point.lon);
    if (distanceMeters(point.lat, point.lon, state.location.lat, state.location.lon) > 800) {
      return;
    }
    state.location.name = place.name || 'Konumun';
    state.location.detail = place.detail || 'Canlı konum';
    persistSoon();
    updateLocationTexts();
    if (ui.sheetKind === 'weather') updateWeatherSheet();
  } finally {
    reverseLookupPending = false;
  }
}

function locationDetailText() {
  if (!hasLocation()) return locationHint();
  return state.location.detail || 'Canlı konum';
}

function updateLocationTexts() {
  const name = locationLabel();
  const detail = locationDetailText();
  $$('[data-location-name]').forEach((element) => {
    element.textContent = name;
  });
  $$('[data-location-detail]').forEach((element) => {
    element.textContent = detail;
  });
  $$('[data-location-coords]').forEach((element) => {
    element.textContent = hasLocation()
      ? formatCoords(state.location.lat, state.location.lon)
      : 'Konum bekleniyor';
  });
  updateMapLivePanel();
}

function requestLocation() {
  if (ui.locationState === 'denied') {
    showToast('Tarayıcı adres çubuğundaki konum iznini açmalısın.', { type: 'error' });
  }
  startLiveLocation({ force: true });
}

/* -------------------------------------------------------------------------- */
/*  weather                                                                   */
/* -------------------------------------------------------------------------- */

// Hava ve konum güncellemeleri tüm Bugün ekranını yeniden kurmaz; aksi hâlde
// mini harita her seferinde sökülüp yeniden yükleniyordu.
function updateTodayWeather() {
  if (activeTab !== 'today' || !hasLocation() || !$('#weatherOrbSlot')) {
    renderToday();
    return;
  }
  const slot = $('#weatherOrbSlot');
  if (slot) slot.innerHTML = renderWeatherOrb(currentWeather(weatherData()), weatherLoading, true);
  const mood = $('[data-weather-mood] span');
  const current = currentWeather(weatherData());
  if (mood) mood.textContent = current ? weatherMood(current) : 'Canlı konumun hazırlanıyor';
  applySkyState();
}

function updateTodayLocation() {
  if (!hasLocation() || !$('#miniMap')) {
    renderToday();
    return;
  }
  updateLocationTexts();
  const current = currentWeather(weatherData());
  const mood = $('[data-weather-mood] span');
  if (mood) mood.textContent = current ? weatherMood(current) : 'Canlı konumun hazırlanıyor';
  if (miniMap) {
    miniMap.setView(state.location.lat, state.location.lon, miniMap.getCenter().zoom, false);
    miniMap.setMarker(state.location.lat, state.location.lon);
  } else {
    mountMiniMap();
  }
}

async function refreshWeather({ force = false, render = true } = {}) {
  if (!hasLocation()) {
    weatherError = 'Canlı konum bekleniyor.';
    if (render) updateTodayWeather();
    return;
  }
  if (weatherLoading) return;
  if (
    !force &&
    weatherIsFresh() &&
    state.weather.lat != null &&
    distanceMeters(state.weather.lat, state.weather.lon, state.location.lat, state.location.lon) < 2000
  ) {
    return;
  }
  if (!navigator.onLine && weatherData()) {
    weatherError = 'Çevrimdışısın; son kaydedilen hava durumu gösteriliyor.';
    if (render) updateTodayWeather();
    updateWeatherSheet();
    return;
  }

  weatherLoading = true;
  weatherError = '';
  if (render && !weatherData()) updateTodayWeather();
  updateWeatherSheet();

  try {
    const data = await fetchWeather(state.location.lat, state.location.lon);
    state.weather = {
      key: weatherKey(state.location.lat, state.location.lon),
      lat: state.location.lat,
      lon: state.location.lon,
      fetchedAt: data.fetchedAt,
      data,
    };
    persist();
    if (render) updateTodayWeather();
    applySkyState();
  } catch (error) {
    weatherError = error?.message || 'Hava durumu alınamadı.';
    if (render && !weatherData()) updateTodayWeather();
  } finally {
    weatherLoading = false;
    updateWeatherSheet();
  }
}

function updateWeatherSheet() {
  if (ui.sheetKind !== 'weather' || !ui.sheet) return;
  const body = ui.sheet.body;
  const scroll = body.scrollTop;
  body.innerHTML = weatherSheetContent();
  body.scrollTop = scroll;
}

function openWeatherSheet() {
  if (!hasLocation()) {
    requestLocation();
    showToast('Hava durumu için canlı konumunu bulalım.');
    return;
  }
  const sheet = openSheet({
    title: 'Hava durumu',
    subtitle: `${locationLabel()} · 7 günlük görünüm`,
    kind: 'weather',
    content: weatherSheetContent(),
  });
  if (!sheet) return;
  updateWeatherSheet();
  if (!weatherIsFresh()) refreshWeather({ force: true });
}

function weatherSheetContent() {
  const data = weatherData();
  const current = currentWeather(data);

  if (!current) {
    if (weatherLoading) {
      return `
        <div class="weather-loading">
          <div class="skeleton weather-loading__big"></div>
          <div class="weather-loading__row">
            <div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>
          </div>
          <div class="skeleton" style="height:180px"></div>
        </div>`;
    }
    return `
      <div class="weather-error">
        <span class="weather-error__icon">${icon('offline')}</span>
        <p>${escapeHtml(weatherError || 'Hava durumu şu an alınamıyor. İnternet bağlantını kontrol edip tekrar dene.')}</p>
        <button class="secondary" data-action="refresh-weather">${icon('refresh')} Tekrar dene</button>
      </div>`;
  }

  const days = dailyForecast(data, 7);
  const hours = hourlyForecast(data, 12);
  const today = days[0];
  const lows = days.map((day) => day.low);
  const highs = days.map((day) => day.high);
  const weekMin = Math.min(...lows);
  const weekMax = Math.max(...highs);
  const range = Math.max(1, weekMax - weekMin);

  return `
    <div class="weather-hero">
      <div>
        <button class="weather-hero__place" data-action="open-map">${icon('locate')} ${escapeHtml(locationLabel())} · haritada gör</button>
        <h2>${current.temperature}<sup>°</sup></h2>
        <p class="weather-hero__desc">${escapeHtml(current.name)} · Hissedilen ${current.apparent}°</p>
      </div>
      ${weatherArt(current.kind, current.isDay)}
    </div>

    <div class="weather-stats">
      <div class="weather-stat"><span>${icon('droplet')} Nem</span><strong>%${current.humidity}</strong></div>
      <div class="weather-stat"><span>${icon('wind')} Rüzgâr</span><strong>${current.wind} km/s</strong></div>
      <div class="weather-stat"><span>${icon('cloud')} Yağış</span><strong>%${today?.rain ?? 0}</strong></div>
      <div class="weather-stat"><span>${icon('sun')} Gün doğumu</span><strong>${sunTime(today?.sunrise)}</strong></div>
    </div>

    <div class="weather-section-title">
      <h3>Saat saat</h3>
      <span>önümüzdeki 12 saat</span>
    </div>
    <div class="hour-strip">
      ${hours
        .map(
          (hour, index) => `
            <div class="hour-item ${index === 0 ? 'is-now' : ''}">
              <time>${index === 0 ? 'Şimdi' : formatHour(hour.date)}</time>
              ${weatherArt(hour.kind, hour.isDay)}
              <strong>${hour.temperature}°</strong>
              <small>%${hour.rain}</small>
            </div>`,
        )
        .join('')}
    </div>

    <div class="weather-section-title">
      <h3>7 günlük görünüm</h3>
      <span>${escapeHtml(state.location.name)}</span>
    </div>
    <div class="week-list">
      ${days
        .map((day, index) => {
          const left = ((day.low - weekMin) / range) * 100;
          const width = ((day.high - day.low) / range) * 100;
          const label = index === 0 ? 'Bugün' : index === 1 ? 'Yarın' : formatWeekday(day.date);
          return `
            <div class="week-row">
              <span class="week-row__day"><strong>${label}</strong></span>
              ${weatherArt(day.kind, true)}
              <span class="week-row__rain">%${day.rain}</span>
              <span class="week-row__bar"><span style="left:${left}%;width:${Math.max(6, width)}%"></span></span>
              <span class="week-row__temp">${day.high}°<span>${day.low}°</span></span>
            </div>`;
        })
        .join('')}
    </div>

    <div class="weather-footer">
      <span>${weatherError ? escapeHtml(weatherError) : `${formatRelativeTime(state.weather.fetchedAt)} güncellendi`}</span>
      <button data-action="refresh-weather">${icon('refresh')} Yenile</button>
    </div>
  `;
}

function sunTime(value) {
  if (!value) return '—';
  const time = value.split('T')[1]?.slice(0, 5);
  return time || '—';
}

/* -------------------------------------------------------------------------- */
/*  map                                                                       */
/* -------------------------------------------------------------------------- */

function openMapSheet() {
  if (!hasLocation()) {
    requestLocation();
    showToast('Harita için canlı konumunu bulalım.');
    return;
  }
  ui.mapFollow = true;
  const place = {
    name: locationLabel(),
    detail: locationDetailText(),
    lat: state.location.lat,
    lon: state.location.lon,
    zoom: 15,
  };

  openSheet({
    title: 'Canlı konum',
    kind: 'map',
    variant: 'full',
    content: `
      <div class="map-sheet">
        <div class="map-sheet__canvas" id="fullMap"></div>
        <span class="map-sheet__scrim"></span>

        <div class="map-top">
          <button class="map-top__close" data-sheet-close aria-label="Haritayı kapat">${icon('x')}</button>
          <div class="map-top__place">
            <strong id="mapPlaceName">${escapeHtml(place.name)}</strong>
            <small id="mapPlaceDetail">${escapeHtml(place.detail)}</small>
          </div>
        </div>

        <div class="map-controls">
          <button class="map-control" data-action="map-zoom-in" aria-label="Yakınlaştır">${icon('plus')}</button>
          <button class="map-control" data-action="map-zoom-out" aria-label="Uzaklaştır">${icon('minus')}</button>
          <button class="map-control map-control--locate" data-action="map-recenter" aria-label="Konumuma dön">${icon('locate')}</button>
        </div>

        <div class="map-bottom map-bottom--live">
          <div class="map-live">
            <span class="map-live__badge"><span class="live-dot"></span> Canlı konum</span>
            <span class="map-live__updated" id="mapLiveUpdated">şimdi</span>
          </div>
          <p class="map-bottom__hint">${icon('locate')} Konumun otomatik olarak güncelleniyor.</p>
          <div class="map-bottom__row">
            <div class="map-bottom__coords">
              <strong id="mapLiveName">${escapeHtml(place.name)}</strong>
              <span id="mapLiveCoords">${escapeHtml(formatCoords(place.lat, place.lon))}</span>
              <span id="mapLiveAccuracy">${escapeHtml(accuracyText())}</span>
            </div>
            <button class="secondary map-recenter" data-action="map-recenter">${icon('locate')} Konumuma dön</button>
          </div>
        </div>
      </div>`,
    onMount: () => {
      requestAnimationFrame(() => {
        const element = $('#fullMap');
        if (!element) return;
        sheetMap = createMap(element, {
          lat: place.lat,
          lon: place.lon,
          zoom: place.zoom,
          interactive: true,
          showPin: true,
          marker: { lat: place.lat, lon: place.lon },
          theme: resolvedTheme(),
          onUserMove: () => {
            ui.mapFollow = false;
            updateMapLivePanel();
          },
        });
        if (sheetMap) sheetMap.invalidate();
        updateMapLivePanel();
      });
    },
    onClose: () => {
      if (sheetMap) {
        sheetMap.destroy();
        sheetMap = null;
      }
    },
  });
}

function accuracyText() {
  return state.location.accuracy
    ? `Doğruluk ±${Math.round(state.location.accuracy)} m`
    : 'Canlı GPS';
}

function updateMapLivePanel() {
  if (ui.sheetKind !== 'map' || !hasLocation()) return;
  const name = locationLabel();
  const coords = formatCoords(state.location.lat, state.location.lon);
  const accuracy = accuracyText();
  const topName = $('#mapPlaceName');
  const liveName = $('#mapLiveName');
  const detail = $('#mapPlaceDetail');
  const coordsElement = $('#mapLiveCoords');
  const accuracyElement = $('#mapLiveAccuracy');
  const updated = $('#mapLiveUpdated');
  if (topName) topName.textContent = name;
  if (liveName) liveName.textContent = name;
  if (detail) detail.textContent = state.location.detail || 'Canlı konum';
  if (coordsElement) coordsElement.textContent = coords;
  if (accuracyElement) accuracyElement.textContent = accuracy;
  if (updated) {
    updated.textContent = state.location.updatedAt
      ? `${formatRelativeTime(state.location.updatedAt)} güncellendi`
      : 'şimdi';
  }
  const recenter = $('.map-recenter');
  if (recenter) recenter.classList.toggle('is-live-follow', ui.mapFollow);
}

function recenterMap() {
  if (!hasLocation() || !sheetMap) return;
  ui.mapFollow = true;
  sheetMap.setView(state.location.lat, state.location.lon, 16, false);
  sheetMap.setMarker(state.location.lat, state.location.lon);
  updateMapLivePanel();
}

/* -------------------------------------------------------------------------- */
/*  sheets                                                                    */
/* -------------------------------------------------------------------------- */

function openSheet({ title = '', subtitle = '', content = '', kind = 'generic', variant = '', onMount, onClose }) {
  closeSheet({ immediate: true });

  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  const titleId = createId('sheet-title-');
  overlay.innerHTML = `
    <div class="overlay__backdrop" data-sheet-close></div>
    <section class="sheet ${variant === 'full' ? 'sheet--full' : ''}" role="dialog" aria-modal="true" aria-labelledby="${titleId}" tabindex="-1">
      <div class="sheet__grabber"></div>
      <header class="sheet__head">
        <div>
          <h2 class="sheet__title" id="${titleId}">${escapeHtml(title)}</h2>
          ${subtitle ? `<p class="sheet__subtitle">${escapeHtml(subtitle)}</p>` : ''}
        </div>
        <button class="sheet__close" type="button" data-sheet-close aria-label="Kapat">${icon('x')}</button>
      </header>
      <div class="sheet__body">${content}</div>
    </section>`;
  document.body.appendChild(overlay);
  document.body.classList.add('sheet-open');

  const sheetElement = overlay.querySelector('.sheet');
  const body = overlay.querySelector('.sheet__body');
  const previousFocus = document.activeElement;
  const sheet = {
    overlay,
    element: sheetElement,
    body,
    kind,
    onClose,
    previousFocus,
    close: (options) => closeSheet(options),
  };
  ui.sheet = sheet;
  ui.sheetKind = kind;

  const keyHandler = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeSheet();
    }
    if (event.key === 'Tab') {
      const focusable = $$(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])',
        sheetElement,
      ).filter((element) => element.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };
  overlay.addEventListener('keydown', keyHandler);
  sheet.keyHandler = keyHandler;

  overlay.addEventListener('click', (event) => {
    if (event.target.closest('[data-sheet-close]')) {
      closeSheet();
    }
  });

  requestAnimationFrame(() => {
    overlay.classList.add('is-open');
    sheetElement.focus({ preventScroll: true });
    onMount?.(sheet);
  });

  return sheet;
}

function closeSheet({ immediate = false } = {}) {
  const sheet = ui.sheet;
  if (!sheet) return;
  ui.sheet = null;
  ui.sheetKind = '';
  sheet.onClose?.();
  sheet.overlay.removeEventListener('keydown', sheet.keyHandler);
  const finish = () => {
    sheet.overlay.remove();
    if (!document.querySelector('.overlay')) {
      document.body.classList.remove('sheet-open');
    }
    if (sheet.previousFocus?.focus) {
      try {
        sheet.previousFocus.focus({ preventScroll: true });
      } catch {
        // ignore
      }
    }
  };

  if (immediate) {
    finish();
    return;
  }
  sheet.overlay.classList.remove('is-open');
  setTimeout(finish, 290);
}

/* -------------------------------------------------------------------------- */
/*  lesson editor                                                             */
/* -------------------------------------------------------------------------- */

function openLessonSheet(lessonId = null, defaultDay = null) {
  // Bugün ekranındaki kart Sema'nın programına ait olabilir; sahibi dersten bul.
  const mineLesson = lessonId ? (state.myLessons || []).find((item) => item.id === lessonId) : null;
  const semaLesson = lessonId ? (state.lessons || []).find((item) => item.id === lessonId) : null;
  const lesson = mineLesson || semaLesson;
  const owner = mineLesson ? 'mine' : semaLesson ? 'sema' : scheduleOwner();
  const day = lesson
    ? Number(lesson.day)
    : Number(defaultDay || ui.scheduleDay) || dayNumber();
  const isEditing = Boolean(lesson);
  let deleteArmed = false;

  const sheet = openSheet({
    title: isEditing ? 'Dersi düzenle' : owner === 'mine' ? 'Benim programıma ders' : 'Yeni ders',
    subtitle: isEditing ? 'Bilgileri güncelle veya dersi kaldır.' : 'Dersin saatini ve yerini ekle.',
    kind: 'lesson',
    content: `
      <form class="form" data-form="lesson" data-owner="${owner}" data-id="${lesson ? escapeHtml(lesson.id) : ''}">
        <label class="field">
          <span>Ders adı</span>
          <input name="title" maxlength="90" required value="${escapeHtml(lesson?.title || '')}" placeholder="Örn. Sağlık Sosyolojisi" autocomplete="off" />
        </label>
        <label class="field">
          <span>Gün</span>
          <select name="day">
            ${DAYS.map((item) => `<option value="${item.id}" ${item.id === day ? 'selected' : ''}>${item.name}</option>`).join('')}
          </select>
        </label>
        <div class="field-row">
          <label class="field"><span>Başlangıç</span><input name="start" type="time" value="${escapeHtml(lesson?.start || '09:00')}" required /></label>
          <label class="field"><span>Bitiş</span><input name="end" type="time" value="${escapeHtml(lesson?.end || '10:40')}" required /></label>
        </div>
        <label class="field">
          <span>Derslik / Amfi</span>
          <input name="place" maxlength="60" value="${escapeHtml(lesson?.place || '')}" placeholder="Örn. Amfi 2, Derslik 104" autocomplete="off" />
        </label>
        <div class="form-error" data-form-error></div>
        <div class="form-actions">
          <button class="primary" type="submit">${icon('check')} ${isEditing ? 'Güncelle' : 'Dersi ekle'}</button>
          <button class="secondary" type="button" data-sheet-close>Vazgeç</button>
        </div>
        ${isEditing ? `<button class="delete-btn" type="button" data-action="delete-lesson" data-id="${escapeHtml(lesson.id)}" data-owner="${owner}">${icon('trash')} Dersi sil</button>` : ''}
      </form>`,
  });

  if (!sheet) return;
  sheet.deleteArmed = () => {
    if (!deleteArmed) {
      deleteArmed = true;
      const button = $('[data-action="delete-lesson"]', sheet.element);
      if (button) {
        button.classList.add('is-armed');
        button.innerHTML = `${icon('trash')} Silmeyi onayla`;
      }
      return false;
    }
    return true;
  };
}

function saveLesson(form) {
  const data = new FormData(form);
  const id = form.dataset.id;
  const title = String(data.get('title') || '').trim();
  const day = Number(data.get('day')) || 1;
  const start = String(data.get('start') || '');
  const end = String(data.get('end') || '');
  const place = String(data.get('place') || '').trim();
  const errorBox = $('[data-form-error]', form);

  const fail = (message) => {
    if (errorBox) {
      errorBox.textContent = message;
      errorBox.classList.add('is-visible');
    }
    return false;
  };

  if (!title) return fail('Ders adı gerekli.');
  if (!start || !end) return fail('Başlangıç ve bitiş saatini seç.');
  if (minutesFromTime(end) <= minutesFromTime(start)) return fail('Bitiş saati başlangıçtan sonra olmalı.');

  const owner = form.dataset.owner === 'mine' ? 'mine' : 'sema';
  const target = ownerLessons(owner);
  const overlap = target.find(
    (lesson) =>
      lesson.id !== id &&
      Number(lesson.day) === day &&
      minutesFromTime(start) < minutesFromTime(lesson.end) &&
      minutesFromTime(end) > minutesFromTime(lesson.start),
  );
  if (overlap) {
    return fail(`Bu saat aralığında “${overlap.title}” dersi var. Lütfen saati kontrol et.`);
  }

  if (id) {
    const lesson = target.find((item) => item.id === id);
    if (lesson) Object.assign(lesson, { title, day, start, end, place });
  } else {
    target.push({ id: createId('l_'), title, day, start, end, place });
  }
  state.ui.scheduleDay = day;
  ui.scheduleDay = day;
  persist();
  closeSheet();
  renderAll();
  syncSchedule(state);
  updatePushDevice(state);
  showToast(id ? 'Ders güncellendi.' : owner === 'mine' ? 'Kendi programına eklendi.' : 'Ders eklendi.');
  return true;
}

function deleteLesson(id, owner = scheduleOwner()) {
  if (owner === 'mine') {
    state.myLessons = state.myLessons.filter((lesson) => lesson.id !== id);
  } else {
    state.lessons = state.lessons.filter((lesson) => lesson.id !== id);
  }
  persist();
  closeSheet();
  renderAll();
  syncSchedule(state);
  updatePushDevice(state);
  showToast('Ders silindi.');
}

/* -------------------------------------------------------------------------- */
/*  notes                                                                     */
/* -------------------------------------------------------------------------- */

function openNoteSheet() {
  ui.noteMood = 'love';
  openSheet({
    title: 'Küçük bir not',
    subtitle: 'Eşin bir sonraki açılışında görecek.',
    kind: 'note',
    content: `
      <form class="form note-composer" data-form="note">
        <label class="field">
          <span>Notun</span>
          <textarea name="text" maxlength="180" rows="4" required placeholder="Bugün aklımda kalan tek şey…" data-note-text></textarea>
        </label>
        <div class="field">
          <span>Hissi</span>
          <div class="mood-picker">
            ${NOTE_MOODS.map(
              (mood) => `
                <label class="mood-chip ${mood.id === 'love' ? 'is-selected' : ''}">
                  <input type="radio" name="mood" value="${mood.id}" ${mood.id === 'love' ? 'checked' : ''} />
                  <span>${mood.emoji}</span>${mood.label}
                </label>`,
            ).join('')}
          </div>
        </div>
        <div class="char-count"><span data-char-count>0</span> / 180</div>
        <div class="form-error" data-form-error></div>
        <div class="form-actions">
          <button class="primary" type="submit">${icon('send')} Bırak</button>
          <button class="secondary" type="button" data-sheet-close>Vazgeç</button>
        </div>
      </form>`,
    onMount: () => {
      updateMoodSelection();
      const textarea = $('[data-note-text]');
      const count = $('[data-char-count]');
      textarea?.addEventListener('input', () => {
        if (count) count.textContent = String(textarea.value.length);
      });
      textarea?.focus();
    },
  });
}

function updateMoodSelection() {
  $$('.mood-chip').forEach((chip) => {
    const input = chip.querySelector('input');
    chip.classList.toggle('is-selected', Boolean(input?.checked));
  });
}

function saveNote(form) {
  const data = new FormData(form);
  const text = String(data.get('text') || '').trim();
  const mood = String(data.get('mood') || 'love');
  if (!text) {
    const box = $('[data-form-error]', form);
    if (box) {
      box.textContent = 'Birkaç kelime de olsa bir şey yaz.';
      box.classList.add('is-visible');
    }
    return;
  }
  appendEvent({ type: 'note', text: text.slice(0, 180), mood });
  closeSheet();
  renderUs();
  showToast('Notun bırakıldı.');
}

function deleteNote(id) {
  appendEvent({ type: 'note-delete', targetId: id });
  renderUs();
  showToast('Not silindi.');
}

/* -------------------------------------------------------------------------- */
/*  couple actions                                                            */
/* -------------------------------------------------------------------------- */

function appendEvent(payload) {
  const event = {
    id: createId('ev_'),
    uid: state.couple.uid,
    name: state.profile.name,
    ts: Date.now(),
    ...payload,
  };
  state.couple.events.push(event);
  if (state.couple.events.length > 1200) {
    state.couple.events = state.couple.events.slice(-1000);
  }
  persist();
  if (cloudEnabled()) {
    writeEvent(event)
      .then(() => {
        ui.cloudState = 'connected';
        ui.cloudError = '';
        const index = state.couple.outbox.indexOf(event.id);
        if (index >= 0) state.couple.outbox.splice(index, 1);
        persistSoon();
      })
      .catch((error) => {
        if (!state.couple.outbox.includes(event.id)) state.couple.outbox.push(event.id);
        ui.cloudState = navigator.onLine ? 'error' : 'offline';
        ui.cloudError = prettySyncError(error);
        persistSoon();
        renderUs();
      });
  }
  return event;
}

function animateHearts(incoming = false) {
  const burst = document.createElement('div');
  burst.className = 'heart-burst';
  const count = incoming ? 14 : 9;
  for (let i = 0; i < count; i += 1) {
    const heart = document.createElement('span');
    heart.className = 'heart-burst__heart';
    heart.style.left = `${42 + Math.random() * 16}%`;
    heart.style.setProperty('--drift', `${(Math.random() - 0.5) * 230}px`);
    heart.style.setProperty('--scale', `${0.55 + Math.random() * 0.8}`);
    heart.style.setProperty('--rot', `${(Math.random() - 0.5) * 60}deg`);
    heart.style.animationDelay = `${Math.random() * 0.35}s`;
    heart.innerHTML = icon('heartFilled');
    burst.appendChild(heart);
  }
  document.body.appendChild(burst);
  setTimeout(() => burst.remove(), 3200);
}

function handlePulses() {
  if (!cloudEnabled()) return;
  const beats = Object.values(state.couple.pulses || {});
  const incoming = beats
    .filter(
      (pulse) =>
        pulse?.uid &&
        pulse.uid !== state.couple.uid &&
        Number(pulse.ts) > ui.seenPulse &&
        Date.now() - Number(pulse.ts) < 120000,
    )
    .sort((a, b) => Number(b.ts) - Number(a.ts))[0];
  if (!incoming) return;
  ui.seenPulse = Number(incoming.ts);
  state.couple.seenPulse = ui.seenPulse;
  persistSoon();
  const partnerName = deriveCouple().partnerName;
  animateHearts(true);
  showToast(`${partnerName} sana bir kalp gönderdi.`);
}

/* -------------------------------------------------------------------------- */
/*  cloud sync                                                                */
/* -------------------------------------------------------------------------- */

function startCloudRuntime() {
  clearInterval(cloudTimer);
  clearInterval(heartbeatTimer);
  ui.cloudState = cloudEnabled() ? 'connecting' : 'local';
  if (!cloudEnabled()) return;

  syncNow();
  writePresence(state).catch(() => {});
  cloudTimer = setInterval(() => {
    if (document.visibilityState === 'visible') syncNow();
  }, 8000);
  heartbeatTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && cloudEnabled()) {
      writePresence(state).catch(() => {});
    }
  }, 60000);
}

async function syncNow() {
  if (ui.syncing || !cloudEnabled() || !navigator.onLine) {
    if (!navigator.onLine && cloudEnabled()) ui.cloudState = 'offline';
    return;
  }
  ui.syncing = true;
  try {
    await flushOutbox();
    const remote = await fetchSpace();
    mergeRemote(remote);
    state.couple.lastSync = Date.now();
    ui.cloudState = 'connected';
    ui.cloudError = '';
    persist();
    renderUs();
    handlePulses();
  } catch (error) {
    ui.cloudState = navigator.onLine ? 'error' : 'offline';
    ui.cloudError = prettySyncError(error);
    renderUs();
  } finally {
    ui.syncing = false;
  }
}

async function flushOutbox() {
  if (!state.couple.outbox.length) return;
  const remaining = [];
  for (const id of state.couple.outbox.slice(0, 40)) {
    const event = state.couple.events.find((item) => item.id === id);
    if (!event) continue;
    try {
      await writeEvent(event);
    } catch {
      remaining.push(id);
    }
  }
  state.couple.outbox = [...new Set([...remaining, ...state.couple.outbox.slice(40)])];
  persistSoon();
}

function mergeRemote(remote) {
  const eventMap = new Map(state.couple.events.map((event) => [event.id, event]));
  Object.entries(remote.events || {}).forEach(([id, event]) => {
    if (event && typeof event === 'object') eventMap.set(id, { ...event, id });
  });
  state.couple.events = [...eventMap.values()].sort((a, b) => (a.ts || 0) - (b.ts || 0));
  if (state.couple.events.length > 1200) state.couple.events = state.couple.events.slice(-1000);
  state.couple.presence = remote.presence || {};
  state.couple.pulses = { ...(state.couple.pulses || {}), ...(remote.pulses || {}) };
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  navigator.serviceWorker.register('./sw.js').catch((error) => {
    console.warn('Service worker kaydedilemedi:', error);
  });
}

/* -------------------------------------------------------------------------- */
/*  reminders                                                                 */
/* -------------------------------------------------------------------------- */

let reminderHideTimer = null;

function showReminderBanner(due) {
  const lesson = due?.lesson;
  if (!lesson) return;
  let bar = $('#reminderBar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'reminderBar';
    bar.className = 'reminder-bar';
    document.body.appendChild(bar);
  }
  bar.dataset.action = 'focus-lesson';
  bar.dataset.id = lesson.id;
  bar.innerHTML = `
    <span class="reminder-bar__icon">${icon('bell')}</span>
    <div class="reminder-bar__copy">
      <strong>${escapeHtml(lesson.title)}</strong>
      <small>${due.remaining} dk sonra${lesson.place ? ` · ${escapeHtml(lesson.place)}` : ''}</small>
    </div>
    <span class="reminder-bar__timer" aria-hidden="true"></span>
    <button class="reminder-bar__close" data-action="dismiss-reminder" aria-label="Uyarıyı kapat">${icon('x')}</button>`;
  noteReminderShown();
  bar.classList.add('is-visible');
  clearTimeout(reminderHideTimer);
  reminderHideTimer = setTimeout(() => bar.classList.remove('is-visible'), 60000);
  if (navigator.vibrate) navigator.vibrate(50);
}

function pushHintText() {
  const reason = pushBlockedReason();
  if (reason === 'ios-install') {
    return 'iPhone’da arka plan bildirimi için: Paylaş → Ana Ekrana Ekle, sonra uygulamayı ana ekrandaki ikondan açıp bu ekrana dön.';
  }
  if (reason === 'ios-old') {
    return 'Bu cihaz arka plan bildirimini desteklemiyor (iPhone’da iOS 16.4 ve üzeri gerekir; WhatsApp/Instagram içinden açılan sayfada da çalışmaz). Uygulama içi uyarı yine çalışır.';
  }
  if (reason === 'no-key') return 'Bildirim anahtarı yüklenemedi. Sayfayı yenileyip tekrar dene.';
  return 'Bu tarayıcı arka plan bildirimini desteklemiyor. Uygulama içi uyarı yine çalışır.';
}

function upcomingReminderItems(limit = 3) {
  const settings = reminderSettings(state);
  if (!settings.enabled) return [];
  const list = [
    ...(settings.sema ? state.lessons : []),
    ...(settings.mine ? state.myLessons : []),
  ];
  const now = new Date();
  const today = dayNumber(now);
  const minutes = nowMinutes(now);
  const items = [];
  for (let offset = 0; offset < 8 && items.length < limit; offset += 1) {
    const dayId = ((today - 1 + offset) % 7) + 1;
    for (const lesson of sortedLessons(list, dayId)) {
      if (offset === 0 && minutesFromTime(lesson.start) <= minutes) continue;
      items.push({
        lesson,
        offset,
        dayId,
        owner: state.myLessons.some((item) => item.id === lesson.id) ? 'mine' : 'sema',
      });
      if (items.length >= limit) break;
    }
  }
  return items;
}

function reminderSheetContent() {
  const settings = reminderSettings(state);
  const supported = pushSupported();
  const health = pushHealth();
  const permission = health.permission;
  const status =
    permission === 'granted'
      ? settings.push
        ? 'Açık · telefon bildirimi'
        : 'İzin var · yalnız uygulama içi'
      : permission === 'denied'
        ? 'İzin kapalı'
        : permission === 'unsupported'
          ? 'Bu tarayıcı desteklemiyor'
          : 'İzin verilmedi';
  const items = upcomingReminderItems(3);

  return `
    <div class="reminder-settings">
      <div class="reminder-row">
        <div><strong>Ders hatırlatıcısı</strong><small>Ders başlamadan önce haber ver.</small></div>
        <button class="switch ${settings.enabled ? 'is-on' : ''}" data-action="toggle-reminders" role="switch"
          aria-checked="${settings.enabled}" aria-label="Hatırlatıcıyı aç veya kapat"><span></span></button>
      </div>

      <div class="reminder-lead">
        <span>Ne kadar önce?</span>
        <div class="lead-chips">
          ${LEAD_OPTIONS.map(
            (lead) =>
              `<button class="filter-chip ${settings.lead === lead ? 'is-active' : ''}" data-action="set-lead" data-lead="${lead}">${lead} dk</button>`,
          ).join('')}
        </div>
      </div>

      <div class="reminder-sources">
        <p class="reminder-sources__title">Hangi program?</p>
        <div class="reminder-row reminder-row--compact">
          <div><strong>${escapeHtml(state.profile.name)}'in dersleri</strong><small>${state.lessons.length} ders</small></div>
          <button class="switch ${settings.sema ? 'is-on' : ''}" data-action="toggle-reminder-source" data-source="sema" role="switch"
            aria-checked="${settings.sema}" aria-label="${escapeHtml(state.profile.name)}'in dersleri için hatırlatıcı"><span></span></button>
        </div>
        <div class="reminder-row reminder-row--compact">
          <div><strong>Benim derslerim</strong><small>${state.myLessons.length} ders</small></div>
          <button class="switch ${settings.mine ? 'is-on' : ''}" data-action="toggle-reminder-source" data-source="mine" role="switch"
            aria-checked="${settings.mine}" aria-label="Kendi derslerim için hatırlatıcı"><span></span></button>
        </div>
      </div>

      <div class="reminder-push">
        <div class="reminder-row">
          <div><strong>Telefon bildirimi</strong><small>${escapeHtml(status)}</small></div>
          <button class="secondary tiny" data-action="${settings.push ? 'disable-push' : 'enable-push'}" ${supported ? '' : 'disabled'}>
            ${settings.push ? 'Kapat' : 'Aç'}
          </button>
        </div>
        <p class="reminder-hint">${
          supported
            ? 'Uygulama kapalıyken bildirim için Firebase zamanlayıcısı gerekir. Kurulduysa dersten önce telefonuna düşer.'
            : pushHintText()
        }</p>
      </div>

      <div class="reminder-health">
        <div class="reminder-health__head">
          <span class="live-dot"></span>
          <strong>Cihaz sağlığı</strong>
          <span class="health-pill ${permission === 'granted' && settings.push ? 'is-good' : 'is-warn'}">
            ${permission === 'granted' && settings.push ? 'hazır' : 'kontrol et'}
          </span>
        </div>
        <div class="health-grid">
          <div><small>İzin</small><strong>${permission === 'granted' ? 'Açık' : permission === 'denied' ? 'Kapalı' : 'Yok'}</strong></div>
          <div><small>Cihaz</small><strong>${settings.push ? 'Kayıtlı' : 'Kapalı'}</strong></div>
          <div><small>Son bildirim</small><strong>${health.lastShown ? formatRelativeTime(health.lastShown) : 'Henüz yok'}</strong></div>
        </div>
        <div class="health-actions">
          ${permission === 'granted' ? '<button class="text-link" data-action="test-push">Deneme bildirimi gönder</button>' : ''}
          ${health.lastTest ? `<small>son deneme ${formatRelativeTime(health.lastTest)}</small>` : ''}
        </div>
        ${supported ? '' : `<p class="reminder-debug">tanı · ${escapeHtml(pushDebugInfo())}</p>`}
      </div>

      <div class="reminder-upcoming">
        <div class="reminder-upcoming__head"><h3>Yaklaşan bildirimler</h3><span>${settings.lead} dk önce</span></div>
        ${
          items.length
            ? `<ul>${items
                .map(({ lesson, offset, dayId, owner }) => {
                  const when = offset === 0 ? 'Bugün' : offset === 1 ? 'Yarın' : DAYS[dayId - 1].name;
                  return `<li>
                    <span class="reminder-upcoming__dot ${owner === 'mine' ? 'is-mine' : ''}"></span>
                    <span class="reminder-upcoming__copy"><strong>${escapeHtml(lesson.title)}</strong><small>${when} · ${lesson.start}${lesson.place ? ` · ${escapeHtml(lesson.place)}` : ''}</small></span>
                    <span class="reminder-upcoming__time">${lesson.start}</span>
                  </li>`;
                })
                .join('')}</ul>`
            : '<p class="reminder-empty">Açık programlarda yaklaşan ders yok.</p>'
        }
      </div>

      <p class="schedule-note">Hatırlatıcı aynı ders için günde bir kez gösterilir.</p>
    </div>`;
}

function refreshReminderSheet() {
  if (ui.sheetKind !== 'reminders' || !ui.sheet) return;
  const scroll = ui.sheet.body.scrollTop;
  ui.sheet.body.innerHTML = reminderSheetContent();
  ui.sheet.body.scrollTop = scroll;
}

function openRemindersSheet() {
  openSheet({
    title: 'Hatırlatıcılar',
    subtitle: 'Ders senden önce haber alsın.',
    kind: 'reminders',
    content: reminderSheetContent(),
  });
}

/* -------------------------------------------------------------------------- */
/*  events                                                                    */
/* -------------------------------------------------------------------------- */

let longPressTimer = null;
let longPressStart = null;
let longPressFired = false;

function clearLongPress() {
  clearTimeout(longPressTimer);
  longPressTimer = null;
  longPressStart = null;
}

function bindGlobalEvents() {
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (event.pointerType === 'mouse') return;
      const zone = event.target.closest('#tabbar, .home-top, .page-head h1');
      if (!zone) return;
      longPressStart = { x: event.clientX, y: event.clientY };
      clearTimeout(longPressTimer);
      longPressTimer = setTimeout(() => {
        longPressFired = true;
        openQuickActionsSheet();
      }, 480);
    },
    { passive: true },
  );
  document.addEventListener(
    'pointermove',
    (event) => {
      if (!longPressStart) return;
      if (Math.hypot(event.clientX - longPressStart.x, event.clientY - longPressStart.y) > 12) {
        clearLongPress();
      }
    },
    { passive: true },
  );
  document.addEventListener('pointerup', clearLongPress, { passive: true });
  document.addEventListener('pointercancel', clearLongPress, { passive: true });

  document.addEventListener('click', (event) => {
    if (longPressFired) {
      longPressFired = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const tabButton = event.target.closest('[data-tab]');
    if (tabButton) {
      event.preventDefault();
      showTab(tabButton.dataset.tab);
      return;
    }

    const actionButton = event.target.closest('[data-action]');
    if (!actionButton) return;
    event.preventDefault();
    handleAction(actionButton);
  });

  document.addEventListener('submit', (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    const type = form.dataset.form;
    if (!type) return;
    event.preventDefault();

    if (type === 'lesson') saveLesson(form);
    else if (type === 'note') saveNote(form);
  });

  document.addEventListener('input', (event) => {
    if (event.target.matches('[data-note-text]')) {
      const count = document.querySelector('[data-char-count]');
      if (count) count.textContent = String(event.target.value.length);
    }
    if (event.target.matches('[data-notes-search]')) {
      notesSetSearch(event.target.value);
      refreshNotesList();
    }
  });

  document.addEventListener('change', (event) => {
    if (event.target.matches('.mood-chip input')) updateMoodSelection();
  });

  window.addEventListener(
    'scroll',
    () => {
      if (scrollFrame) return;
      scrollFrame = requestAnimationFrame(() => {
        scrollFrame = 0;
        syncScrollChrome();
      });
    },
    { passive: true },
  );

  window.addEventListener('online', updateOnlineStatus);
  window.addEventListener('offline', updateOnlineStatus);
  window.addEventListener('pagehide', () => {
    if (cloudEnabled()) clearPresence(state).catch(() => {});
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (cloudEnabled()) writePresence(state).catch(() => {});
      if (hasLocation() && !weatherIsFresh()) refreshWeather();
      if (hasLocation() && locationWatchId === null) startLiveLocation();
      if (cloudEnabled()) syncNow();
      if (cloudEnabled()) updatePushDevice(state);
      if (activeTab === 'us' && cloudEnabled()) {
        refreshAquarium().then(() => renderAquariumInto(state)).catch(() => {});
      }
    }
  });

  window.addEventListener('hashchange', () => {
    const tab = tabFromHash();
    if (tab !== activeTab) showTab(tab, { updateHash: false });
  });
}

async function handleAction(element) {
  const action = element.dataset.action;
  switch (action) {
    case 'toggle-theme': {
      state.settings.theme = resolvedTheme() === 'dark' ? 'light' : 'dark';
      persist();
      applyTheme();
      renderAll();
      break;
    }
    case 'request-location':
      requestLocation();
      break;
    case 'open-weather':
      playWeatherOrbFx(element);
      openWeatherSheet();
      break;
    case 'open-map':
      openMapSheet();
      break;
    case 'select-day':
      ui.scheduleDay = Number(element.dataset.day);
      state.ui.scheduleDay = ui.scheduleDay;
      persistSoon();
      renderSchedule();
      break;
    case 'add-lesson':
      openLessonSheet(null, element.dataset.day ? Number(element.dataset.day) : null);
      break;
    case 'edit-lesson':
      openLessonSheet(element.dataset.id);
      break;
    case 'delete-lesson': {
      const sheet = ui.sheet;
      if (sheet?.deleteArmed?.()) deleteLesson(element.dataset.id, element.dataset.owner || 'sema');
      break;
    }
    case 'schedule-owner':
      setScheduleOwner(element.dataset.owner);
      break;
    case 'toggle-reminder-source': {
      const source = element.dataset.source === 'mine' ? 'mine' : 'sema';
      setReminderSettings(state, { [source]: !reminderSettings(state)[source] });
      persist();
      refreshReminderSheet();
      renderSchedule();
      syncSchedule(state);
      updatePushDevice(state);
      showToast(
        `${source === 'mine' ? 'Benim derslerim' : `${state.profile.name}'in dersleri`} hatırlatıcısı ${reminderSettings(state)[source] ? 'açıldı' : 'kapatıldı'}.`,
      );
      break;
    }
    case 'focus-lesson':
      closeSheet();
      setTimeout(() => focusLesson(element.dataset.id), 120);
      break;
    case 'quick-today':
      closeSheet();
      showTab('today');
      break;
    case 'quick-schedule':
      closeSheet();
      setScheduleOwner('sema');
      showTab('schedule');
      break;
    case 'quick-mine':
      closeSheet();
      setScheduleOwner('mine');
      showTab('schedule');
      break;
    case 'quick-note':
      closeSheet();
      showTab('notes');
      setTimeout(() => openNoteEditor(null, 'text'), 380);
      break;
    case 'open-quick-actions':
      openQuickActionsSheet();
      break;
    case 'refresh-weather':
      if (!hasLocation()) requestLocation();
      else refreshWeather({ force: true });
      break;
    case 'map-zoom-in':
      sheetMap?.zoomIn();
      break;
    case 'map-zoom-out':
      sheetMap?.zoomOut();
      break;
    case 'map-recenter':
      recenterMap();
      break;
    case 'aquarium-feed': {
      const result = await feedAquarium(state);
      renderAquariumInto(state);
      if (!result.ok && result.error) showToast(result.error, { type: 'error' });
      else if (result.ok) showToast('Balıklar beslendi. Bir inci kazandınız.', { iconName: 'heart' });
      break;
    }
    case 'aquarium-clean': {
      const result = await cleanAquarium(state);
      renderAquariumInto(state);
      if (!result.ok && result.error) showToast(result.error, { type: 'error' });
      else if (result.ok) showToast('Akvaryum temizlendi. Bir inci kazandınız.');
      break;
    }
    case 'aquarium-buy': {
      const result = await buyFish(element.dataset.species, state);
      renderAquariumInto(state);
      if (!result.ok && result.error) showToast(result.error, { type: 'error' });
      else if (result.ok) showToast('Yeni bir dost akvaryuma katıldı.');
      break;
    }
    case 'aquarium-theme': {
      const result = await setAquariumTheme(element.dataset.theme);
      renderAquariumInto(state);
      if (!result.ok && result.error) showToast(result.error, { type: 'error' });
      break;
    }
    case 'aquarium-refresh':
      await ensureAquarium();
      renderAquariumInto(state);
      break;
    case 'add-note':
      openNoteSheet();
      break;
    case 'delete-note':
      deleteNote(element.dataset.id);
      break;
    case 'open-reminders':
      openRemindersSheet();
      break;
    case 'toggle-reminders':
      setReminderSettings(state, { enabled: !reminderSettings(state).enabled });
      persist();
      refreshReminderSheet();
      break;
    case 'set-lead':
      setReminderSettings(state, { lead: Number(element.dataset.lead) || 10 });
      persist();
      refreshReminderSheet();
      updatePushDevice(state);
      break;
    case 'enable-push': {
      const result = await enablePush(state);
      persist();
      refreshReminderSheet();
      showToast(result.ok ? 'Telefon bildirimi açıldı.' : result.error, {
        type: result.ok ? 'success' : 'error',
      });
      break;
    }
    case 'disable-push': {
      await disablePush(state);
      persist();
      refreshReminderSheet();
      showToast('Telefon bildirimi kapatıldı.');
      break;
    }
    case 'test-push': {
      const result = await sendTestNotification();
      if (!result.ok) showToast(result.error, { type: 'error' });
      break;
    }
    case 'dismiss-reminder': {
      $('#reminderBar')?.classList.remove('is-visible');
      break;
    }
    case 'notes-filter':
      notesSetFilter(element.dataset.filter);
      refreshNotesList();
      break;
    case 'new-note':
      openNoteEditor(null, element.dataset.mode === 'ink' ? 'ink' : 'text');
      break;
    case 'open-note':
      openNoteEditor(element.dataset.id);
      break;
    default:
      break;
  }
}

/* -------------------------------------------------------------------------- */
/*  toast                                                                     */
/* -------------------------------------------------------------------------- */

function showToast(message, { type = 'success', iconName = '' } = {}) {
  const root = $('#toastRoot');
  if (!root) return;
  const toast = document.createElement('div');
  toast.className = `toast ${type === 'error' ? 'toast--error' : ''}`;
  toast.innerHTML = `${icon(iconName || (type === 'error' ? 'info' : 'check'))}<span>${escapeHtml(message)}</span>`;
  root.appendChild(toast);
  setTimeout(() => {
    toast.classList.add('is-leaving');
    setTimeout(() => toast.remove(), 280);
  }, 3100);
}

/* -------------------------------------------------------------------------- */
/*  expose a few things for debugging / manual tests                          */
/* -------------------------------------------------------------------------- */

window.SemaApp = {
  get state() {
    return state;
  },
  showTab,
  refreshWeather,
  showToast,
  openSheet,
  version: APP_VERSION,
};
