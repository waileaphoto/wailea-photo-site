// Wailea Photo booking widget — vanilla JS, no build step, no npm dependency.
// Loads Stripe.js from Stripe's own CDN at runtime (a normal <script> include,
// same as any other third-party embed — not an npm package).
//
// Usage: put `<button data-book-session="last-half-sunset" data-session-name="Last Half of Sunset">Book Now</button>`
// anywhere on the page, include this file + booking-widget.css, and set window.WBW_CONFIG
// before this script runs:
//   window.WBW_CONFIG = { apiBase: 'http://localhost:4242', stripePublishableKey: 'pk_test_...' };

(function () {
  const CONFIG = window.WBW_CONFIG || {};
  const API_BASE = CONFIG.apiBase || 'http://localhost:4242';
  const STRIPE_PK = CONFIG.stripePublishableKey || '';

  // Translation. The /fr/ and /es/ copies of a page inline window.WP_I18N =
  // { lang, locale, s: { English: translated } }, built by tools/i18n/build.py from
  // every T('...') literal in this file. English pages have no dictionary, so T()
  // returns the English text unchanged. {name} placeholders are filled from vars.
  const I18N = window.WP_I18N || {};
  const LANG = I18N.lang || 'en';
  const LOCALE = I18N.locale || 'en-US';
  function T(s, vars) {
    let out = (I18N.s && I18N.s[s]) || s;
    if (vars) out = out.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
    return out;
  }
  // Send visitors on a translated page to the same-language version of our own pages.
  function localizeUrl(url) {
    if (LANG === 'en' || !url) return url;
    try {
      const u = new URL(url, window.location.href);
      if (u.hostname !== window.location.hostname && u.hostname !== 'waileaphoto.com') return url;
      if (u.pathname.startsWith('/assets/') || u.pathname.startsWith(`/${LANG}/`)) return url;
      u.pathname = `/${LANG}${u.pathname === '/' ? '/' : u.pathname}`;
      return u.hostname === window.location.hostname ? u.pathname + u.search + u.hash : u.toString();
    } catch (e) { return url; }
  }
  // English keeps the exact formats it always had; other languages use the browser's
  // own rules for that locale (24-hour clock in French, and so on).
  function fmtDateLocal(dateStr, opts) {
    if (LANG === 'en') return dateStr;
    return new Date(`${dateStr}T12:00:00`).toLocaleDateString(LOCALE, opts || { weekday: 'long', day: 'numeric', month: 'long' });
  }

  // Upgrades a landing page can pre-tick with ?addon=slug (comma-separated), e.g. the
  // Dream Lens page's "Add to your session" link. Only slugs in ADDON_DEFS take effect.
  const PRESELECTED_ADDONS = (() => {
    try { return (new URLSearchParams(window.location.search).get('addon') || '').split(',').map((x) => x.trim()).filter(Boolean); } catch (e) { return []; }
  })();

  const ADDON_DEFS = [
    // Removed Aug 2026 - 'Real film' add-on withdrawn. Backend slug 'film' still
    // exists, so past bookings render correctly; restore this line to re-offer it.
    { slug: 'bw', label: T('Classic Black & White add-on'), learnMoreUrl: localizeUrl('https://waileaphoto.com/black-and-white-upgrade') },
    { slug: 'apo_lens', label: T('Leica APO lens upgrade'), learnMoreUrl: localizeUrl('https://waileaphoto.com/the-apo-difference') },
    { slug: 'dream_lens', label: T('The Dream Lens Experience — Impressionist fine-art portraits'), priceLabel: '$99', learnMoreUrl: localizeUrl('https://waileaphoto.com/dream-lens') },
    // Removed Nov 2026 - 'free camera upgrade for posting a review' is an incentivized review,
    // which Google, Tripadvisor and Yelp prohibit (and the FTC's 2024 review rule covers).
    // Backend slug 'camera_upgrade_review' still exists so past bookings render correctly.
    {
      slug: 'double-sunset',
      label: T('Special-Double your session time to include Last Half Sunset ($550 value)'),
      priceLabel: '$199',
      sessionSlugs: ['first-half-sunset'],
    },
    {
      slug: 'double-sunrise',
      label: T('Special-Double your Sunrise session time (40 minutes total)'),
      priceLabel: '$199',
      sessionSlugs: ['sunrise-max'],
    },
    {
      slug: 'second-photographer',
      label: T('Second photographer shooting Kodak film and black & white'),
      priceLabel: '$250',
      learnMoreUrl: localizeUrl('https://waileaphoto.com/kodak-film-upgrade'),
      sessionSlugs: ['elopement-photography'],
    },
    {
      slug: 'extra-hour',
      label: T('Extra hour of photography coverage (starts an hour earlier)'),
      priceLabel: '$450',
      sessionSlugs: ['elopement-photography', 'wedding-elopement'],
    },
  ];

  // Full session policies moved to the confirmation email (Sept 2026). They were a
  // scrollable wall of refund and liability text sitting immediately above the card
  // field — the worst possible moment to ask someone to read about sand damage. One
  // plain summary line and a link stays here; the detail follows once they're booked.
  const POLICY_SUMMARY = T('Reschedule anytime before your session. Full session policies are included in your confirmation email.');
  const POLICY_URL = 'faq.html#session-policies';

  // Its own required tick (Dec 28, 2026, Laurence): clients agree to speak up about wind
  // before the session, because there are no refunds once it begins. The same words go in
  // the confirmation and day-of emails, and the text and time are stored with the booking.
  const WIND_POLICY_TEXT = T('I understand that if the wind conditions are not acceptable to me, I must let the photographer know before the session begins. Once the session begins, there are no refunds, during the session or after it has been completed.');

  // Clients can leave one short request (Dec 28, 2026, Laurence). The booking engine holds
  // the same limit (SPECIAL_REQUESTS_MAX_LENGTH in src/routes/bookings.js).
  const SPECIAL_REQUESTS_MAX = 150;

  // Shown wherever the balance is mentioned, and on the date step too, so the payment
  // terms are never a surprise discovered at the card field.
  const CASH_DISCOUNT_NOTE = T('Pay the remaining balance at the end of your session in cash or by Zelle at no extra cost. Paying it by credit card or Venmo adds a $30 fee.');

  // Same delivery times as the FAQ and the confirmation email (Laurence, Dec 28, 2026).
  const GALLERY_PROMISE = T('Your edited gallery is delivered within 24 to 72 hours.');
  const WEDDING_GALLERY_PROMISE = T('Your edited gallery is delivered within 24 to 48 hours.');

  const FREE_HOLD_MINUTES = 30;
  const EMAIL_RE = /^[^@\s]+@[^@\s.]+\.[^@\s]+$/;

  // Email sanity check that never locks a real address out (Dec 21, 2026). An address that
  // looks mistyped gets one "is this right?" prompt; pressing Continue again with the same
  // address accepts it, so unusual but valid addresses always get through.
  const EMAIL_TYPO_DOMAINS = {
    'gmial.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gmal.com': 'gmail.com', 'gnail.com': 'gmail.com',
    'gmail.con': 'gmail.com', 'gmail.co': 'gmail.com', 'gmail.cm': 'gmail.com', 'gmail.comm': 'gmail.com',
    'hotmial.com': 'hotmail.com', 'hotmai.com': 'hotmail.com', 'hotmail.con': 'hotmail.com',
    'yaho.com': 'yahoo.com', 'yahooo.com': 'yahoo.com', 'yahoo.con': 'yahoo.com',
    'outlok.com': 'outlook.com', 'outlook.con': 'outlook.com',
    'icloud.con': 'icloud.com', 'icloud.co': 'icloud.com', 'iclould.com': 'icloud.com', 'icoud.com': 'icloud.com',
  };
  function emailSuspicion(raw) {
    const email = String(raw || '').trim();
    const at = email.lastIndexOf('@');
    if (at < 1 || at === email.length - 1) return { hard: true };
    const domain = email.slice(at + 1).toLowerCase();
    const fix = EMAIL_TYPO_DOMAINS[domain];
    if (fix) return { suggestion: email.slice(0, at + 1) + fix };
    if (!/^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(email)) return { odd: true };
    return null;
  }

  function fmtTime12Safe(value) {
    const [hourText, minute = '00'] = String(value || '').split(':');
    const hour = Number(hourText);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) return value || '';
    if (LANG !== 'en') return new Date(2000, 0, 1, hour, Number(minute) || 0).toLocaleTimeString(LOCALE, { hour: 'numeric', minute: '2-digit' });
    const suffix = hour >= 12 ? 'PM' : 'AM';
    return `${hour % 12 || 12}:${minute} ${suffix}`;
  }

  // Wind, worded the way someone standing on the beach would understand it. The API
  // flags whether the direction is genuinely in the trade-wind quadrant, so the label
  // is only used when it's true — a southerly on a still, muggy day is not a trade wind,
  // and naming it one would mislead somebody deciding what to wear or how to do their
  // hair. Below 8 mph nothing is said at all: "3 mph trade winds" is noise, not signal.
  function describeWind(forecast) {
    const mph = Number(forecast && forecast.windMph);
    if (!Number.isFinite(mph) || mph < 8) return null;
    if (forecast.isTradeWind) return T('{mph} mph trade winds', { mph });
    if (forecast.windDirection) return T('{mph} mph wind from the {dir}', { mph, dir: forecast.windDirection });
    return T('{mph} mph wind', { mph });
  }

  const DEFAULT_DEPOSIT_CENTS = 5000;
  // Keep in sync with DEPOSIT_CENTS_BY_SLUG in booking-engine/src/routes/bookings.js.
const DEPOSIT_CENTS_BY_SLUG = { 'sunrise-max': 2000, 'mini-morning': 2000, 'mini-sunset': 2000, 'road-to-hana': 2000, 'last-half-sunset': 5000, 'wedding-elopement': 10000, 'elopement-photography': 10000, 'surprise-proposal': 10000 };  
  // Deposits come from the booking engine (Dec 21, 2026): the calendar, quote and
  // session-prices responses each carry the deposit for the session, and whatever the
  // engine says wins. The table above is only the fallback for an engine that has not
  // answered yet, so a deposit is never a single hardcoded figure for every session.
  const ENGINE_DEPOSITS = {};
  function rememberDeposit(slug, cents) {
    if (slug && Number.isFinite(Number(cents)) && Number(cents) > 0) ENGINE_DEPOSITS[slug] = Number(cents);
  }
  function depositCentsFor(slug) {
    return ENGINE_DEPOSITS[slug] ?? DEPOSIT_CENTS_BY_SLUG[slug] ?? DEFAULT_DEPOSIT_CENTS;
  }
  // "$450" on a calendar date, "$450.50" only when there are cents.
  function fmtDollarsShort(cents) {
    const d = (Number(cents) || 0) / 100;
    return '$' + (Number.isInteger(d) ? d.toLocaleString('en-US') : d.toFixed(2));
  }
  function fmtDateLong(dateStr, opts) {
    try { return new Date(`${dateStr}T12:00:00`).toLocaleDateString(LOCALE, opts || { weekday: 'long', month: 'long', day: 'numeric' }); }
    catch (_) { return dateStr; }
  }


  // --- Booking journey (Dec 21, 2026) -------------------------------------------------
  // One random id per opening of this form, so the weekly report can follow real
  // sequences (saw the calendar > saw a dated price > ... > paid) instead of comparing
  // unrelated event totals. Carries no name, email, phone or anything typed.
  function newJourneyId() {
    try {
      const a = new Uint8Array(10); crypto.getRandomValues(a);
      return Array.from(a, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 20);
    } catch (_) { return (Date.now().toString(36) + Math.random().toString(36).slice(2)).padEnd(16, '0').slice(0, 20); }
  }
  function deviceClass() {
    try {
      if (window.matchMedia && window.matchMedia('(max-width: 820px)').matches) return 'mobile';
      return /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ? 'mobile' : 'desktop';
    } catch (_) { return 'desktop'; }
  }
  // "source / medium" for this visitor's first tagged visit, in the same spirit as the
  // revenue report's traffic source. Labels only; never a click id or a full URL.
  function journeySource() {
    try {
      const a = captureAttribution();
      const clean = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9._-]/g, '-').slice(0, 24);
      if (!a) return 'direct / untagged';
      if (a.utm_source) return `${clean(a.utm_source)} / ${clean(a.utm_medium || 'tagged')}`;
      const f = a.first || {};
      if (f.gclid || f.gbraid || f.wbraid) return 'google / cpc';
      if (f.fbclid) return 'meta / click';
      if (f.msclkid) return 'bing / cpc';
      const host = clean(a.landing_referrer || f.referrer || '');
      if (!host) return 'direct / untagged';
      if (/google\./.test(host)) return 'google / organic';
      if (/bing\./.test(host)) return 'bing / organic';
      if (/facebook|instagram/.test(host)) return 'meta / social';
      return `${host} / referral`;
    } catch (_) { return 'direct / untagged'; }
  }
  function priceIncreaseBucket(increaseCents) {
    const d = Math.round((increaseCents || 0) / 100);
    if (d <= 0) return '$0';
    if (d <= 50) return '$1-$50';
    if (d <= 100) return '$51-$100';
    if (d <= 150) return '$101-$150';
    return 'Above $150';
  }
  // The parts of a quote that depend on the date. Works with the engine before and after
  // it reports listPriceCents / holidayFeeCents itself.
  function priceParts(quote) {
    const demandCents = Number(quote.demandTierCents) || 0;
    const holidayCents = quote.holidayFeeCents != null
      ? Number(quote.holidayFeeCents) || 0
      : (quote.adjustments || []).filter((a) => /holiday/i.test(a.label || '')).reduce((t, a) => t + (a.amountCents || 0), 0);
    const listCents = quote.listPriceCents != null ? Number(quote.listPriceCents) : (Number(quote.basePriceCents) || 0) - demandCents;
    return { listCents, actualCents: Number(quote.totalCents) || 0, holidayCents, demandCents };
  }

  let stripePromise = null;
  function loadStripeJs() {
    if (stripePromise) return stripePromise;
    stripePromise = new Promise((resolve, reject) => {
      if (window.Stripe) return resolve(window.Stripe);
      const script = document.createElement('script');
      script.src = 'https://js.stripe.com/v3/';
      script.onload = () => resolve(window.Stripe);
      script.onerror = () => reject(new Error('Could not load Stripe.js'));
      document.head.appendChild(script);
    });
    return stripePromise;
  }

  async function api(method, path, body) {
    const res = await fetch(API_BASE + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || 'Request failed');
    return json;
  }

  // The booking API is hosted on a plan that sleeps when idle, so the first availability
  // request of a visit can take several seconds or fail outright while the service wakes.
  // These three constants tune how the calendar behaves around that.
  const AVAILABILITY_TIMEOUT_MS = 20000;  // abort a hung request rather than spin forever
  const COLD_START_HINT_MS = 3500;        // after this, tell the client we're still working
  const MAX_LOOKAHEAD_MONTHS = 6;         // how far ahead to hunt for the next opening

  async function apiWithTimeout(method, path, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(API_BASE + path, { method, signal: controller.signal });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Request failed');
      return json;
    } finally {
      clearTimeout(timer);
    }
  }

  // One automatic retry: a cold start typically fails or times out once and then succeeds
  // immediately, and asking the client to press a button for that is a lost booking.
  async function fetchAvailability(slug, year, monthNum) {
    const path = `/api/availability?sessionType=${slug}&month=${year}-${String(monthNum).padStart(2, '0')}`;
    try {
      return await apiWithTimeout('GET', path, AVAILABILITY_TIMEOUT_MS);
    } catch (err) {
      return await apiWithTimeout('GET', path, AVAILABILITY_TIMEOUT_MS);
    }
  }

  // A booking-server update takes the calendar offline for up to about a minute. Rather
  // than show an error straight away, keep asking quietly for RETRY_WINDOW_MS. Only
  // outages are retried (no connection, a timeout, a 5xx or a non-JSON gateway page): a
  // 4xx is a real answer and is reported at once. stillWanted() ends the loop as soon as
  // the visitor moves to another month or closes the form.
  const RETRY_WINDOW_MS = 60000;
  async function fetchAvailabilityPatiently(slug, year, monthNum, stillWanted) {
    const path = `/api/availability?sessionType=${slug}&month=${year}-${String(monthNum).padStart(2, '0')}`;
    const deadline = Date.now() + RETRY_WINDOW_MS;
    let wait = 1000;
    for (;;) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.max(1000, Math.min(20000, deadline - Date.now())));
      try {
        const res = await fetch(API_BASE + path, { method: 'GET', signal: controller.signal });
        let json = null;
        try { json = await res.json(); } catch (_) { /* a gateway error page, not our API */ }
        if (res.ok && json) return json;
        const err = new Error((json && json.error) || 'Request failed');
        err.permanent = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
        throw err;
      } catch (err) {
        if (err.permanent || !stillWanted() || Date.now() + wait >= deadline) throw err;
      } finally {
        clearTimeout(timer);
      }
      await new Promise((resolve) => setTimeout(resolve, wait));
      if (!stillWanted()) throw new Error('superseded');
      wait = Math.min(wait + 1000, 5000);
    }
  }

  function monthHasOpenings(data) {
    return !!(data && Array.isArray(data.days) && data.days.some((d) => !d.past && d.slots.length > 0));
  }

  // Marketing attribution sent with every booking, hold and lead: ad click ids
  // (gclid/gbraid/wbraid/fbclid), UTM tags and the referring site from this visitor's
  // first and last tagged visits in the past 90 days, on any page of the site. The
  // site-wide visit-source script remembers them; the same code is repeated here so a
  // page without that script still records its own visit (it runs only once per page).
  // Best-effort: any failure returns null and never blocks a booking.
  /* Visit source: remembers how this visitor reached the site (Google/Meta ad click ids,
     UTM tags, the referring site) so a booking made later, on another page or another
     day, still says where it came from. Before this, only the booking page read the tags,
     so an ad click that landed on the wedding page lost them on the way to Book.
     Kept in this browser only (localStorage), for 90 days, which is how long Google Ads
     accepts a click for conversion import. First touch is kept; last touch is replaced on
     each new tagged or referred visit. Plain in-site navigation and direct visits change
     nothing. Stores a page path and a referrer host, never a full URL or anything about
     the person. Sent nowhere except with a booking. Safe to load more than once. */
  (function () {
    if (window.WaileaVisitSource) return;
    var KEY = 'wp_visit_source';
    var TTL_MS = 90 * 24 * 60 * 60 * 1000;
    var MAX = 255;
    var TAGS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
      'gclid', 'gbraid', 'wbraid', 'gad_source', 'gad_campaignid', 'fbclid', 'msclkid', 'ttclid'];
    var CLICK_IDS = ['gclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'ttclid'];
    // Hosts that are part of the visit, not a source of it: our own sites (and their
    // deploy previews) and the card-payment pages a checkout can bounce through.
    var OWN = /(^|\.)(waileaphoto\.com|mauiminisession\.com|stripe\.com|stripe\.network)$/i;
    var state = null;

    function clip(v) { return String(v).slice(0, MAX); }
    function now() { return Date.now(); }
    function fresh(touch) {
      var t = touch && Date.parse(touch.ts);
      return !!t && now() - t < TTL_MS;
    }
    function clickIdsAllowed() {
      try { return localStorage.getItem('mms-consent') !== 'denied'; } catch (e) { return true; }
    }
    function referrerHost() {
      var host = '';
      try { if (document.referrer) host = new URL(document.referrer).hostname || ''; } catch (e) {}
      if (!host || host === location.hostname || OWN.test(host)) return '';
      return clip(host);
    }
    function readTouch() {
      var params = null;
      try { params = new URLSearchParams(location.search); } catch (e) {}
      var touch = {};
      var tagged = false;
      var allowIds = clickIdsAllowed();
      for (var i = 0; i < TAGS.length; i++) {
        var key = TAGS[i];
        if (!allowIds && CLICK_IDS.indexOf(key) !== -1) continue;
        var value = params && params.get(key);
        if (value) { touch[key] = clip(value); tagged = true; }
      }
      var ref = referrerHost();
      if (ref) touch.referrer = ref;
      if (!tagged && !ref) return null;
      touch.landing_page = clip(location.pathname || '/');
      touch.ts = new Date().toISOString();
      return touch;
    }
    function load() {
      var saved = null;
      try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) {}
      var s = { v: 1 };
      if (saved && typeof saved === 'object') {
        if (fresh(saved.first)) s.first = saved.first;
        if (fresh(saved.last)) s.last = saved.last;
        if (fresh(saved.click)) s.click = saved.click;
        if (fresh(saved.google)) s.google = saved.google;
      }
      return s;
    }
    function capture() {
      if (state) return state;
      state = load();
      var touch = readTouch();
      if (touch) {
        if (!state.first) state.first = touch;
        state.last = touch;
        var click = null;
        for (var i = 0; i < CLICK_IDS.length; i++) {
          if (touch[CLICK_IDS[i]]) { click = click || { ts: touch.ts, landing_page: touch.landing_page }; click[CLICK_IDS[i]] = touch[CLICK_IDS[i]]; }
        }
        if (click) {
          if (touch.gad_campaignid) click.gad_campaignid = touch.gad_campaignid;
          if (touch.utm_campaign) click.utm_campaign = touch.utm_campaign;
          state.click = click;
          // The latest Google ad click is kept apart, so a later Meta or email visit
          // doesn't lose it.
          if (click.gclid || click.gbraid || click.wbraid) state.google = click;
        }
        try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {}
      }
      return state;
    }
    // What the booking widget sends. The flat fields are first touch, in the shape the
    // booking engine has always read; gclid/gbraid/wbraid and click are the latest Google
    // ad click within 90 days (or, with none, the latest other ad click); first/last carry
    // the rest.
    function payload() {
      var s = capture();
      if (!s.first && !s.last && !s.click && !s.google) return null;
      var f = s.first || s.last || {};
      var g = s.google || {};
      return {
        utm_source: f.utm_source || null,
        utm_medium: f.utm_medium || null,
        utm_campaign: f.utm_campaign || null,
        utm_content: f.utm_content || null,
        utm_term: f.utm_term || null,
        click_id: f.gclid || f.gbraid || f.wbraid || f.fbclid || f.msclkid || f.ttclid || null,
        landing_referrer: f.referrer || null,
        landing_page: f.landing_page || null,
        gclid: g.gclid || null,
        gbraid: g.gbraid || null,
        wbraid: g.wbraid || null,
        first: s.first || null,
        last: s.last || null,
        click: s.google || s.click || null,
      };
    }
    window.WaileaVisitSource = { capture: capture, payload: payload };
    try { capture(); } catch (e) {}
  })();
  function captureAttribution() {
    try { return window.WaileaVisitSource ? window.WaileaVisitSource.payload() : null; }
    catch (e) { return null; }
  }
  captureAttribution();

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null) continue; // e.g. disabled: undefined must mean "not disabled", not attribute="undefined"
      if (k === 'class') node.className = v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
    (children || []).forEach((c) => node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c));
    return node;
  }

  function fmtDollars(cents) {
    return `$${(cents / 100).toFixed(2)}`;
  }

  function fmtTime12(value) {
    const [hourText, minute = '00'] = String(value || '').split(':');
    const hour = Number(hourText);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) return value || '';
    if (LANG !== 'en') return new Date(2000, 0, 1, hour, Number(minute) || 0).toLocaleTimeString(LOCALE, { hour: 'numeric', minute: '2-digit' });
    const suffix = hour >= 12 ? 'PM' : 'AM';
    const hour12 = hour % 12 || 12;
    return `${hour12}:${minute} ${suffix}`;
  }

  class BookingWidget {
    constructor() {
      this.overlay = null;
      this.state = null;
    }

    buildDom() {
      this.overlay = el('div', { class: 'wbw-overlay', hidden: 'hidden' }, [
        el('div', { class: 'wbw-modal' }, [
          el('button', { class: 'wbw-close', 'aria-label': T('Close'), onclick: () => this.close() }, ['×']),
          this.header = el('div', {}, [
            el('div', { class: 'wbw-eyebrow' }, [T('BOOK YOUR SESSION')]),
            this.titleEl = el('h1', { class: 'wbw-title' }, ['']),
            this.offerEl = el('p', { class: 'wbw-offer', hidden: 'hidden' }, ['']),
          ]),
          this.stepDate = this.buildDateStep(),
          this.stepDetails = this.buildDetailsStep(),
          this.stepPayment = this.buildPaymentStep(),
          this.stepSuccess = this.buildSuccessStep(),
        ]),
      ]);
      document.body.appendChild(this.overlay);
      this.overlay.addEventListener('click', (e) => { if (e.target === this.overlay) this.close(); });
    }

    buildDateStep() {
      const step = el('div', { class: 'wbw-step' });
      this.monthLabel = el('span', { class: 'wbw-month-label' }, ['']);
      this.prevMonthBtn = el('button', { onclick: () => this.changeMonth(-1) }, [T('‹ Prev')]);
      this.nextMonthBtn = el('button', { onclick: () => this.changeMonth(1) }, [T('Next ›')]);
      const nav = el('div', { class: 'wbw-month-nav' }, [
        this.prevMonthBtn,
        this.monthLabel,
        this.nextMonthBtn,
      ]);
      this.dayGrid = el('div', { class: 'wbw-day-grid' });
      // Reassurance line shown while availability loads. The booking API sleeps when
      // idle, so a first request can take several seconds — a silent blank grid on a
      // phone reads as "broken" and is where people leave.
      this.calendarStatus = el('div', { class: 'wbw-calendar-status', hidden: 'hidden' });
      // Shown instead of a dead grid when a month has no openings at all.
      this.calendarEmpty = el('div', { class: 'wbw-calendar-empty', hidden: 'hidden' });
      this.slotsWrap = el('div', { class: 'wbw-slots' });
      // Sunset time and, where the NWS forecasts that far out, the rain outlook. Past the
      // horizon it swaps to the free-rescheduling promise rather than inventing a number.
      this.conditionsNote = el('div', { class: 'wbw-conditions' });
      this.dateError = el('div', { class: 'wbw-error' });
      this.scarcityNote = el('div', { class: 'wbw-scarcity' });
      // DRAFT (Nov 16): the price appears here, under the chosen time, so the total on the
      // next step is never the first time someone sees it.
      this.datePriceNote = el('div', { class: 'wbw-quote-note wbw-date-price', hidden: 'hidden' });
      // After a date and time are chosen: what is being booked, what it costs in total,
      // what is paid today and what is left. Replaces the one-line price note.
      this.dateSummary = el('div', { class: 'wbw-summary', hidden: 'hidden', 'aria-live': 'polite' });
      // Offered only when a nearby open date really is cheaper, from this month's live prices.
      this.flexHint = el('button', { type: 'button', class: 'wbw-flex-hint', hidden: 'hidden', onclick: () => this.takeFlexDate() });
      this.holdWrap = this.buildHoldRow();
      const nextBtn = el('button', { class: 'wbw-btn', onclick: () => this.goToDetails() }, [T('Continue')]);
      this.galleryPromise = el('div', { class: 'wbw-quote-note wbw-gallery-promise' }, [GALLERY_PROMISE]);
      step.append(
        this.scarcityNote, nav, this.dayGrid, this.calendarStatus, this.calendarEmpty,
        this.slotsWrap, this.datePriceNote, this.dateSummary, this.flexHint, this.conditionsNote, this.dateError, nextBtn, this.holdWrap,
        this.galleryPromise,
        el('div', { class: 'wbw-quote-note' }, [CASH_DISCOUNT_NOTE])
      );
      return step;
    }

    // "Hold this time — free, for 30 minutes." No card, no form: just an email. For the
    // person who wants to check with their spouse and would otherwise close the tab.
    buildHoldRow() {
      this.holdEmailInput = el('input', { type: 'email', name: 'email', autocomplete: 'email', autocapitalize: 'off', inputmode: 'email', placeholder: 'you@example.com', class: 'wbw-hold-email' });
      this.holdBtn = el('button', {
        class: 'wbw-btn wbw-btn-secondary wbw-hold-btn',
        onclick: () => this.placeHold(),
      }, [T('Hold this time free for {minutes} minutes', { minutes: FREE_HOLD_MINUTES })]);
      this.holdStatus = el('div', { class: 'wbw-hold-status' });
      this.holdForm = el('div', { class: 'wbw-hold-form' }, [
        el('div', { class: 'wbw-hold-prompt' }, [T('Need to check with someone first?')]),
        this.holdEmailInput,
        this.holdBtn,
      ]);
      return el('div', { class: 'wbw-hold' }, [this.holdForm, this.holdStatus]);
    }

    buildDetailsStep() {
      const step = el('div', { class: 'wbw-step', hidden: 'hidden' });
      this.partySizeInput = el('input', { type: 'number', inputmode: 'numeric', min: '1', max: '20', value: '2', oninput: () => this.refreshQuote() });
      this.partySizeHint = el('div', { class: 'wbw-hint', hidden: 'hidden' }, [T('15 guests included, $20 each after. Beach weddings: up to 30 guests. Private property: up to 100.')]);
      const partyField = el('div', { class: 'wbw-field' }, [el('label', {}, [T('Party size')]), this.partySizeInput, this.partySizeHint]);

      this.addonInputs = {};
      this.addonRows = {};
      const addonsWrap = el('div', { class: 'wbw-addons' });
      ADDON_DEFS.forEach((a) => {
        const input = el('input', { type: 'checkbox', onchange: () => this.refreshQuote() });
        this.addonInputs[a.slug] = input;
        const children = [input, a.label];
        if (a.priceLabel) children.push(el('span', { class: 'wbw-addon-price' }, [a.priceLabel]));
                if (a.learnMoreUrl) {
                            // stopPropagation so tapping this link doesn't also toggle the parent
                            // <label>'s checkbox — it opens in a new tab, so the booking modal the
                            // person is mid-checkout in is never touched or lost.
                            children.push(el('a', {
                                          href: a.learnMoreUrl,
                                          target: '_blank',
                                          rel: 'noopener',
                                          class: 'wbw-addon-learn-more',
                                          onclick: (e) => e.stopPropagation(),
                            }, [T('Learn more')]));
                }
        const addonRow = el('label', { class: 'wbw-addon' }, children);
        this.addonRows[a.slug] = addonRow;
        addonsWrap.appendChild(addonRow);
      });

      // name/autocomplete let a phone offer the contact card instead of making people type
      // (Dec 21, 2026). Without them iOS and Chrome autofill stay silent in this form.
      this.nameInput = el('input', { type: 'text', name: 'name', autocomplete: 'name', autocapitalize: 'words', placeholder: T('Full name') });
      this.emailInput = el('input', {
        type: 'email',
        name: 'email',
        autocomplete: 'email',
        autocapitalize: 'off',
        autocorrect: 'off',
        spellcheck: 'false',
        inputmode: 'email',
        placeholder: 'you@example.com',
        // Capture the lead the moment we have a usable email, before payment, so someone
        // who abandons from here is recoverable instead of invisible.
        onblur: () => this.captureLead(),
      });
      this.phoneInput = el('input', { type: 'tel', name: 'tel', autocomplete: 'tel', inputmode: 'tel', placeholder: '(808) 555-1234' });
      // Defaults checked — this is a day-of logistics reminder (location, map link), not
      // marketing, but it's still opt-in and easy to uncheck for anyone who'd rather not.
      this.smsOptInCheckbox = el('input', { type: 'checkbox', checked: true });

      this.celebratingInput = el('input', { type: 'text', placeholder: T('Anniversary, Honeymoon, Maternity, Graduation… (optional)') });
      // Optional note with a visible count, so nobody is cut off without knowing why.
      this.specialRequestsInput = el('textarea', {
        id: 'wbw-special-requests',
        name: 'special-requests',
        rows: '4',
        maxlength: String(SPECIAL_REQUESTS_MAX),
        autocomplete: 'off',
        'aria-describedby': 'wbw-special-requests-count',
        placeholder: T('Anything you would like us to know before your session'),
        oninput: () => this.updateSpecialRequestsCount(),
      });
      this.specialRequestsCount = el('div', { id: 'wbw-special-requests-count', style: 'font-size:12px;line-height:1;color:#666;text-align:right;' }, []);
      this.updateSpecialRequestsCount();
      this.floristContactCheckbox = el('input', {
        type: 'checkbox',
        onchange: () => { if (this.floristContactCheckbox.checked) this.trackStep('booking_florist_requested'); },
      });
      // Flowers sit in plain view (Nov 27, 2026). Folding them into the optional extras line
      // on Nov 16 cut florist requests sharply. One optional tick, not a field, so it doesn't
      // lengthen the form. Proposals, weddings, babymoons and Family Legacy get the
      // highlighted version, as does anyone who types a celebration into the occasion box.
      this.floristText = el('span', {}, []);
      this.floristRow = el('label', { class: 'wbw-florist' }, [
        this.floristContactCheckbox,
        el('img', { src: 'https://waileaphoto.com/assets/florist-thumb.jpg', alt: '', width: '56', height: '56', loading: 'lazy', onerror: (e) => { e.target.hidden = true; } }),
        this.floristText,
      ]);
      this.celebratingInput.addEventListener('input', () => {
        if (/anniversar|honeymoon|propos|engag|birthday|wedding|vow|maternity|babymoon|graduat|retire/i.test(this.celebratingInput.value)) {
          this.floristRow.classList.add('wbw-florist-featured');
        }
      });

      // One plain line plus a link, in place of the scrollable liability box that used to
      // sit directly above the card field.
      this.policyBox = el('div', { class: 'wbw-policy-summary' }, [
        POLICY_SUMMARY,
        ' ',
        el('a', { href: POLICY_URL, target: '_blank', rel: 'noopener' }, [T('Read them now')]),
      ]);
      this.policyCheckbox = el('input', { type: 'checkbox' });
      this.windPolicyCheckbox = el('input', { type: 'checkbox' });
      this.textConfirmCheckbox = el('input', { type: 'checkbox' });
      this.textConfirmRow = el('label', { class: 'wbw-policy-agree' }, [
        this.textConfirmCheckbox,
        ' ' + T('One of our team will be assigned to you, and your photographer will text you to confirm in case of any last-minute changes. Please have your phone charged and respond to their text — otherwise the photographer will assume you are a no-show.'),
      ]);
      this.sunrisePunctualityCheckbox = el('input', { type: 'checkbox' });
      this.sunrisePunctualityRow = el('label', { class: 'wbw-policy-agree' }, [
        this.sunrisePunctualityCheckbox,
        ' ' + T('I acknowledge that I must arrive on time. Sessions are not extended due to tardiness, late sleeping teenagers or slow valet service.'),
      ]);

      this.quoteBox = el('div', { class: 'wbw-quote' });
      this.detailsError = el('div', { class: 'wbw-error' });

      // Add-ons collapse behind a single line. The $199 double-sunset and the free Leica
      // upgrade are real money and stay available at the buying moment — they just no
      // longer cost five rows of reading before someone can reach the card field.
      this.addonsDetails = el('details', { class: 'wbw-addons-collapsed' }, [
        el('summary', {}, [T('Add an upgrade?') + ' ', el('span', { class: 'wbw-addons-hint' }, [T('optional')])]),
        addonsWrap,
      ]);

      // DRAFT (Nov 16): shorter form. GA4, Nov 9-15: 47 people saw this step, 16 reached the
      // card page, and almost none typed an email first, so people leave on sight of a long
      // form. Only what's needed to book stays open (name, email, phone, party size, the
      // price and one policy tick). The occasion, florist offer and upgrades fold into one
      // optional line; they are still sent with the booking exactly as before.
      this.extrasDetails = el('details', { class: 'wbw-addons-collapsed wbw-extras' }, [
        el('summary', {}, [T('Celebrating something, or want an upgrade?') + ' ', el('span', { class: 'wbw-addons-hint' }, [T('optional')])]),
        el('div', { class: 'wbw-field' }, [el('label', {}, [T('What are you celebrating?')]), this.celebratingInput]),
        addonsWrap,
      ]);

      this.detailsSummary = el('div', { class: 'wbw-summary wbw-summary-compact' });
      // Shown when a link opened straight on this step, so the calendar is one tap away.
      this.changeTimeLink = el('button', { type: 'button', class: 'wbw-flex-hint', hidden: 'hidden', onclick: () => this.showStep('date') }, [T('Change the date or time')]);
      step.append(
        this.detailsSummary,
        this.changeTimeLink,
        el('div', { class: 'wbw-field' }, [el('label', {}, [T('Name')]), this.nameInput]),
        el('div', { class: 'wbw-field' }, [el('label', {}, [T('Email')]), this.emailInput]),
        el('div', { class: 'wbw-field' }, [el('label', {}, [T('Phone')]), this.phoneInput]),
        partyField,
        this.quoteBox,
        this.floristRow,
        this.extrasDetails,
        // In plain view, not inside the optional extras line, so clients see they can ask.
        el('div', { class: 'wbw-field' }, [
          el('label', { for: 'wbw-special-requests' }, [`${T('Notes or special requests')} (${T('optional')})`]),
          this.specialRequestsInput,
          this.specialRequestsCount,
        ]),
        el('label', { class: 'wbw-policy-agree' }, [this.smsOptInCheckbox, ' ' + T('Text me a reminder with directions a few hours before my session.')]),
        el('div', { class: 'wbw-field' }, [
          this.policyBox,
          // One tick instead of two (Nov 2026): 24 of 62 people who started a booking were
          // stopped by a required checkbox. The text-reply commitment is still stated in
          // full and still recorded as acknowledged.
          this.policyRow = el('label', { class: 'wbw-policy-agree' }, [
            this.policyCheckbox,
            ' ' + T('I agree to the session policies.') + ' ' + T('One of our team will be assigned to you, and your photographer will text you to confirm in case of any last-minute changes. Please have your phone charged and respond to their text — otherwise the photographer will assume you are a no-show.'),
          ]),
          this.windPolicyRow = el('label', { class: 'wbw-policy-agree' }, [this.windPolicyCheckbox, ' ' + WIND_POLICY_TEXT]),
          this.sunrisePunctualityRow,
        ]),
        this.detailsError,
        el('div', { style: 'display:flex;gap:10px;' }, [
          el('button', { class: 'wbw-btn wbw-btn-secondary', onclick: () => this.showStep('date') }, [T('Back')]),
          el('button', { class: 'wbw-btn', onclick: (e) => this.goToPayment(e) }, [T('Continue to Payment')]),
        ])
      );
      return step;
    }

    updateSpecialRequestsCount() {
      const used = this.specialRequestsInput.value.length;
      this.specialRequestsCount.textContent = `${used} / ${SPECIAL_REQUESTS_MAX}`;
      this.specialRequestsCount.style.fontWeight = used >= SPECIAL_REQUESTS_MAX ? '700' : '400';
    }

    buildPaymentStep() {
      const step = el('div', { class: 'wbw-step', hidden: 'hidden' });
      this.paymentSummary = el('div', { class: 'wbw-quote' });
      this.holdNotice = el('div', { class: 'wbw-quote-note', style: 'margin:12px 0;font-weight:700;' });
      this.holdCountdown = el('div', { class: 'wbw-due-today', style: 'margin-bottom:14px;' });
      this.cardElementWrap = el('div', { id: 'wbw-card-element' });
      this.payError = el('div', { class: 'wbw-error' });
      this.payBtn = el('button', { class: 'wbw-btn', onclick: () => this.submitPayment() }, [T('Pay {amount} Deposit', { amount: fmtDollars(DEFAULT_DEPOSIT_CENTS) })]);
      step.append(
        this.paymentSummary,
        this.holdNotice,
        this.holdCountdown,
        this.cardElementWrap,
        this.payError,
        el('div', { style: 'display:flex;gap:10px;' }, [
          el('button', { class: 'wbw-btn wbw-btn-secondary', onclick: () => this.showStep('details') }, [T('Back')]),
          this.payBtn,
        ])
      );
      return step;
    }

    buildSuccessStep() {
      const step = el('div', { class: 'wbw-step', hidden: 'hidden' });
      this.successBody = el('div', { class: 'wbw-success' });
      step.appendChild(this.successBody);
      return step;
    }

    showStep(name) {
      for (const s of ['date', 'details', 'payment', 'success']) {
        this[`step${s[0].toUpperCase()}${s.slice(1)}`].hidden = s !== name;
      }
    }

    open(slug, name, preselect = null) {
      const requestedDate = preselect?.date || null;
      const requestedMonth = requestedDate ? new Date(`${requestedDate}T12:00:00`) : new Date();
      this.state = {
        slug, name, month: requestedMonth, selectedDate: null, selectedSlot: null,
        preselect: requestedDate ? { date: requestedDate, startTime: preselect.startTime || null, toDetails: preselect.toDetails === true } : null,
        bookingId: null, bookingReference: null, clientSecret: null,
        purchased: false, abandonTracked: false,
      };
      if (!this.overlay) this.buildDom();
      clearInterval(this.holdTimer);
      ADDON_DEFS.forEach((addon) => {
        const applies = !addon.sessionSlugs || addon.sessionSlugs.includes(slug);
        this.addonRows[addon.slug].hidden = !applies;
        // ?addon=dream_lens (from the Dream Lens page) arrives with that upgrade already ticked
        this.addonInputs[addon.slug].checked = applies && PRESELECTED_ADDONS.includes(addon.slug);
      });
      if (this.extrasDetails && ADDON_DEFS.some((a) => this.addonInputs[a.slug].checked)) this.extrasDetails.open = true;
      this.sunrisePunctualityRow.hidden = slug !== 'sunrise-max';
      this.sunrisePunctualityCheckbox.checked = false;
      // Weddings include 15 guests and take up to 100; other sessions stay at 20.
      this.partySizeInput.max = (slug === 'wedding-elopement' || slug === 'elopement-photography') ? '100' : '20';
      // A booking link made for a party (e.g. by someone's AI assistant) arrives with its size.
      const wantedParty = Number(preselect?.partySize);
      if (Number.isInteger(wantedParty) && wantedParty >= 1 && wantedParty <= Number(this.partySizeInput.max)) this.partySizeInput.value = String(wantedParty);
      const weddingSession = slug === 'wedding-elopement' || slug === 'elopement-photography';
      this.partySizeHint.hidden = !weddingSession;
      this.galleryPromise.textContent = weddingSession ? WEDDING_GALLERY_PROMISE : GALLERY_PROMISE;
      this.textConfirmCheckbox.checked = false;
      this.floristContactCheckbox.checked = false;
      const flowerSession = ['surprise-proposal', 'wedding-elopement', 'elopement-photography', 'babymoon', 'family-legacy'].includes(slug);
      this.floristRow.classList.toggle('wbw-florist-featured', flowerSession);
      this.floristText.replaceChildren(
        el('strong', {}, [slug === 'wedding-elopement'
          ? T('Want more flowers than the included bouquet and leis?')
          : T('Add fresh flowers from Mya, our florist')]),
        el('br'),
        el('span', { class: 'wbw-florist-sub' }, [slug === 'wedding-elopement'
          ? T('Mya will contact you about extra leis, haku or arrangements. Needs 48 hours notice.')
          : T('Leis, haku flower crowns and bouquets that look beautiful in photos. Tick the box and Mya will contact you. Needs 48 hours notice.')]),
      );
      this.celebratingInput.value = '';
      this.specialRequestsInput.value = '';
      this.updateSpecialRequestsCount();
      this.policyCheckbox.checked = false;
      this.windPolicyCheckbox.checked = false;
      if (this.addonsDetails) this.addonsDetails.open = false;
      if (this.extrasDetails) this.extrasDetails.open = false;
      if (this.datePriceNote) this.datePriceNote.innerHTML = '';
      if (this.dateSummary) { this.dateSummary.innerHTML = ''; this.dateSummary.hidden = true; }
      if (this.flexHint) this.flexHint.hidden = true;
      this.holdForm.hidden = false;
      this.holdStatus.textContent = '';
      this.holdStatus.classList.remove('wbw-hold-error');
      this.scarcityNote.innerHTML = '';
      this.conditionsNote.innerHTML = '';
      clearInterval(this.freeHoldTimer);
      this.titleEl.textContent = name;
      // Wedding bookings repeat the package and price the ads and pages promise.
      const offer = {
        'wedding-elopement': T('Maui beach wedding package · $2,995 all-inclusive, tax included · $100 deposit today'),
        'elopement-photography': T('Elopement photography · from $995 · $100 deposit today'),
      }[slug];
      this.offerEl.textContent = offer || '';
      this.offerEl.hidden = !offer;
      this.showStep('date');
      this.dateError.textContent = '';
      this.overlay.hidden = false;
      this.state.journey = { id: newJourneyId(), device: deviceClass(), source: journeySource() };
      if (typeof window.waileaTrack === 'function') {
        window.waileaTrack('booking_start', { booking_system: 'wailea', session_type: slug, site: location.hostname, device_class: this.state.journey.device, journey_id: this.state.journey.id });
      }
      this.loadMonth();
      this.armConciergeNudge();
    }

    close() {
      this.trackAbandoned('closed_widget');
      clearInterval(this.holdTimer);
      clearInterval(this.freeHoldTimer);
      clearTimeout(this.conciergeTimer);
      if (this.overlay) this.overlay.hidden = true;
    }

    // --- free 30-minute slot hold -------------------------------------
    // Distinct from startHoldCountdown() above, which drives the 15-minute PAYMENT hold
    // once a booking row and Stripe intent already exist. This one sits earlier in the
    // funnel: no card, no form, just an email holding the slot while someone decides.

    async placeHold() {
      this.holdStatus.textContent = '';
      this.holdStatus.classList.remove('wbw-hold-error');
      if (!this.state.selectedDate || !this.state.selectedSlot) {
        this.holdStatus.textContent = T('Pick a date and time above first, then we can hold it.');
        this.holdStatus.classList.add('wbw-hold-error');
        return;
      }
      const email = String(this.holdEmailInput.value || '').trim();
      if (!EMAIL_RE.test(email)) {
        this.holdStatus.textContent = T('Enter a valid email and we’ll hold this time for you.');
        this.holdStatus.classList.add('wbw-hold-error');
        return;
      }
      const original = this.holdBtn.textContent;
      this.holdBtn.disabled = true;
      this.holdBtn.textContent = T('Holding…');
      try {
        const result = await api('POST', '/api/holds', {
          sessionType: this.state.slug,
          date: this.state.selectedDate,
          startTime: this.state.selectedSlot.startTime,
          email,
          attribution: captureAttribution() || undefined,
        });
        this.state.freeHold = result.hold;
        this.state.holdEmail = email;
        this.holdForm.hidden = true;
        this.startFreeHoldCountdown();
        this.trackStep('booking_hold_placed');
      } catch (err) {
        this.holdStatus.textContent = err.message;
        this.holdStatus.classList.add('wbw-hold-error');
      } finally {
        this.holdBtn.disabled = false;
        this.holdBtn.textContent = original;
      }
    }

    startFreeHoldCountdown() {
      clearInterval(this.freeHoldTimer);
      const render = () => {
        const hold = this.state?.freeHold;
        if (!hold) return;
        const msLeft = new Date(hold.expiresAt).getTime() - Date.now();
        if (msLeft <= 0) {
          clearInterval(this.freeHoldTimer);
          this.state.freeHold = null;
          this.holdForm.hidden = false;
          this.holdStatus.textContent = T('Your hold has expired — the time is open to everyone again.');
          this.loadMonth();
          return;
        }
        const mins = Math.floor(msLeft / 60000);
        const secs = Math.floor((msLeft % 60000) / 1000);
        this.holdStatus.textContent = T('Held for you — {time} left. No card needed yet.', { time: `${mins}:${String(secs).padStart(2, '0')}` });
      };
      render();
      this.freeHoldTimer = setInterval(render, 1000);
    }

    // Fires on email blur. Entirely best-effort: losing a lead record is a far smaller
    // problem than blocking a booking, so every failure here is swallowed.
    async captureLead() {
      const email = String(this.emailInput.value || '').trim();
      if (!EMAIL_RE.test(email)) return;
      if (this.state?.leadCapturedFor === email) return;
      try {
        await api('POST', '/api/leads', {
          sessionType: this.state.slug,
          date: this.state.selectedDate,
          startTime: this.state.selectedSlot?.startTime,
          email,
          name: this.nameInput.value || undefined,
          phone: this.phoneInput.value || undefined,
          partySize: Number(this.partySizeInput.value) || undefined,
          quotedTotalCents: this.state.lastQuote?.totalCents || undefined,
          attribution: captureAttribution() || undefined,
        });
        this.state.leadCapturedFor = email;
      } catch (err) { /* deliberately silent */ }
    }

    // Scarcity drawn from real inventory. The "one session per evening" line only appears
    // when capacity genuinely is one, and the count of open evenings is whatever the
    // calendar actually shows — if it says three, there are three.
    renderScarcity(scarcity) {
      if (!this.scarcityNote) return;
      this.scarcityNote.innerHTML = '';
      if (!scarcity) return;
      const parts = [];
      if (Number(scarcity.sessionsPerEvening) === 1) parts.push(T('We photograph one session per evening.'));
      const open = Number(scarcity.openDaysThisMonth);
      if (Number.isFinite(open) && open > 0) {
        const monthName = this.state.month.toLocaleDateString(LOCALE, { month: 'long' });
        parts.push(open === 1
          ? T('{n} evening still open in {month}.', { n: open, month: monthName })
          : T('{n} evenings still open in {month}.', { n: open, month: monthName }));
      }
      if (parts.length) this.scarcityNote.appendChild(el('span', {}, [parts.join(' ')]));
    }

    async loadConditions(month) {
      this.state.conditions = null;
      this.renderConditionsForSelectedDate();
      try {
        const data = await api('GET', `/api/date-conditions?month=${month}`);
        if (!this.state || String(data.month) !== month) return;
        this.state.conditions = data;
        this.renderConditionsForSelectedDate();
      } catch (err) {
        // A forecast failure must never disturb the booking flow.
      }
    }

    renderConditionsForSelectedDate() {
      if (!this.conditionsNote) return;
      this.conditionsNote.innerHTML = '';
      const date = this.state?.selectedDate;
      const data = this.state?.conditions;
      if (!date || !data) return;
      const day = (data.days || []).find((d) => d.date === date);
      if (!day) return;
      const pretty = new Date(`${date}T12:00:00`).toLocaleDateString(LOCALE, { month: 'short', day: 'numeric' });
      const head = T('{date} — official sunset is {time}', { date: pretty, time: fmtTime12Safe(day.sunset) });
      if (day.beyondForecast || !day.forecast) {
        this.conditionsNote.append(
          el('div', { class: 'wbw-conditions-line' }, [head]),
          el('div', { class: 'wbw-conditions-note' }, [T(data.beyondForecastNote)])
        );
        return;
      }
      const bits = [head];
      if (Number.isFinite(day.forecast.rainChance)) bits.push(T('{pct}% chance of rain', { pct: day.forecast.rainChance }));
      const wind = describeWind(day.forecast);
      if (wind) bits.push(wind);
      // The short forecast is National Weather Service English; only shown in English.
      if (day.forecast.shortForecast && LANG === 'en') bits.push(String(day.forecast.shortForecast).toLowerCase());
      this.conditionsNote.appendChild(el('div', { class: 'wbw-conditions-line' }, [bits.join(' · ')]));
    }

    // If someone has the widget open a while without getting anywhere, offer the Concierge
    // rather than letting them quietly leave.
    armConciergeNudge() {
      clearTimeout(this.conciergeTimer);
      if (this.state) this.state.conciergeNudged = false;
      this.conciergeTimer = setTimeout(() => {
        if (!this.state || this.state.conciergeNudged) return;
        if (this.state.selectedSlot) return; // mid-decision isn't stuck
        if (this.overlay?.hidden) return;
        this.state.conciergeNudged = true;
        this.showConciergeNudge();
      }, 60000);
    }

    showConciergeNudge() {
      if (this.conciergeNudgeEl) return;
      const openConcierge = () => {
        this.dismissConciergeNudge();
        if (typeof window.WaileaConcierge?.open === 'function') return window.WaileaConcierge.open();
        if (typeof window.openConcierge === 'function') return window.openConcierge();
        const launcher = document.querySelector('[data-concierge-open], .concierge-launcher, #concierge-launcher, .concierge-fab');
        if (launcher) launcher.click();
      };
      this.conciergeNudgeEl = el('div', { class: 'wbw-concierge-nudge' }, [
        el('span', {}, [T('Questions before you pick a date? We can check the weather and open times.')]),
        el('button', { class: 'wbw-btn wbw-btn-secondary', onclick: openConcierge }, [T('Ask the Concierge')]),
        el('button', { class: 'wbw-nudge-dismiss', 'aria-label': T('Dismiss'), onclick: () => this.dismissConciergeNudge() }, ['×']),
      ]);
      this.stepDate.appendChild(this.conciergeNudgeEl);
    }

    dismissConciergeNudge() {
      this.conciergeNudgeEl?.remove();
      this.conciergeNudgeEl = null;
    }

    startHoldCountdown(expiresAt, resumed) {
      clearInterval(this.holdTimer);
      this.state.holdExpiresAt = expiresAt;
      this.state.holdExpired = false;
      this.payBtn.disabled = false;
      this.payError.textContent = '';
      this.holdNotice.textContent = resumed
        ? T('You already started this booking. Continue payment below—your original reservation is still active.')
        : T('This session is reserved for you while you complete payment.');
      const update = () => {
        const remainingSeconds = Math.max(0, Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 1000));
        const minutes = Math.floor(remainingSeconds / 60);
        const seconds = String(remainingSeconds % 60).padStart(2, '0');
        this.holdCountdown.textContent = remainingSeconds
          ? T('Time remaining to complete payment: {time}', { time: `${minutes}:${seconds}` })
          : T('This payment hold has expired.');
        if (!remainingSeconds) {
          clearInterval(this.holdTimer);
          this.state.holdExpired = true;
          this.payBtn.disabled = true;
          this.payError.textContent = T('Your 15-minute hold expired. Go back and select the session again to start a new booking.');
        }
      };
      update();
      this.holdTimer = setInterval(update, 1000);
    }

    changeMonth(delta) {
      this.state.month = new Date(this.state.month.getFullYear(), this.state.month.getMonth() + delta, 1);
      this.state.selectedDate = null;
      this.state.selectedSlot = null;
      this.loadMonth();
    }

    renderDayHeads() {
      const heads = LANG === 'en' ? ['S', 'M', 'T', 'W', 'T', 'F', 'S']
        : Array.from({ length: 7 }, (_, i) => new Date(2023, 0, 1 + i).toLocaleDateString(LOCALE, { weekday: 'narrow' }).toUpperCase());
      heads.forEach((d) => this.dayGrid.appendChild(el('div', { class: 'wbw-day-head' }, [d])));
    }

    // Placeholder cells so the calendar has shape the instant the widget opens, instead
    // of an empty box while the availability request is in flight.
    renderCalendarSkeleton() {
      this.dayGrid.innerHTML = '';
      this.renderDayHeads();
      for (let i = 0; i < 35; i++) this.dayGrid.appendChild(el('div', { class: 'wbw-day-skeleton' }));
    }

    setCalendarBusy(busy) {
      if (this.prevMonthBtn) this.prevMonthBtn.disabled = busy;
      if (this.nextMonthBtn) this.nextMonthBtn.disabled = busy;
    }

    async loadMonth() {
      const y = this.state.month.getFullYear();
      const monthNum = this.state.month.getMonth() + 1;
      const m = String(monthNum).padStart(2, '0');
      // Guards against out-of-order responses when someone taps Next twice quickly: only
      // the most recent request is allowed to paint.
      const token = (this.loadToken = (this.loadToken || 0) + 1);

      this.monthLabel.textContent = this.state.month.toLocaleDateString(LOCALE, { month: 'long', year: 'numeric' });
      this.slotsWrap.innerHTML = '';
      this.dateError.textContent = '';
      this.calendarEmpty.hidden = true;
      this.calendarEmpty.innerHTML = '';
      this.renderCalendarSkeleton();
      this.setCalendarBusy(true);
      this.calendarStatus.textContent = T('Checking availability…');
      this.calendarStatus.hidden = false;
      const hintTimer = setTimeout(() => {
        if (this.loadToken === token) {
          this.calendarStatus.textContent = T('Still checking. This can take up to a minute, and the calendar will appear by itself.');
        }
      }, COLD_START_HINT_MS);

      let data;
      try {
        data = await fetchAvailabilityPatiently(this.state.slug, y, monthNum, () => this.loadToken === token && !this.overlay.hidden);
      } catch (err) {
        clearTimeout(hintTimer);
        if (this.loadToken !== token || this.overlay.hidden) return;
        this.setCalendarBusy(false);
        this.calendarStatus.hidden = true;
        this.showCalendarError();
        this.trackStep('booking_calendar_error');
        return;
      }
      clearTimeout(hintTimer);
      if (this.loadToken !== token) return;
      this.setCalendarBusy(false);
      this.calendarStatus.hidden = true;

      this.dayGrid.innerHTML = '';
      this.renderDayHeads();

      if (data.bookingMode === 'manual') {
        this.dateError.textContent = T(data.message);
        this.trackStep('booking_manual_only');
        return;
      }

      if (monthHasOpenings(data)) { this.trackStep('booking_calendar_view'); this.journeyStep('calendar_view'); }
      this.renderScarcity(data.scarcity);
      // Conditions load alongside the grid rather than blocking it — the calendar should
      // never wait on a National Weather Service round trip.
      this.loadConditions(`${y}-${m}`);

      const firstDay = new Date(y, this.state.month.getMonth(), 1).getDay();
      for (let i = 0; i < firstDay; i++) this.dayGrid.appendChild(el('div', { class: 'wbw-day-empty' }));

      data.days.forEach((day) => {
        const isPast = !!day.past;
        const hasSlots = day.slots.length > 0;
        const dayNum = Number(day.date.split('-')[2]);
        const btn = el('button', {
          class: `wbw-day${hasSlots && !isPast ? ' wbw-available' : ''}${isPast ? ' wbw-day-past' : ''}`,
          disabled: (hasSlots && !isPast) ? undefined : 'disabled',
          title: isPast ? T('This date has passed') : (hasSlots ? undefined : T('Sold out')),
          'data-date': day.date,
          onclick: (e) => this.selectDate(day, e),
        }, (hasSlots && !isPast)
          ? [el('span', { class: 'wbw-day-num' }, [String(dayNum)]), el('span', { class: 'wbw-day-price' }, [])]
          : [String(dayNum)]);
        if (isPast || !hasSlots) btn.disabled = true;
        this.dayGrid.appendChild(btn);
      });
      this.state.monthData = data;
      rememberDeposit(this.state.slug, data.depositCents);
      this.paintPrices(data, token);

      if (this.state.preselect && this.state.preselect.date.startsWith(`${y}-${m}`)) {
        const requested = this.state.preselect;
        this.state.preselect = null;
        const day = data.days.find((candidate) => candidate.date === requested.date);
        const dayButton = Array.from(this.dayGrid.querySelectorAll('.wbw-day')).find((button) => button.getAttribute('data-date') === requested.date);
        const slot = day?.slots?.find((candidate) => !requested.startTime || candidate.startTime === requested.startTime);
        if (day && dayButton && slot) {
          this.selectDate(day, { target: dayButton }, slot.startTime);
          // The time was already chosen in the person's AI assistant, so go straight on.
          if (requested.toDetails && requested.startTime) this.goToDetails({ arrived: true });
        } else {
          this.dateError.textContent = T('That opening was just filled. Please choose another available date and time.');
          this.trackStep('booking_preselect_unavailable');
        }
      }

      // A month with nothing open used to render as a grid of greyed-out numbers, which
      // looks broken rather than busy. Say so plainly and offer the next real opening.
      if (!monthHasOpenings(data)) {
        this.trackStep('booking_no_availability');
        this.showEmptyMonth(token);
      }
    }

    showCalendarError() {
      this.dayGrid.innerHTML = '';
      this.renderDayHeads();
      this.calendarEmpty.innerHTML = '';
      this.calendarEmpty.hidden = false;
      this.calendarEmpty.append(
        el('div', { class: 'wbw-calendar-empty-title' }, [T("We couldn't load the calendar.")]),
        el('div', { class: 'wbw-calendar-empty-sub' }, [T('This is usually a brief hiccup on our end, not your connection.')]),
        el('button', { class: 'wbw-btn wbw-btn-secondary wbw-jump-btn', onclick: () => this.loadMonth() }, [T('Try again')]),
        el('div', { class: 'wbw-calendar-empty-sub' }, [T('Still stuck? Email photo@waileaphoto.com and we\'ll book you by hand.')]),
      );
    }

    async showEmptyMonth(token) {
      const monthName = this.state.month.toLocaleDateString(LOCALE, { month: 'long' });
      this.calendarEmpty.innerHTML = '';
      this.calendarEmpty.hidden = false;
      this.calendarEmpty.appendChild(
        el('div', { class: 'wbw-calendar-empty-title' }, [T('{month} is fully booked.', { month: monthName })])
      );
      const searching = el('div', { class: 'wbw-calendar-empty-sub' }, [T('Finding the next opening…')]);
      this.calendarEmpty.appendChild(searching);

      const next = await this.findNextOpening();
      if (this.loadToken !== token) return; // they navigated on while we were looking

      if (!next) {
        searching.textContent = T('Nothing open in the next six months. Email photo@waileaphoto.com and we\'ll find you a time.');
        return;
      }
      searching.remove();
      const pretty = new Date(`${next.date}T12:00:00`)
        .toLocaleDateString(LOCALE, { weekday: 'long', month: 'long', day: 'numeric' });
      this.calendarEmpty.appendChild(el('button', {
        class: 'wbw-btn wbw-btn-secondary wbw-jump-btn',
        onclick: () => this.jumpToOpening(next),
      }, [T('Next opening: {date} →', { date: pretty })]));
    }

    // Walks forward a month at a time until it finds a date with slots. Only ever runs
    // when the current month is empty, so the extra requests cost nothing in the normal case.
    async findNextOpening() {
      const y = this.state.month.getFullYear();
      const monthIndex = this.state.month.getMonth();
      for (let i = 1; i <= MAX_LOOKAHEAD_MONTHS; i++) {
        const probe = new Date(y, monthIndex + i, 1);
        let data;
        try {
          data = await fetchAvailability(this.state.slug, probe.getFullYear(), probe.getMonth() + 1);
        } catch (err) {
          continue; // one bad month shouldn't end the search
        }
        const day = (data.days || []).find((d) => !d.past && d.slots.length > 0);
        if (day) return { date: day.date, month: probe };
      }
      return null;
    }

    jumpToOpening(next) {
      this.state.month = next.month;
      this.state.selectedDate = null;
      this.state.selectedSlot = null;
      // Preselect so the client lands on the date with its first time already chosen —
      // one tap from an empty month to a bookable slot.
      this.state.preselect = { date: next.date, startTime: null };
      this.loadMonth();
    }

    selectDate(day, e, preferredStartTime = null) {
      this.state.selectedDate = day.date;
      this.state.selectedSlot = null;
      this.state.priceAboveList = false;
      this.state.price = null;
      this.trackStep('booking_date_selected');
      this.journeyStep('date_selected');
      this.renderConditionsForSelectedDate();
      Array.from(this.dayGrid.children).forEach((c) => c.classList.remove('wbw-selected'));
      // The date cell now holds a number and a price, so a tap can land on either span.
      const dayBtn = this.dayGrid.querySelector(`[data-date="${day.date}"]`) || e?.target;
      dayBtn?.classList?.add('wbw-selected');
      this.state.selectedDay = day;
      if (this.dateSummary) { this.dateSummary.innerHTML = ''; this.dateSummary.hidden = true; }
      this.renderFlexHint();
      this.slotsWrap.innerHTML = '';
      day.slots.forEach((slot) => {
        const btn = el('button', {
          class: 'wbw-slot-btn',
          onclick: (e) => {
            this.state.selectedSlot = slot;
            // Told apart because most dates have one start time that is chosen for the
            // visitor: an automatic selection is not evidence that anyone engaged.
            const auto = this.autoSelectingTime === true;
            this.state.timeSelection = auto ? 'auto' : 'manual';
            this.trackStep('booking_time_selected');
            this.trackStep(auto ? 'booking_time_auto_selected' : 'booking_time_manual_selected');
            this.journeyStep(auto ? 'time_auto' : 'time_manual');
            this.previewPrice();
            Array.from(this.slotsWrap.children).forEach((c) => c.classList.remove('wbw-selected'));
            (e.currentTarget || e.target.closest('.wbw-slot-btn') || e.target).classList.add('wbw-selected');
            this.renderDateSummary(slot.price ? slot.price.totalCents : null);
            this.renderFlexHint();
          },
        }, [
          `${fmtTime12(slot.startTime)} – ${fmtTime12(slot.endTime)}`,
          // The exact total for this time, beside it.
          el('span', { class: 'wbw-slot-price', 'data-start': slot.startTime }, [slot.price ? ` · ${fmtDollarsShort(slot.price.totalCents)}` : '']),
        ]);
        this.slotsWrap.appendChild(btn);
        if (preferredStartTime && slot.startTime === preferredStartTime) { this.autoSelectingTime = true; try { btn.click(); } finally { this.autoSelectingTime = false; } }
      });
      // Most dates have exactly one start time (set by the sun). Choose it so Continue
      // works straight away instead of stopping people with "pick a time".
      if (!this.state.selectedSlot && day.slots.length === 1 && this.slotsWrap.firstChild) {
        this.autoSelectingTime = true;
        try { this.slotsWrap.firstChild.click(); } finally { this.autoSelectingTime = false; }
      }
    }

    // arrived: a booking link chose the time, so nobody pressed Continue. The funnel report
    // reads the steps in order, so the step is still sent there, marked as not a click.
    goToDetails({ arrived = false } = {}) {
      this.trackStep(arrived ? 'booking_details_direct' : 'booking_continue_click');
      this.journeyStep('continue_click', arrived ? { detail: 'arrived_on_details' } : undefined);
      this.changeTimeLink.hidden = !arrived;
      if (!this.state.selectedDate || !this.state.selectedSlot) {
        this.dateError.textContent = T('Please pick a date and time first.');
        this.flagField(this.state.selectedDate ? this.slotsWrap : this.dayGrid);
        this.trackStep('booking_form_blocked', { reason: 'no_date_time' }, 'blocked:no_date_time');
        return;
      }
      // Carry a hold email forward so nobody types it twice.
      if (this.holdEmailInput?.value && !this.emailInput.value) {
        this.emailInput.value = this.holdEmailInput.value;
      }
      this.showStep('details');
      this.trackStep('booking_details_view');
      this.journeyStep('details_view');
      if (this.state.priceAboveList) this.trackStep('booking_details_view_above_list');
      this.refreshQuote();
    }

    // Scrolls the missing field into view and outlines it, so a blocked Continue never
    // leaves someone guessing what is wrong (the error line can sit off-screen on a phone).
    flagField(target, focusEl) {
      try {
        if (!target) return;
        target.classList.add('wbw-flag');
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        (focusEl || target).focus?.({ preventScroll: true });
        const clear = () => target.classList.remove('wbw-flag');
        (focusEl || target).addEventListener('change', clear, { once: true });
        (focusEl || target).addEventListener('input', clear, { once: true });
        setTimeout(clear, 6000);
      } catch (_) { /* never block a booking over a highlight */ }
    }

    // Real quote for the chosen date/time at the default party size, shown on the date step.
    // Silent on failure: the full quote still appears on the details step.
    async previewPrice() {
      if (!this.datePriceNote || !this.state.selectedSlot) return;
      const forSlot = this.state.selectedSlot;
      try {
        const quote = await api('POST', '/api/quote', {
          sessionType: this.state.slug,
          date: this.state.selectedDate,
          startTime: forSlot.startTime,
          partySize: Number(this.partySizeInput?.value) || 2,
          addonSlugs: [],
        });
        if (this.state.selectedSlot !== forSlot) return; // a newer tap won
        // Dated price is above the listed price (holiday fee and/or demand tier). Tracked as
        // its own event names so the weekly report can compare how many people continue
        // when the price they see matches the pricing page and when it does not.
        this.state.price = priceParts(quote);
        this.state.priceAboveList = this.state.price.actualCents > this.state.price.listCents;
        this.trackStep('booking_price_displayed');
        this.journeyStep('price_displayed');
        if (this.state.priceAboveList) this.trackStep('booking_price_above_list');
        rememberDeposit(this.state.slug, quote.depositCents);
        // Keep the calendar, the time button and the summary on the same live figure.
        forSlot.price = { totalCents: this.state.price.actualCents, listCents: this.state.price.listCents, holidayCents: this.state.price.holidayCents, demandCents: this.state.price.demandCents };
        if (this.state.selectedDay) this.paintDayPrice(this.state.selectedDay);
        this.refreshSlotPrices();
        this.renderDateSummary(quote.totalCents);
        this.renderFlexHint();
      } catch (_) { /* the calendar price stays; the full quote still appears on the next step */ }
    }

    // Dated price on every open calendar date. Uses the prices the engine sends with the
    // calendar; an engine that does not send them yet is asked for a quote per open time
    // instead, a few at a time, so the calendar itself never waits on prices.
    async paintPrices(data, token) {
      try {
        const open = (data.days || []).filter((d) => !d.past && d.slots.length > 0);
        const need = [];
        open.forEach((day) => day.slots.forEach((slot) => { if (!slot.price) need.push([day, slot]); }));
        open.forEach((day) => this.paintDayPrice(day));
        if (need.length) {
          let next = 0;
          const slug = this.state.slug;
          const worker = async () => {
            while (next < need.length && this.loadToken === token) {
              const [day, slot] = need[next++];
              try {
                const q = await api('POST', '/api/quote', { sessionType: slug, date: day.date, startTime: slot.startTime, partySize: 2, addonSlugs: [] });
                const p = priceParts(q);
                rememberDeposit(slug, q.depositCents);
                if (!slot.price) slot.price = { totalCents: p.actualCents, listCents: p.listCents, holidayCents: p.holidayCents, demandCents: p.demandCents };
              } catch (_) { /* that date simply shows no price */ }
              if (this.loadToken !== token) return;
              this.paintDayPrice(day);
            }
          };
          await Promise.all(Array.from({ length: Math.min(6, need.length) }, worker));
        }
        if (this.loadToken !== token) return;
        if (open.some((d) => d.slots.some((sl) => sl.price))) {
          this.trackStep('booking_price_displayed');
          this.journeyStep('price_displayed');
        }
        this.refreshSlotPrices();
        this.renderFlexHint();
      } catch (_) { /* prices are an addition; the calendar works without them */ }
    }

    dayMinCents(day) {
      const totals = (day.slots || []).map((sl) => (sl.price ? sl.price.totalCents : null)).filter((v) => v != null);
      return totals.length ? Math.min(...totals) : null;
    }

    paintDayPrice(day) {
      const btn = this.dayGrid.querySelector(`[data-date="${day.date}"]`);
      const tag = btn && btn.querySelector('.wbw-day-price');
      if (!tag) return;
      const totals = (day.slots || []).map((sl) => (sl.price ? sl.price.totalCents : null)).filter((v) => v != null);
      if (!totals.length) return;
      const min = Math.min(...totals);
      // "From" only when the times on this date really differ in price.
      const varies = new Set(totals).size > 1;
      tag.textContent = '';
      if (varies) tag.appendChild(el('span', { class: 'wbw-day-from' }, [T('from')]));
      tag.appendChild(document.createTextNode(fmtDollarsShort(min)));
      btn.setAttribute('aria-label', varies
        ? T('{date}, from {price}', { date: fmtDateLong(day.date), price: fmtDollarsShort(min) })
        : T('{date}, {price}', { date: fmtDateLong(day.date), price: fmtDollarsShort(min) }));
    }

    refreshSlotPrices() {
      const day = this.state && this.state.selectedDay;
      if (!day || !this.slotsWrap) return;
      this.slotsWrap.querySelectorAll('.wbw-slot-price').forEach((tag) => {
        const slot = day.slots.find((sl) => sl.startTime === tag.getAttribute('data-start'));
        tag.textContent = slot && slot.price ? ` · ${fmtDollarsShort(slot.price.totalCents)}` : '';
      });
    }

    // Session, date and Maui time, the total, what is paid today and what is left.
    summaryNodes(totalCents, depositCents) {
      const slot = this.state.selectedSlot;
      const when = `${fmtDateLong(this.state.selectedDate)} · ${slot ? fmtTime12(slot.startTime) : ''} ${T('Hawaii time')}`;
      const deposit = depositCents != null ? depositCents : depositCentsFor(this.state.slug);
      const line = (label, value, cls) => el('div', { class: `wbw-summary-row${cls ? ' ' + cls : ''}` }, [el('span', {}, [label]), el('span', {}, [value])]);
      const nodes = [
        el('div', { class: 'wbw-summary-name' }, [this.state.name]),
        el('div', { class: 'wbw-summary-when' }, [when]),
      ];
      if (totalCents != null) {
        nodes.push(
          line(T('Session total'), fmtDollars(totalCents)),
          line(T('Deposit due today'), fmtDollars(deposit), 'wbw-summary-due'),
          line(T('Remaining balance'), fmtDollars(Math.max(0, totalCents - deposit))),
          el('div', { class: 'wbw-summary-note' }, [T('Balance due at the end of your session on {date}.', { date: fmtDateLong(this.state.selectedDate, { month: 'long', day: 'numeric' }) })])
        );
      }
      return nodes;
    }

    renderDateSummary(totalCents) {
      if (!this.dateSummary || !this.state.selectedSlot) return;
      this.dateSummary.replaceChildren(...this.summaryNodes(totalCents));
      this.dateSummary.hidden = false;
    }

    // "Flexible dates? Save $100 on December 22." Only when an open date within three days
    // is genuinely cheaper than the one chosen, using the prices on this calendar.
    renderFlexHint() {
      const hint = this.flexHint;
      if (!hint) return;
      hint.hidden = true;
      this.state.flexDate = null;
      const data = this.state.monthData;
      const sel = this.state.selectedDay;
      if (!data || !sel) return;
      const chosen = this.state.selectedSlot && this.state.selectedSlot.price ? this.state.selectedSlot.price.totalCents : this.dayMinCents(sel);
      if (chosen == null) return;
      const dayNumber = (d) => Date.parse(`${d}T12:00:00Z`) / 86400000;
      let best = null;
      (data.days || []).forEach((day) => {
        if (day.past || !day.slots.length || day.date === sel.date) return;
        const gap = Math.abs(dayNumber(day.date) - dayNumber(sel.date));
        const min = this.dayMinCents(day);
        if (gap > 3 || min == null || min >= chosen) return;
        const saving = chosen - min;
        if (!best || saving > best.saving || (saving === best.saving && gap < best.gap)) best = { day, saving, gap };
      });
      if (!best || best.saving < 1000) return;
      this.state.flexDate = best.day;
      hint.textContent = T('Flexible dates? Save {amount} on {date}.', { amount: fmtDollarsShort(best.saving), date: fmtDateLong(best.day.date, { month: 'long', day: 'numeric' }) });
      hint.hidden = false;
      this.trackStep('booking_flex_date_shown');
    }

    takeFlexDate() {
      const day = this.state && this.state.flexDate;
      if (!day) return;
      this.trackStep('booking_flex_date_chosen');
      this.selectDate(day, null);
    }

    selectedAddonSlugs() {
      return Object.entries(this.addonInputs).filter(([, input]) => input.checked).map(([slug]) => slug);
    }

    async refreshQuote() {
      const partySize = Number(this.partySizeInput.value) || 1;
      let quote;
      try {
        quote = await api('POST', '/api/quote', {
          sessionType: this.state.slug,
          date: this.state.selectedDate,
          startTime: this.state.selectedSlot ? this.state.selectedSlot.startTime : null,
          partySize,
          addonSlugs: this.selectedAddonSlugs(),
        });
      } catch (err) {
        this.detailsError.textContent = err.message;
        return;
      }
      this.state.lastQuote = quote;
      rememberDeposit(this.state.slug, quote.depositCents);
      const parts = priceParts(quote);
      // Everything the date itself adds is part of the session price. What the client
      // chooses (a larger group, upgrades) is listed after it.
      const isChoice = (a) => /group size/i.test(a.label || '');
      const isHoliday = (a) => /holiday/i.test(a.label || '');
      const dateAdjustments = quote.adjustments.filter((a) => !isChoice(a));
      const choiceAdjustments = quote.adjustments.filter(isChoice);
      const sessionPriceCents = quote.basePriceCents + dateAdjustments.reduce((t, a) => t + (a.amountCents || 0), 0);
      const depositCents = depositCentsFor(this.state.slug);
      this.quoteBox.innerHTML = '';
      this.quoteBox.appendChild(row(T('Session price'), fmtDollars(sessionPriceCents)));
      const breakdown = el('details', { class: 'wbw-breakdown' }, [
        el('summary', {}, [T('Price breakdown')]),
        row(T('Listed session price'), fmtDollars(parts.listCents)),
      ]);
      dateAdjustments.forEach((a) => breakdown.appendChild(row(isHoliday(a) ? T('Holiday dates (December 20–31)') : T(a.label), fmtDollars(a.amountCents))));
      if (parts.demandCents > 0) breakdown.appendChild(row(T('High-demand time (limited availability)'), fmtDollars(parts.demandCents)));
      this.quoteBox.appendChild(breakdown);
      choiceAdjustments.forEach((a) => this.quoteBox.appendChild(row(T(a.label), fmtDollars(a.amountCents))));
      quote.addons.forEach((a) => this.quoteBox.appendChild(row(T(a.label), fmtDollars(a.amountCents))));
      this.quoteBox.appendChild(row(T('Total'), quote.totalFormatted, true));
      this.quoteBox.appendChild(el('div', { class: 'wbw-due-today' }, [
        el('div', { class: 'wbw-due-today-label' }, [T('Due Today:')]),
        el('div', { class: 'wbw-due-today-amount' }, [fmtDollars(depositCents)]),
      ]));
      this.quoteBox.appendChild(row(T('Remaining balance, due at the end of your session'), fmtDollars(Math.max(0, quote.totalCents - depositCents))));
      this.quoteBox.appendChild(el('div', { class: 'wbw-quote-note' }, [CASH_DISCOUNT_NOTE]));
      if (this.detailsSummary) this.detailsSummary.replaceChildren(...this.summaryNodes(null));

      function row(label, value, isTotal) {
        return el('div', { class: `wbw-quote-row${isTotal ? ' wbw-total' : ''}` }, [
          el('span', {}, [label]),
          el('span', {}, [value]),
        ]);
      }
    }

    async goToPayment(event) {
      this.detailsError.textContent = '';
      if (!this.nameInput.value || !this.emailInput.value) {
        this.detailsError.textContent = T('Name and email are required.');
        this.flagField(!this.nameInput.value ? this.nameInput : this.emailInput);
        this.trackStep('booking_form_blocked', { reason: 'name_email' }, 'blocked:name_email');
        return;
      }
      // A mistyped address means no confirmation email, so ask once. The same address
      // submitted a second time is taken as confirmed.
      const emailValue = String(this.emailInput.value).trim();
      const suspicion = emailSuspicion(emailValue);
      if (suspicion && suspicion.hard) {
        this.detailsError.textContent = T('Please check your email address.');
        this.flagField(this.emailInput);
        this.trackStep('booking_form_blocked', { reason: 'email_format' }, 'blocked:email_format');
        return;
      }
      if (suspicion && this.state.emailConfirmedAs !== emailValue) {
        this.state.emailConfirmedAs = emailValue;
        this.detailsError.textContent = suspicion.suggestion
          ? T('Did you mean {suggestion}? If {email} is correct, press Continue again.', { suggestion: suspicion.suggestion, email: emailValue })
          : T('Please double-check your email: {email}. If it is correct, press Continue again.', { email: emailValue });
        this.flagField(this.emailInput);
        this.trackStep('booking_form_blocked', { reason: 'email_confirm' }, 'blocked:email_confirm');
        return;
      }
      if (!this.policyCheckbox.checked) {
        // Both missing: say so once, rather than stopping the same person twice.
        const both = !this.windPolicyCheckbox.checked;
        this.detailsError.textContent = both
          ? T('Please tick both boxes above to continue: one for the session policies, one for wind and refunds.')
          : T('Please agree to the session policies to continue.');
        if (both) this.flagField(this.windPolicyRow, this.windPolicyCheckbox);
        this.flagField(this.policyRow, this.policyCheckbox);
        this.trackStep('booking_form_blocked', { reason: 'policies' }, 'blocked:policies');
        return;
      }
      if (!this.windPolicyCheckbox.checked) {
        this.detailsError.textContent = T('Please tick the wind and refund box to continue.');
        this.flagField(this.windPolicyRow, this.windPolicyCheckbox);
        this.trackStep('booking_form_blocked', { reason: 'wind_policy' }, 'blocked:wind_policy');
        return;
      }
      if (this.state.slug === 'sunrise-max' && !this.sunrisePunctualityCheckbox.checked) {
        this.detailsError.textContent = T('Please acknowledge the Sunrise session arrival-time policy to continue.');
        this.flagField(this.sunrisePunctualityRow, this.sunrisePunctualityCheckbox);
        this.trackStep('booking_form_blocked', { reason: 'sunrise_policy' }, 'blocked:sunrise_policy');
        return;
      }
      const btn = event?.target;
      const originalLabel = btn ? btn.textContent : null;
      if (btn) { btn.disabled = true; btn.textContent = T('Please wait…'); }
      try {
        const result = await api('POST', '/api/bookings', {
          sessionType: this.state.slug,
          date: this.state.selectedDate,
          startTime: this.state.selectedSlot.startTime,
          partySize: Number(this.partySizeInput.value) || 1,
          addonSlugs: this.selectedAddonSlugs(),
          client: { name: this.nameInput.value, email: this.emailInput.value, phone: this.phoneInput.value, smsOptIn: this.smsOptInCheckbox.checked },
          questionnaire: {
            agreedToPolicies: this.policyCheckbox.checked,
            acknowledgedTextConfirmation: this.policyCheckbox.checked,
            agreedToWindPolicy: this.windPolicyCheckbox.checked,
            windPolicyText: WIND_POLICY_TEXT,
            acknowledgedSunrisePunctuality: this.state.slug === 'sunrise-max' ? this.sunrisePunctualityCheckbox.checked : undefined,
            // "How did you hear about us?" left this form in Sept 2026: it was a required
            // field blocking Continue that UTM capture already answers more reliably. The
            // notes box left with it and came back, short and optional, on Dec 28, 2026.
            celebrating: this.celebratingInput.value || undefined,
            // Always sent, even empty: someone who goes back and clears it means to clear it.
            specialRequests: this.specialRequestsInput.value.trim(),
            floristContactRequested: this.floristContactCheckbox.checked,
            // Which language the client booked in, so confirmations can be sent in it.
            language: LANG,
          },
          // First-touch traffic source for this booking. The API sanitises and stores it
          // on the booking row, which is what makes revenueBySource in the weekly revenue
          // report meaningful instead of everything landing in "Direct / untagged".
          attribution: captureAttribution() || undefined,
        });
        this.state.bookingId = result.booking.id;
        this.state.bookingReference = result.booking.booking_reference;
        this.state.clientSecret = result.stripe.clientSecret;
        this.state.quote = result.quote;
        this.state.totalPriceCents = result.booking.total_price_cents;
        this.state.depositCents = result.booking.deposit_cents;
        this.startHoldCountdown(result.holdExpiresAt, result.resumed === true);

        if (typeof window.waileaTrack === 'function') {
          window.waileaTrack('begin_checkout', {
            currency: 'USD',
            value: result.booking.total_price_cents / 100,
            booking_system: 'wailea',
            session_type: this.state.slug,
            ...this.journeyParams(),
            items: [{ item_id: this.state.slug, item_name: this.state.name, quantity: 1 }],
          });
        }
        if (this.state.priceAboveList) this.trackStep('begin_checkout_above_list');
        if (result.quote && result.quote.totalCents != null && result.quote.demandTierCents != null) this.state.price = priceParts(result.quote);
        this.journeyStep('checkout_start', { bookingReference: this.state.bookingReference });

        this.paymentSummary.innerHTML = '';
        this.paymentSummary.classList.add('wbw-summary');
        this.paymentSummary.replaceChildren(...this.summaryNodes(result.booking.total_price_cents, result.booking.deposit_cents));
        this.payBtn.textContent = T('Pay {amount} Deposit', { amount: fmtDollars(result.booking.deposit_cents) });

        this.showStep('payment');
        await this.mountStripeElement();
      } catch (err) {
        this.detailsError.textContent = err.message;
        // Server/Stripe error text only (e.g. "That time was just booked"), with anything
        // that looks like an email or phone number scrubbed in case a message echoes input.
        this.trackStep('booking_form_error', {
          reason: String((err && err.message) || 'unknown').replace(/\S+@\S+/g, '[email]').replace(/\+?\d[\d\s().-]{6,}\d/g, '[number]').slice(0, 100),
        }, null, true);
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = originalLabel; }
      }
    }

    async mountStripeElement() {
      if (!STRIPE_PK) {
        this.payError.textContent = 'Stripe publishable key not configured (window.WBW_CONFIG.stripePublishableKey).';
        return;
      }
      const Stripe = await loadStripeJs();
      this.stripe = LANG === 'en' ? Stripe(STRIPE_PK) : Stripe(STRIPE_PK, { locale: LANG });
      this.elements = LANG === 'en'
        ? this.stripe.elements({ clientSecret: this.state.clientSecret })
        : this.stripe.elements({ clientSecret: this.state.clientSecret, locale: LANG });
      this.paymentReady = false;
      this.paymentElement = this.elements.create('payment');
      // begin_checkout fires as soon as the booking row exists; these two say whether the
      // card form then actually appeared, which is the one failure nobody would report.
      if (typeof this.paymentElement.on === 'function') {
        this.paymentElement.on('ready', () => { this.paymentReady = true; this.trackStep('booking_payment_ready'); });
        this.paymentElement.on('loaderror', (ev) => {
          this.paymentReady = false;
          const reason = (ev && ev.error && ev.error.message) || 'unknown';
          console.error('[booking-widget] Stripe Payment Element failed to load:', reason);
          this.payError.textContent = T('The card form could not load. Please text or call 808-298-5188 and we will hold your session.');
          this.trackStep('booking_payment_load_error', { reason: String(reason).slice(0, 100) });
        });
      }
      this.cardElementWrap.innerHTML = '';
      this.paymentElement.mount(this.cardElementWrap);
    }

    async submitPayment() {
      this.payError.textContent = '';
      if (this.state.holdExpired) {
        this.payError.textContent = T('Your 15-minute hold expired. Go back and select the session again.');
        return;
      }
      if (!this.paymentReady) {
        this.payError.textContent = T('The card form could not load. Please text or call 808-298-5188 and we will hold your session.');
        return;
      }
      this.trackStep('add_payment_info', { currency: 'USD', value: (this.state.totalPriceCents || 0) / 100 });
      this.payBtn.disabled = true;
      this.payBtn.innerHTML = '<span class="wbw-spinner"></span> ';
      this.payBtn.appendChild(document.createTextNode(T('Processing…')));
      try {
        const { error, paymentIntent } = await this.stripe.confirmPayment({
          elements: this.elements,
          confirmParams: { return_url: window.location.href },
          redirect: 'if_required',
        });
        if (error) {
          this.payError.textContent = error.message;
          this.trackAbandoned('payment_declined');
          return;
        }
        this.showSuccess(paymentIntent);
      } catch (err) {
        this.payError.textContent = err.message;
        this.trackAbandoned('payment_error');
      } finally {
        this.payBtn.disabled = false;
        this.payBtn.textContent = T('Pay {amount} Deposit', { amount: fmtDollars(depositCentsFor(this.state.slug)) });
      }
    }

    showSuccess(paymentIntent) {
      clearInterval(this.holdTimer);
      this.trackPurchase(paymentIntent);
      this.successBody.innerHTML = '';
      this.successBody.append(
        el('div', { class: 'wbw-success-icon' }, ['✓']),
        el('h3', {}, [T('You’re booked!')]),
        el('p', {}, [T('Booking reference: {ref}', { ref: this.state.bookingReference })]),
        el('p', {}, [T('{session} — {date} at {time} (Hawaii time).', { session: this.state.name, date: fmtDateLocal(this.state.selectedDate), time: fmtTime12(this.state.selectedSlot.startTime) })]),
        el('p', { class: 'wbw-quote-note' }, [T("Payment status: {status}. A confirmation email is on its way once it's fully processed.", { status: paymentIntent.status })]),
        el('a', { class: 'wbw-btn', href: `${API_BASE}/api/bookings/${this.state.bookingId}/ics?ref=${encodeURIComponent(this.state.bookingReference || "")}`, target: '_blank', style: 'display:block;margin-top:16px;text-decoration:none;' }, [T('Add to Calendar')]),
        el('button', { class: 'wbw-btn wbw-btn-secondary', style: 'margin-top:10px;', onclick: () => this.close() }, [T('Done')])
      );
      this.showStep('success');
    }

    // Funnel-step events for everything between booking_start (widget opened) and
    // purchase, so GA4 can show WHERE people leave instead of only that they did. In order:
    //   booking_start > booking_date_selected > booking_time_selected > booking_details_view
    //   > begin_checkout > booking_payment_ready > add_payment_info > purchase
    // plus diagnostics off to the side: booking_calendar_error, booking_no_availability,
    // booking_manual_only, booking_preselect_unavailable, booking_hold_placed,
    // booking_form_blocked, booking_form_error, booking_payment_load_error.
    // Each is its own event name on purpose: GA4 counts event names out of the box,
    // whereas a single "booking_step" event with a step parameter would need a custom
    // dimension registered before it could be reported on.
    // Fires at most once per widget open (per dedupeKey), so going Back and forward
    // doesn't inflate a step. Never sends anything the client typed.
    trackStep(eventName, extra, dedupeKey, repeatable) {
      try {
        if (typeof window.waileaTrack !== 'function' || !this.state) return;
        if (!repeatable) {
          const key = dedupeKey || eventName;
          this.state.stepsTracked = this.state.stepsTracked || {};
          if (this.state.stepsTracked[key]) return;
          this.state.stepsTracked[key] = true;
        }
        window.waileaTrack(eventName, Object.assign({ booking_system: 'wailea', session_type: this.state.slug }, this.journeyParams(), extra || {}));
        if (eventName === 'booking_form_blocked') this.journeyStep('validation_failed', { detail: (extra && extra.reason) || 'unknown' });
      } catch (_) { /* analytics must never get in the way of a booking */ }
    }

    // Non-personal context added to every funnel event: which site, phone or desktop, how
    // the time was chosen, and the advertised price against the price actually shown.
    journeyParams() {
      const j = (this.state && this.state.journey) || {};
      const out = { site: location.hostname, device_class: j.device, journey_id: j.id };
      if (this.state && this.state.timeSelection) out.time_selection = this.state.timeSelection;
      const p = this.state && this.state.price;
      if (p) {
        out.list_price = p.listCents / 100;
        out.actual_price = p.actualCents / 100;
        out.price_increase = (p.actualCents - p.listCents) / 100;
        out.price_increase_bucket = priceIncreaseBucket(p.actualCents - p.listCents);
        out.holiday_adjustment = p.holidayCents / 100;
        out.demand_adjustment = p.demandCents / 100;
      }
      return out;
    }

    // Posts one step of this journey to the booking engine, which is what the weekly
    // report reads for sequential conversion. Best-effort and silent: a failure here must
    // never be visible to someone booking.
    journeyStep(step, extra) {
      try {
        const j = this.state && this.state.journey;
        if (!j) return;
        j.sent = j.sent || {};
        const key = step + ':' + ((extra && (extra.detail || extra.bookingReference)) || '');
        if (j.sent[key]) return;
        j.sent[key] = true;
        const p = this.state.price || {};
        fetch(API_BASE + '/api/funnel', {
          method: 'POST',
          keepalive: true,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(Object.assign({
            journeyId: j.id, step, site: location.hostname, sessionType: this.state.slug, device: j.device, source: j.source,
            listCents: p.listCents, actualCents: p.actualCents, holidayCents: p.holidayCents, demandCents: p.demandCents,
          }, extra || {})),
        }).catch(() => {});
      } catch (_) { /* never in the way of a booking */ }
    }

    // Fires the GA4 purchase event with the booking's real total value, so
    // conversions show accurate revenue instead of $0. Value matches
    // begin_checkout's value (full session price, not just today's deposit)
    // for a consistent funnel. Only fires once per completed Stripe payment
    // (called from showSuccess, which itself only runs after
    // stripe.confirmPayment resolves without an error).
    trackPurchase(paymentIntent) {
      if (typeof window.waileaTrack !== 'function') return;
      if (!paymentIntent || (paymentIntent.status !== 'succeeded' && paymentIntent.status !== 'processing')) return;
      this.state.purchased = true;
      const totalDollars = (this.state.totalPriceCents || 0) / 100;
      window.waileaTrack('purchase', {
        transaction_id: this.state.bookingReference || String(this.state.bookingId || paymentIntent.id || ''),
        value: totalDollars,
        currency: 'USD',
        booking_system: 'wailea',
        session_type: this.state.slug,
        ...this.journeyParams(),
        items: [{
          item_id: this.state.slug,
          item_name: this.state.name,
          price: totalDollars,
          quantity: 1,
        }],
      });
      this.journeyStep('deposit_paid', { bookingReference: this.state.bookingReference });
    }

    // Fires a GA4 "booking_abandoned" event for a booking that was created on the
    // server (so we know its real dollar value) but never completed payment —
    // either the client backed out of the widget, hit a declined/failed card, or
    // left the tab entirely. Reported alongside `purchase` so revenue reporting can
    // separate real sales from lost/abandoned attempts. Guards against firing:
    //  - before a booking record exists (bookingId not set yet — nothing lost)
    //  - after a successful purchase (trackPurchase sets state.purchased)
    //  - more than once per booking (state.abandonTracked)
    trackAbandoned(reason) {
      if (typeof window.waileaTrack !== 'function') return;
      if (!this.state || !this.state.bookingId) return;
      if (this.state.purchased || this.state.abandonTracked) return;
      this.state.abandonTracked = true;
      const totalDollars = (this.state.totalPriceCents || 0) / 100;
      window.waileaTrack('booking_abandoned', {
        value: totalDollars,
        currency: 'USD',
        booking_system: 'wailea',
        session_type: this.state.slug,
        reason,
        transaction_id: this.state.bookingReference || String(this.state.bookingId || ''),
        items: [{
          item_id: this.state.slug,
          item_name: this.state.name,
          price: totalDollars,
          quantity: 1,
        }],
      });
    }
  }

  const widget = new BookingWidget();
  window.WaileaBookingWidget = widget;

  // Catches abandonment when the client closes the tab / navigates away entirely
  // instead of clicking the widget's own close button (which already calls
  // trackAbandoned via close()). pagehide fires reliably on tab close, unlike
  // beforeunload, and works on mobile Safari where unload doesn't fire.
  window.addEventListener('pagehide', () => {
    if (widget.state) widget.trackAbandoned('left_page');
  });

  // "Reserve your date with $50 today" beside every Book button, before the calendar is
  // opened. The amount is the engine's deposit for that session, fetched once per page.
  async function annotateDeposits() {
    const buttons = Array.from(document.querySelectorAll('[data-book-session]'));
    if (!buttons.length) return;
    let manual = {};
    try {
      const data = await apiWithTimeout('GET', '/api/session-prices', 8000);
      (data.sessions || []).forEach((sess) => { rememberDeposit(sess.slug, sess.depositCents); if (sess.bookingMode === 'manual') manual[sess.slug] = true; });
    } catch (_) { /* older engine: the per-session fallback table applies */ }
    buttons.forEach((btn) => {
      const slug = btn.getAttribute('data-book-session');
      const holder = btn.parentElement;
      if (!slug || !holder || manual[slug] || holder.parentElement.querySelector(`.wbw-deposit-line[data-for="${slug}"]`)) return;
      holder.parentElement.insertBefore(el('p', { class: 'wbw-deposit-line', 'data-for': slug }, [
        T('Reserve your date with {deposit} today. The balance is paid at the end of your session.', { deposit: fmtDollarsShort(depositCentsFor(slug)) }),
      ]), holder);
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    try { annotateDeposits(); } catch (_) { /* never in the way of booking */ }
    document.querySelectorAll('[data-book-session]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        widget.open(btn.getAttribute('data-book-session'), btn.getAttribute('data-session-name') || T('Your Session'));
      });
    });

    // Deep-link support for "Calendar" CTAs on the experience landing pages
    // (maui-family-photographer.html etc.) — e.g. pricing.html?openBooking=babymoon
    // opens straight into that session's live calendar instead of making the visitor
    // scroll and pick a card first.
    const deepLink = new URLSearchParams(window.location.search);
    const openSlug = deepLink.get('openBooking');
    if (openSlug) {
      const target = document.querySelector(`[data-book-session="${CSS.escape(openSlug)}"]`);
      if (target) {
        // Optional &date=YYYY-MM-DD&startTime=HH:MM (e.g. from the concierge's
        // booking links) preselects the exact slot instead of just the session, and
        // &partySize=N fills in the number of people.
        const date = deepLink.get('date');
        const startTime = deepLink.get('startTime');
        if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
          widget.open(
            target.getAttribute('data-book-session'),
            target.getAttribute('data-session-name') || T('Your Session'),
            { date, startTime: startTime && /^\d{2}:\d{2}$/.test(startTime) ? startTime : null, partySize: deepLink.get('partySize'), toDetails: deepLink.get('step') === 'details' }
          );
        } else {
          target.click();
        }
      }
    }
  });
})();
