'use strict';
/**
 * Audiobookshelf upstream client (REST API, verified live on 2.39.0). READ ONLY: GET requests to a fixed allow-list of paths, nothing else is ever sent.
 *
 * ENV (operator only, never taken from a tool call):
 *   ABS_BASE_URL         e.g. https://abs.example.com
 *   ABS_TOKEN            an API KEY (Settings > API Keys) of a NORMAL Audiobookshelf user (type "user" or "guest") that has NO update / delete / upload permission. The key IS that user: Audiobookshelf itself
 *                        limits it to the user's libraries, item tags and explicit-content setting. The sidecar asks /api/me once a minute and REFUSES a key of an admin / root user or of a user who may update, delete or upload
 *                        (a write-capable key is never used when a read-only user can be made). Memory only, never returned or logged.
 *   ABS_HIDDEN_TAGS      optional, comma separated tags or globs (private, secret-*): items with such a tag do not exist for the agent, the tags are not listed
 *   ABS_HIDDEN_LIBRARIES optional, comma separated library ids or names: those libraries do not exist for the agent
 *
 * ISOLATION (verified live, Deep Research round) - Audiobookshelf's own checks are NOT enough:
 *   - a hidden item answers 403 and a missing one 404 (an oracle) -> both are "not found" here;
 *   - GET /api/me returns the user's own login token; library stats list the titles of items the user may not see; the search answers a "tags" section that names hidden tags; filterdata lists authors / series of hidden items;
 *     playlists contain items the user cannot open; /api/libraries/:id returns the server folder paths; /status returns the config + metadata paths; item objects carry the server file paths.
 *     So: every list is rebuilt from the VISIBLE items only (counts, authors, series, narrators, tags, genres are computed here), paths / tokens / device IPs are never returned, and search has no oracle.
 *   - never requested: every write, every GET that has a side effect (/api/me/progress/:id/remove-from-continue-listening, /api/podcasts/:id/checknew, clear-queue, /api/notifications/test, /api/backups/:id/apply, matchall, scans),
 *     downloads, file / ebook / cover bytes, ffprobe, users, sessions of other users, backups, api-keys, tags / genres admin routes, filesystem, feeds, RSS, email settings.
 * Redirects are never followed; answers are size-capped; timeouts everywhere.
 */
const fetch = require('node-fetch');

const TIMEOUT_MS = 15000;
const MAX_BYTES = 8 * 1024 * 1024;
const PAGE = 200;
const MAX_PAGES = 25;
const fail = (message, code, statusCode) => Object.assign(new Error(message), { code, statusCode });
const bad = (m) => fail(m, 'validation_error', 422);
const notFound = () => fail('Not found', 'not_found', 404);

const SECRET_PARAM_RE = /(pass(?:word|wd)?|secret|token|api[_-]?key|apikey|private[_-]?key|credential|signature|sig|auth|session|jwt|otp|code|key)$/i;
const SECRET_LINE_RE = /(pass(?:word|wd)?|secret|token|api[_ -]?key|private[_ -]?key|credential|recovery[_ -]?code|seed phrase)/i;
const SECRET_QS_IN_TEXT_RE = /([?&](?:[A-Za-z0-9_.-]*(?:pass(?:word|wd)?|secret|token|api[_-]?key|apikey|credential|signature|auth|session|jwt|otp)[A-Za-z0-9_.-]*)=)[^&\s)"'<>\]]+/gi;
const arr = (x) => (Array.isArray(x) ? x : x === undefined || x === null ? [] : [x]);
const cap = (s, n) => (typeof s === 'string' && s.length > n ? s.slice(0, n) + '…' : s);
const globRe = (g) => new RegExp('^' + g.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i');
const list = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
const names = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);

const v = {
  id(val, k = 'id') { if (typeof val !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(val)) throw bad(`${k} must be an Audiobookshelf id as the list tools return it`); return val; },
  text(val, k, max = 200, min = 1) {
    if (typeof val !== 'string' || val.length < min || val.length > max) throw bad(`${k} must be a string of ${min} to ${max} characters`);
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(val)) throw bad(`${k} contains control characters`); // eslint-disable-line no-control-regex
    return val;
  },
  int(val, k, min, max) { const n = typeof val === 'string' && /^-?\d{1,9}$/.test(val) ? Number(val) : val; if (!Number.isInteger(n) || n < min || n > max) throw bad(`${k} must be an integer ${min}..${max}`); return n; },
  oneOf(val, k, set) { if (!set.includes(val)) throw bad(`${k} must be one of: ${set.join(', ')}`); return val; },
};

function safeUrl(u) {
  try {
    const p = new URL(u); p.username = ''; p.password = '';
    for (const k of [...p.searchParams.keys()]) if (SECRET_PARAM_RE.test(k)) p.searchParams.set(k, '[redacted]');
    if (p.hash && /(token|key|secret|password|auth|code)=/i.test(p.hash)) p.hash = '#[redacted]';
    return decodeURIComponent(p.toString()).slice(0, 2048);
  } catch (_e) { return '[unparseable url]'; }
}
/** free text (description, note): HTML tags are dropped, a line that mentions a credential keyword is replaced as a whole, secret-like query values inside URLs are masked. */
function safeText(t) {
  return String(t || '').replace(/<[^>]*>/g, ' ').split('\n').map((l) => (SECRET_LINE_RE.test(l) ? '[line redacted: looks like a credential]' : l.replace(SECRET_QS_IN_TEXT_RE, '$1[redacted]'))).join('\n').replace(/[ \t]+/g, ' ').trim();
}

function createClient(env = process.env) {
  const cfg = () => ({ base: String(env.ABS_BASE_URL || '').replace(/\/+$/, ''), token: env.ABS_TOKEN || '', hiddenTags: list(env.ABS_HIDDEN_TAGS).map(globRe), hiddenLibs: names(env.ABS_HIDDEN_LIBRARIES).map((x) => x.toLowerCase()) });
  const hiddenAny = (c) => c.hiddenTags.length > 0 || c.hiddenLibs.length > 0;
  const tagHidden = (c, t) => c.hiddenTags.some((re) => re.test(String(t)));
  const libHidden = (c, l) => c.hiddenLibs.includes(String(l.id).toLowerCase()) || c.hiddenLibs.includes(String(l.name || '').toLowerCase());

  const ID = '[A-Za-z0-9_-]{8,64}';
  const ALLOWED = [/^\/status$/, /^\/api\/me$/, /^\/api\/me\/items-in-progress$/, /^\/api\/me\/bookmarks$/, /^\/api\/me\/listening-stats$/, /^\/api\/me\/listening-sessions$/, new RegExp(`^/api/me/progress/${ID}(/${ID})?$`),
    /^\/api\/libraries$/, new RegExp(`^/api/libraries/${ID}$`), new RegExp(`^/api/libraries/${ID}/(items|series|authors|narrators|collections|playlists|search|recent-episodes)$`),
    new RegExp(`^/api/items/${ID}$`), new RegExp(`^/api/authors/${ID}$`), /^\/api\/collections$/, new RegExp(`^/api/collections/${ID}$`), /^\/api\/playlists$/, new RegExp(`^/api/playlists/${ID}$`)];
  async function get(p, query, { anonymous = false } = {}) {
    if (!ALLOWED.some((re) => re.test(p))) throw fail('internal: path not allowed', 'internal_error', 500);
    const c = cfg();
    if (!c.base) throw fail('ABS_BASE_URL is not configured', 'config_error', 500);
    if (!anonymous && !c.token) throw fail('ABS_TOKEN is not configured', 'config_error', 500);
    const q = new URLSearchParams();
    for (const [k, val] of Object.entries(query || {})) if (val !== undefined && val !== null && val !== '') q.set(k, String(val));
    const baseUrl = new URL(c.base); const parsed = new URL(c.base + p + (q.toString() ? `?${q}` : ''));
    if (parsed.pathname !== baseUrl.pathname.replace(/\/+$/, '') + p || parsed.origin !== baseUrl.origin) throw bad('refused: the request path would leave the intended API endpoint');
    const headers = { Accept: 'application/json' }; if (!anonymous) headers.Authorization = `Bearer ${c.token}`;
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    let res;
    try { res = await fetch(parsed.toString(), { method: 'GET', redirect: 'manual', signal: ctl.signal, headers }); } catch (e) { clearTimeout(timer); throw fail(e.name === 'AbortError' ? 'Audiobookshelf did not answer in time' : 'Audiobookshelf is not reachable', 'abs_unreachable', 502); }
    try {
      if ([301, 302, 303, 307, 308].includes(res.status)) throw fail(`Audiobookshelf answered a redirect (${res.status})`, 'abs_error', 502);
      const chunks = []; let n = 0; let over = false;
      await new Promise((resolve, reject) => {
        res.body.on('data', (d) => { if (over) return; if (n + d.length > MAX_BYTES) { over = true; res.body.destroy(); reject(fail(`Audiobookshelf answer is larger than ${MAX_BYTES} bytes`, 'too_large', 413)); return; } n += d.length; chunks.push(d); });
        res.body.on('end', resolve); res.body.on('close', resolve); res.body.on('error', (e) => (over ? resolve() : reject(e)));
      });
      const body = Buffer.concat(chunks).toString('utf8'); let json = null;
      try { json = body ? JSON.parse(body) : null; } catch (_e) { json = null; }
      return { status: res.status, json };
    } catch (e) { if (e.code) throw e; throw fail('Audiobookshelf answer could not be read', 'abs_error', 502); } finally { clearTimeout(timer); }
  }
  /** 403 (no access) and 404 (missing) are the same answer: not found. */
  const upstream = (r) => {
    if (r.status === 200) return r.json;
    if (r.status === 400 || r.status === 422) throw bad('Audiobookshelf refused the parameters');
    if (r.status === 401) throw fail('Audiobookshelf refused the API key', 'upstream_auth_error', 502);
    if (r.status === 403 || r.status === 404) throw notFound();
    throw fail(`Audiobookshelf answered HTTP ${r.status}`, 'abs_error', 502);
  };

  /** the key must belong to a normal user without update / delete / upload. Cached 60 s. */
  let who = { at: 0, key: '', info: null };
  async function me() {
    const c = cfg(); const now = Date.now();
    if (who.key === c.token + c.base && now - who.at < 60000 && who.info) return who.info;
    const j = upstream(await get('/api/me')) || {}; const p = j.permissions || {};
    const writes = ['update', 'delete', 'upload'].filter((k) => p[k] === true);
    const info = { id: j.id, username: j.username ? String(j.username).slice(0, 80) : undefined, type: j.type, active: j.isActive !== false, permissions: { download: !!p.download, update: !!p.update, delete: !!p.delete, upload: !!p.upload, access_all_libraries: !!p.accessAllLibraries, access_all_tags: !!p.accessAllTags, access_explicit_content: !!p.accessExplicitContent },
      library_ids: arr(j.librariesAccessible).map(String), restricted: j.type === 'user' || j.type === 'guest' ? writes.length === 0 : false, write_permissions: writes, media_progress: arr(j.mediaProgress), bookmarks: arr(j.bookmarks) };
    info.read_only_user = (j.type === 'user' || j.type === 'guest') && writes.length === 0 && info.active;
    who = { at: now, key: c.token + c.base, info };
    return info;
  }
  async function guard() {
    const i = await me();
    if (!i.read_only_user) throw fail(`The configured Audiobookshelf API key is not a read-only user key (type ${i.type}${i.write_permissions.length ? ', may ' + i.write_permissions.join(' / ') : ''}${i.active ? '' : ', inactive'}). Create a normal "user" account without update / delete / upload permission, limit its libraries and tags, and make the API key for that account.`, 'key_not_read_only', 403);
    return i;
  }

  // ---- libraries and items (everything is rebuilt from what is visible)
  const libOut = (l) => ({ id: l.id, name: cap(l.name, 200), media_type: l.mediaType, display_order: l.displayOrder, provider: l.provider, last_scan: l.lastScan || undefined, created_at: l.createdAt });
  async function libraries() {
    await guard(); const c = cfg();
    return arr(upstream(await get('/api/libraries')).libraries).filter((l) => !libHidden(c, l));
  }
  async function library(id) { v.id(id, 'library_id'); const l = (await libraries()).find((x) => x.id === id); if (!l) throw notFound(); return l; }
  const itemHidden = (c, tags) => arr(tags).some((t) => tagHidden(c, t));
  const people = (s) => String(s || '').split(/,\s*/).map((x) => x.trim()).filter(Boolean);
  function itemOut(c, it) {
    const m = (it.media && it.media.metadata) || {}; const md = it.media || {}; const podcast = it.mediaType === 'podcast';
    const o = { id: it.id, library_id: it.libraryId, media_type: it.mediaType, title: cap(m.title || '', 300), subtitle: cap(m.subtitle || '', 300) || undefined, description: cap(safeText(m.description), 2000) || undefined,
      genres: arr(m.genres).slice(0, 20).map((g) => cap(String(g), 60)), tags: arr(md.tags).filter((t) => !tagHidden(c, t)).slice(0, 30).map((t) => cap(String(t), 60)), published_year: m.publishedYear || undefined, publisher: m.publisher || undefined,
      language: m.language || undefined, explicit: !!m.explicit, added_at: it.addedAt, updated_at: it.updatedAt, size_bytes: it.size, missing: !!it.isMissing || !!it.isInvalid };
    if (podcast) { o.author = cap(m.author || '', 200) || undefined; o.feed_url = m.feedUrl ? safeUrl(m.feedUrl) : undefined; o.episode_count = md.numEpisodes; o.podcast_type = m.type || undefined; } else {
      o.authors = people(m.authorName).slice(0, 20); o.narrators = people(m.narratorName).slice(0, 20); o.series = people(m.seriesName).slice(0, 10); o.abridged = !!m.abridged; o.isbn = m.isbn || undefined; o.asin = m.asin || undefined;
      o.duration_seconds = md.duration; o.audio_tracks = md.numTracks; o.chapter_count = md.numChapters; o.has_ebook = !!md.ebookFormat;
    }
    return o;
  }
  /** all visible items of one library (tag hide-list applied, paths dropped). */
  async function items(libraryId, query = {}) {
    const c = cfg(); const out = []; let truncated = false;
    for (let page = 0; page < MAX_PAGES; page++) {
      const j = upstream(await get(`/api/libraries/${libraryId}/items`, { limit: PAGE, page, minified: 1, sort: 'media.metadata.title', ...query })) || {};
      const rows = arr(j.results); for (const it of rows) if (!itemHidden(c, it.media && it.media.tags)) out.push(itemOut(c, it));
      if (rows.length < PAGE || (j.total !== undefined && (page + 1) * PAGE >= j.total)) break; if (page === MAX_PAGES - 1) truncated = true;
    }
    return { items: out, truncated };
  }
  let idx = { at: 0, key: '', map: null, truncated: false };
  /** every visible item of every visible library, by id (cached 15 s). Anything not in it does not exist for the agent. */
  async function index() {
    const c = cfg(); const now = Date.now();
    if (idx.map && idx.key === c.token + c.base && now - idx.at < 15000) return idx;
    const map = new Map(); let truncated = false;
    for (const l of await libraries()) { const r = await items(l.id); truncated = truncated || r.truncated; for (const it of r.items) map.set(it.id, it); }
    idx = { at: now, key: c.token + c.base, map, truncated }; return idx;
  }
  async function visibleItems(libraryId) { if (libraryId) { await library(libraryId); return items(libraryId); } const ix = await index(); return { items: [...ix.map.values()], truncated: ix.truncated }; }
  /** one item (expanded) when the agent may see it; hidden / missing / other library = not found. */
  async function item(id) {
    v.id(id, 'item_id'); await guard(); const c = cfg();
    const j = upstream(await get(`/api/items/${id}`, { expanded: 1, include: 'progress' }));
    if (!j || itemHidden(c, j.media && j.media.tags)) throw notFound();
    if (!(await libraries()).some((l) => l.id === j.libraryId)) throw notFound();
    return { raw: j, out: itemOut(c, j) };
  }
  const chapters = (raw) => arr(raw.media && raw.media.chapters).slice(0, 500).map((ch) => ({ id: ch.id, start: ch.start, end: ch.end, title: cap(String(ch.title || ''), 200) }));
  const episodes = (raw) => arr(raw.media && raw.media.episodes).map((e) => ({ id: e.id, index: e.index, season: e.season || undefined, episode: e.episode || undefined, type: e.episodeType || undefined, title: cap(e.title || '', 300), subtitle: cap(e.subtitle || '', 300) || undefined,
    description: cap(safeText(e.description), 1500) || undefined, published_at: e.publishedAt || undefined, duration_seconds: e.duration || (e.audioFile && e.audioFile.duration) || undefined, size_bytes: e.size || undefined }));
  const progOut = (p) => (p ? { item_id: p.libraryItemId, episode_id: p.episodeId || undefined, progress: p.progress, current_time_seconds: p.currentTime, duration_seconds: p.duration, finished: !!p.isFinished, started_at: p.startedAt || undefined, finished_at: p.finishedAt || undefined, last_update: p.lastUpdate || undefined } : null);

  /** name -> id maps, from ABS's own lists, only for names that occur on visible items. */
  async function nameMap(libraryId, kind) { return new Map(arr(upstream(await get(`/api/libraries/${libraryId}/${kind}`))[kind]).map((a) => [a.name, a.id])); }

  const api = {
    cfg, hiddenAny, me, guard, libraries, library, libOut, items, index, visibleItems, item, chapters, episodes, progOut, safeText, safeUrl, tagHidden: (t) => tagHidden(cfg(), t), people, nameMap,
    status: async () => { const j = upstream(await get('/status', null, { anonymous: true })) || {}; return { version: j.serverVersion ? String(j.serverVersion).slice(0, 30) : undefined, initialized: !!j.isInit, auth_methods: arr(j.authMethods).map(String).slice(0, 5) }; },
    /** search through ABS, then kept only when visible; the sections that name tags / genres / series / authors / narrators are rebuilt from the visible items (no oracle). */
    search: async (libraryId, q, limit) => {
      await library(libraryId); const ix = await index();
      const j = upstream(await get(`/api/libraries/${libraryId}/search`, { q, limit })) || {};
      const terms = String(q).toLowerCase().split(/\s+/).filter(Boolean);
      const text = (o) => [o.title, o.subtitle, arr(o.authors).join(' '), o.author || '', arr(o.narrators).join(' '), arr(o.series).join(' '), arr(o.genres).join(' '), arr(o.tags).join(' '), o.publisher || '', o.isbn || '', o.asin || '', o.description || ''].join(' \n ').toLowerCase();
      const hit = (arr(j.book).concat(arr(j.podcast))).map((r) => ix.map.get((r.libraryItem || {}).id)).filter(Boolean).filter((o) => terms.every((t) => text(o).includes(t)));
      const vis = [...ix.map.values()].filter((o) => o.library_id === libraryId); const has = (s) => terms.every((t) => String(s).toLowerCase().includes(t));
      const uniq = (xs) => [...new Set(xs)].filter(has).slice(0, 25);
      return { books: hit.filter((o) => o.media_type === 'book'), podcasts: hit.filter((o) => o.media_type === 'podcast'), matching_authors: uniq(vis.flatMap((o) => o.authors || (o.author ? [o.author] : []))), matching_series: uniq(vis.flatMap((o) => arr(o.series).map((s) => s.replace(/\s*#[\w.]+$/, '')))),
        matching_narrators: uniq(vis.flatMap((o) => o.narrators || [])), matching_tags: uniq(vis.flatMap((o) => o.tags)), matching_genres: uniq(vis.flatMap((o) => o.genres)), truncated: ix.truncated };
    },
    inProgress: async () => { const ix = await index(); const j = upstream(await get('/api/me/items-in-progress')) || {}; return arr(j.libraryItems).map((x) => ({ item: ix.map.get(x.id), last_update: x.progressLastUpdate, episode: x.recentEpisode ? { id: x.recentEpisode.id, title: cap(x.recentEpisode.title || '', 300) } : undefined })).filter((r) => r.item); },
    progressAll: async () => { await guard(); const ix = await index(); return arr((await me()).media_progress).filter((p) => ix.map.has(p.libraryItemId)).map(progOut); },
    bookmarks: async () => { const ix = await index(); const j = upstream(await get('/api/me/bookmarks')) || {}; return arr(j.bookmarks).filter((b) => ix.map.has(b.libraryItemId)).map((b) => ({ item_id: b.libraryItemId, item_title: ix.map.get(b.libraryItemId).title, time_seconds: b.time, title: cap(safeText(b.title), 300), created_at: b.createdAt })); },
    progress: async (id, episodeId) => { await item(id); const r = await get(`/api/me/progress/${id}${episodeId ? '/' + v.id(episodeId, 'episode_id') : ''}`); return r.status === 404 ? null : progOut(upstream(r)); },
    collections: async () => { const ix = await index(); const libs = new Set((await libraries()).map((l) => l.id)); const j = upstream(await get('/api/collections')) || {};
      return arr(j.collections).filter((c) => libs.has(c.libraryId)).map((c) => { const books = arr(c.books).filter((b) => ix.map.has(b.id)); return { raw: c, books, hiddenAll: arr(c.books).length > 0 && books.length === 0 }; }).filter((x) => !x.hiddenAll).map((x) => ({ id: x.raw.id, library_id: x.raw.libraryId, name: cap(x.raw.name, 200), description: cap(safeText(x.raw.description), 500) || undefined, items: x.books.map((b) => ix.map.get(b.id)) })); },
    playlists: async () => { const ix = await index(); const libs = new Set((await libraries()).map((l) => l.id)); const j = upstream(await get('/api/playlists')) || {};
      return arr(j.playlists).filter((p) => libs.has(p.libraryId)).map((p) => ({ id: p.id, library_id: p.libraryId, name: cap(p.name, 200), description: cap(safeText(p.description), 500) || undefined, last_update: p.lastUpdate,
        items: arr(p.items).filter((i) => ix.map.has(i.libraryItemId)).map((i) => ({ item: ix.map.get(i.libraryItemId), episode_id: i.episodeId || undefined })) })); },
    recentEpisodes: async (libraryId, limit, page) => { await library(libraryId); const ix = await index(); const j = upstream(await get(`/api/libraries/${libraryId}/recent-episodes`, { limit, page })) || {};
      return arr(j.episodes).filter((e) => ix.map.has(e.libraryItemId)).map((e) => ({ item_id: e.libraryItemId, podcast: ix.map.get(e.libraryItemId).title, episode_id: e.id, title: cap(e.title || '', 300), published_at: e.publishedAt || undefined, duration_seconds: e.duration || undefined })); },
    sessions: async (pages) => { await guard(); const ix = await index(); const out = []; let total = 0;
      for (let page = 0; page < pages; page++) { const j = upstream(await get('/api/me/listening-sessions', { itemsPerPage: 50, page })) || {}; total = j.total || 0; for (const s of arr(j.sessions)) if (ix.map.has(s.libraryItemId)) out.push({ id: s.id, item_id: s.libraryItemId, title: ix.map.get(s.libraryItemId).title, episode_id: s.episodeId || undefined, started_at: s.startedAt, updated_at: s.updatedAt, time_listening_seconds: s.timeListening, start_time_seconds: s.startTime, current_time_seconds: s.currentTime, date: s.date, day_of_week: s.dayOfWeek, media_type: s.mediaType });
        if (arr(j.sessions).length < 50) break; }
      return { sessions: out, upstream_total: total }; },
    listeningStats: async () => { await guard(); const ix = await index(); const j = upstream(await get('/api/me/listening-stats')) || {}; const rows = Object.entries(j.items || {}).filter(([id]) => ix.map.has(id)).map(([id, x]) => ({ item_id: id, title: ix.map.get(id).title, time_listening_seconds: Math.round(x.timeListening || 0) }));
      return { total_time_seconds: rows.reduce((a, r) => a + r.time_listening_seconds, 0), items: rows.sort((a, b) => b.time_listening_seconds - a.time_listening_seconds).slice(0, 50) }; },
  };
  return api;
}

module.exports = { createClient, v, fail, bad, arr, cap, safeUrl, safeText, notFound };
