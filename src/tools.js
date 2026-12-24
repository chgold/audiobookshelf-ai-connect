'use strict';
/**
 * Audiobookshelf AI Connect - core (free) tools. READ ONLY: every tool has required_scope 'read'. Changing progress / bookmarks / collections / playlists / metadata, uploads, scans, podcast downloads, users, backups,
 * settings and everything else that writes belong to the Pro package (separate; user confirmation there). Built against Audiobookshelf 2.39.0 - every route was called live (curl-verify file).
 * ISOLATION: the API key of a NORMAL user without update / delete / upload permission is required; Audiobookshelf's own library / tag / explicit-content limits apply and the sidecar adds operator hide-lists and rebuilds every
 * list from the visible items (see services/absApi.js: stats, filterdata, search sections, playlists, /me and /status leak in the raw API).
 */
const { v, bad, arr } = require('./services/absApi');

const intIn = (p, k, def, min, max) => (p[k] === undefined || p[k] === null || p[k] === '' ? def : v.int(p[k], k, min, max));
const opt = (p, k) => (p[k] === undefined || p[k] === null || p[k] === '' ? undefined : p[k]);
const S = {
  lib: { type: 'string', description: 'library id as listLibraries returns it' },
  item: { type: 'string', description: 'library item id as the list tools return it' },
  page: { type: 'integer', description: 'page number, 1-based (default 1)' },
  pageSize: (def) => ({ type: 'integer', description: `rows per page (default ${def}, max 100)` }),
};
const lc = (s) => String(s || '').toLowerCase();

function tools(api) {
  const T = [];
  const add = (name, description, properties, required, handler) => T.push({
    name: `audiobookshelf.${name}`, description, required_scope: 'read',
    input_schema: { type: 'object', properties, required, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false },
    handler: async (params) => {
      const p = params || {};
      for (const k of Object.keys(p)) if (!Object.prototype.hasOwnProperty.call(properties, k) && k !== 'confirmation_id') throw bad(`unknown parameter: ${k}`);
      return handler(p);
    },
  });
  const req = (p, k) => { if (p[k] === undefined || p[k] === null || p[k] === '') throw bad(`${k} is required`); return p[k]; };
  const paging = (p, def = 25) => ({ page: intIn(p, 'page', 1, 1, 100000), size: intIn(p, 'page_size', def, 1, 100) });
  const shape = (rows, pg, key, extra = {}) => { const part = rows.slice((pg.page - 1) * pg.size, pg.page * pg.size); return { page: pg.page, page_size: pg.size, total: rows.length, count: part.length, [key]: part, ...extra }; };
  const trunc = (x) => (x.truncated ? { truncated: true, note: 'only the first 5000 items of a library were examined' } : {});
  const brief = (o) => ({ id: o.id, library_id: o.library_id, media_type: o.media_type, title: o.title, subtitle: o.subtitle, authors: o.authors, author: o.author, narrators: o.narrators, series: o.series, duration_seconds: o.duration_seconds, episode_count: o.episode_count, explicit: o.explicit, added_at: o.added_at });
  const bySort = { title: (a, b) => lc(a.title).localeCompare(lc(b.title)), added: (a, b) => (b.added_at || 0) - (a.added_at || 0), duration: (a, b) => (b.duration_seconds || 0) - (a.duration_seconds || 0), year: (a, b) => String(b.published_year || '').localeCompare(String(a.published_year || '')) };
  const ITEM_FILTERS = {
    library_id: S.lib, author: { type: 'string', description: 'only items by this author (name as listAuthors returns it)' }, series: { type: 'string', description: 'only items of this series (name)' }, narrator: { type: 'string', description: 'only items read by this narrator (name)' },
    genre: { type: 'string', description: 'only items with this genre' }, tag: { type: 'string', description: 'only items with this tag' }, sort: { type: 'string', enum: ['title', 'added', 'duration', 'year'], description: 'title (default), added (newest first), duration (longest first) or year (newest first)' },
  };
  const filterItems = (rows, p) => {
    const f = (k, max = 200) => (opt(p, k) === undefined ? undefined : lc(v.text(p[k], k, max)));
    const a = f('author'); const s = f('series'); const n = f('narrator'); const g = f('genre'); const t = f('tag');
    let out = rows;
    if (a) out = out.filter((o) => arr(o.authors).concat(o.author || []).some((x) => lc(x) === a));
    if (s) out = out.filter((o) => arr(o.series).some((x) => lc(x.replace(/\s*#[\w.]+$/, '')) === s || lc(x) === s));
    if (n) out = out.filter((o) => arr(o.narrators).some((x) => lc(x) === n));
    if (g) out = out.filter((o) => arr(o.genres).some((x) => lc(x) === g));
    if (t) out = out.filter((o) => arr(o.tags).some((x) => lc(x) === t));
    const sort = opt(p, 'sort') === undefined ? 'title' : v.oneOf(p.sort, 'sort', ['title', 'added', 'duration', 'year']);
    return [...out].sort(bySort[sort]);
  };

  add('getServerInfo', 'Check that Audiobookshelf answers: version, whether the API key works and belongs to a read-only user, and how many libraries and items the agent may see. Paths, settings and other users are not returned.', {}, [], async () => {
    const st = await api.status().catch(() => ({})); const me = await api.guard(); const libs = await api.libraries(); const ix = await api.index();
    return { reachable: true, version: st.version, key_ok: true, key_user_read_only: me.read_only_user, library_count: libs.length, item_count: ix.map.size, hide_lists_active: api.hiddenAny(api.cfg()) };
  });

  add('getProfile', 'The Audiobookshelf user behind the API key: user name, account type, permissions and the libraries it may open. No login token, no e-mail, no other users.', {}, [], async () => {
    const me = await api.guard(); const libs = await api.libraries();
    return { profile: { username: me.username, type: me.type, permissions: me.permissions, libraries: libs.map((l) => ({ id: l.id, name: l.name })) } };
  });

  add('listLibraries', 'List the libraries the agent may see: id, name, media type (book or podcast) and last scan. Folder paths and settings are not returned.', { page: S.page, page_size: S.pageSize(25) }, [], async (p) => {
    const pg = paging(p); return shape((await api.libraries()).map(api.libOut), pg, 'libraries');
  });

  add('getLibrary', 'One library by id with its item count and total duration computed from the items the agent may see. A library the agent may not open answers not found.', { library_id: S.lib }, ['library_id'], async (p) => {
    const l = await api.library(req(p, 'library_id')); const r = await api.visibleItems(l.id);
    return { library: { ...api.libOut(l), item_count: r.items.length, total_duration_seconds: Math.round(r.items.reduce((a, o) => a + (o.duration_seconds || 0), 0)) }, ...trunc(r) };
  });

  add('getLibraryStats', 'Statistics of one library computed from the items the agent may see: item count, total size and duration, number of authors, narrators, series, tags and genres, genre counts and the 5 longest items.', { library_id: S.lib }, ['library_id'], async (p) => {
    const l = await api.library(req(p, 'library_id')); const r = await api.visibleItems(l.id); const o = r.items;
    const cnt = (xs) => { const m = {}; for (const x of xs) m[x] = (m[x] || 0) + 1; return m; };
    const genres = cnt(o.flatMap((x) => arr(x.genres))); const authors = new Set(o.flatMap((x) => arr(x.authors).concat(x.author || []))); const narrators = new Set(o.flatMap((x) => arr(x.narrators)));
    const series = new Set(o.flatMap((x) => arr(x.series).map((s) => s.replace(/\s*#[\w.]+$/, '')))); const tags = new Set(o.flatMap((x) => arr(x.tags)));
    return { library_id: l.id, name: l.name, item_count: o.length, total_size_bytes: o.reduce((a, x) => a + (x.size_bytes || 0), 0), total_duration_seconds: Math.round(o.reduce((a, x) => a + (x.duration_seconds || 0), 0)), author_count: authors.size, narrator_count: narrators.size, series_count: series.size, tag_count: tags.size,
      genres: Object.entries(genres).map(([genre, count]) => ({ genre, count })).sort((a, b) => b.count - a.count).slice(0, 20), longest_items: [...o].sort(bySort.duration).slice(0, 5).map((x) => ({ id: x.id, title: x.title, duration_seconds: x.duration_seconds })), ...trunc(r) };
  });

  add('listItems', 'List the items (audiobooks or podcasts) the agent may see in pages: title, authors, narrators, series, duration, added date. Optional library, author, series, narrator, genre or tag filter and sort (title, added, duration, year). Paths are not returned.',
    { ...ITEM_FILTERS, page: S.page, page_size: S.pageSize(25) }, [], async (p) => {
      const pg = paging(p); const r = await api.visibleItems(opt(p, 'library_id') && v.id(p.library_id, 'library_id'));
      return shape(filterItems(r.items, p).map(brief), pg, 'items', trunc(r));
    });

  add('listRecentlyAdded', 'The most recently added items the agent may see, newest first (default 10, max 50).', { library_id: S.lib, limit: { type: 'integer', description: 'how many (default 10, max 50)' } }, [], async (p) => {
    const limit = intIn(p, 'limit', 10, 1, 50); const r = await api.visibleItems(opt(p, 'library_id') && v.id(p.library_id, 'library_id'));
    return { count: Math.min(r.items.length, limit), items: [...r.items].sort(bySort.added).slice(0, limit).map(brief), ...trunc(r) };
  });

  add('getItem', 'One audiobook or podcast by id: all metadata (description with credential lines removed), tags, genres, chapters count, the progress of the key\'s user and, for a podcast, its episode count. Hidden, other-library or unknown ids answer not found. File paths are not returned.', { item_id: S.item }, ['item_id'], async (p) => {
    const { raw, out } = await api.item(v.id(req(p, 'item_id'), 'item_id'));
    return { item: { ...out, chapters: out.media_type === 'book' ? api.chapters(raw).length : undefined, progress: api.progOut(raw.userMediaProgress) || undefined } };
  });

  add('getItemChapters', 'The chapters of one audiobook (id, start, end, title) in order.', { item_id: S.item }, ['item_id'], async (p) => {
    const { raw, out } = await api.item(v.id(req(p, 'item_id'), 'item_id')); const ch = api.chapters(raw);
    return { item_id: out.id, title: out.title, count: ch.length, chapters: ch };
  });

  add('searchLibrary', 'Search one library for items (title, subtitle, author, narrator, series, genre, tag). Only items the agent may see are returned; matching authors, series, narrators, tags and genres are taken from those items only.', { library_id: S.lib, query: { type: 'string', description: 'text to look for (1-100 characters)' }, limit: { type: 'integer', description: 'maximum items (default 10, max 25)' } }, ['library_id', 'query'], async (p) => {
    const q = v.text(req(p, 'query'), 'query', 100); const limit = intIn(p, 'limit', 10, 1, 25);
    const r = await api.search(v.id(req(p, 'library_id'), 'library_id'), q, 25);
    return { books: r.books.slice(0, limit).map(brief), podcasts: r.podcasts.slice(0, limit).map(brief), matching_authors: r.matching_authors, matching_series: r.matching_series, matching_narrators: r.matching_narrators, matching_tags: r.matching_tags, matching_genres: r.matching_genres };
  });

  const groups = (rows, keyFn) => { const m = new Map(); for (const o of rows) for (const k of keyFn(o)) { if (!m.has(k)) m.set(k, []); m.get(k).push(o); } return m; };
  const seqOf = (o, name) => { const s = arr(o.series).find((x) => x.replace(/\s*#[\w.]+$/, '') === name); const m = s && /#([\w.]+)$/.exec(s); return m ? m[1] : undefined; };
  const seriesName = (s) => s.replace(/\s*#[\w.]+$/, '');
  add('listSeries', 'List the series the agent may see in one library with the number of visible items in each (computed here), in pages.', { library_id: S.lib, page: S.page, page_size: S.pageSize(25) }, ['library_id'], async (p) => {
    const pg = paging(p); const lid = v.id(req(p, 'library_id'), 'library_id'); const r = await api.visibleItems(lid); const ids = new Map();
    const g = groups(r.items, (o) => arr(o.series).map(seriesName));
    return shape([...g.entries()].map(([name, rows]) => ({ id: ids.get(name), name, item_count: rows.length, total_duration_seconds: Math.round(rows.reduce((a, o) => a + (o.duration_seconds || 0), 0)) })).sort((a, b) => lc(a.name).localeCompare(lc(b.name))), pg, 'series', trunc(r));
  });

  add('getSeries', 'One series by name in one library: its visible items in reading order (sequence number when known).', { library_id: S.lib, name: { type: 'string', description: 'series name as listSeries returns it' } }, ['library_id', 'name'], async (p) => {
    const name = v.text(req(p, 'name'), 'name', 200); const r = await api.visibleItems(v.id(req(p, 'library_id'), 'library_id'));
    const rows = r.items.filter((o) => arr(o.series).some((s) => lc(seriesName(s)) === lc(name)));
    if (!rows.length) { const e = new Error('Not found'); e.code = 'not_found'; e.statusCode = 404; throw e; }
    const seq = (o) => { const x = parseFloat(seqOf(o, arr(o.series).map(seriesName).find((s) => lc(s) === lc(name)))); return Number.isFinite(x) ? x : 1e9; };
    return { series: { name: arr(rows[0].series).map(seriesName).find((s) => lc(s) === lc(name)), item_count: rows.length, items: [...rows].sort((a, b) => seq(a) - seq(b)).map((o) => ({ ...brief(o), sequence: seqOf(o, arr(o.series).map(seriesName).find((s) => lc(s) === lc(name))) })) } };
  });

  const personList = (label, key, field) => async (p) => {
    const pg = paging(p, 50); const lid = v.id(req(p, 'library_id'), 'library_id'); const r = await api.visibleItems(lid); const ids = key ? await api.nameMap(lid, key).catch(() => new Map()) : new Map();
    const g = groups(r.items, field);
    return shape([...g.entries()].map(([name, rows]) => ({ id: ids.get(name), name, item_count: rows.length })).sort((a, b) => lc(a.name).localeCompare(lc(b.name))), pg, label, trunc(r));
  };
  add('listAuthors', 'List the authors of the items the agent may see in one library with their item counts (computed here, so authors who only have hidden items do not appear), in pages.', { library_id: S.lib, page: S.page, page_size: S.pageSize(50) }, ['library_id'], personList('authors', 'authors', (o) => arr(o.authors).concat(o.author || [])));
  add('listNarrators', 'List the narrators of the items the agent may see in one library with their item counts, in pages.', { library_id: S.lib, page: S.page, page_size: S.pageSize(50) }, ['library_id'], personList('narrators', null, (o) => arr(o.narrators)));

  add('getAuthor', 'One author by name in one library: their visible items. An author with no visible item answers not found.', { library_id: S.lib, name: { type: 'string', description: 'author name as listAuthors returns it' } }, ['library_id', 'name'], async (p) => {
    const name = v.text(req(p, 'name'), 'name', 200); const r = await api.visibleItems(v.id(req(p, 'library_id'), 'library_id'));
    const rows = r.items.filter((o) => arr(o.authors).concat(o.author || []).some((a) => lc(a) === lc(name)));
    if (!rows.length) { const e = new Error('Not found'); e.code = 'not_found'; e.statusCode = 404; throw e; }
    return { author: { name: arr(rows[0].authors).concat(rows[0].author || []).find((a) => lc(a) === lc(name)), item_count: rows.length, items: rows.map(brief) } };
  });

  add('listTagsAndGenres', 'The tags and genres used by the items the agent may see in one library, with counts computed from those items. Hidden tags are not listed.', { library_id: S.lib }, ['library_id'], async (p) => {
    const r = await api.visibleItems(v.id(req(p, 'library_id'), 'library_id')); const cnt = (xs) => { const m = {}; for (const x of xs) m[x] = (m[x] || 0) + 1; return Object.entries(m).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || lc(a.name).localeCompare(lc(b.name))); };
    return { tags: cnt(r.items.flatMap((o) => arr(o.tags))), genres: cnt(r.items.flatMap((o) => arr(o.genres))), ...trunc(r) };
  });

  add('listCollections', 'List the collections that hold items the agent may see: name and the visible items in each (a collection whose items are all hidden is not listed).', { page: S.page, page_size: S.pageSize(25) }, [], async (p) => {
    const pg = paging(p); return shape((await api.collections()).map((c) => ({ id: c.id, library_id: c.library_id, name: c.name, description: c.description, item_count: c.items.length })), pg, 'collections');
  });
  add('getCollection', 'One collection by id with its visible items. Unknown, hidden or fully hidden collections answer not found.', { collection_id: { type: 'string', description: 'collection id as listCollections returns it' } }, ['collection_id'], async (p) => {
    const id = v.id(req(p, 'collection_id'), 'collection_id'); const c = (await api.collections()).find((x) => x.id === id); if (!c) { const e = new Error('Not found'); e.code = 'not_found'; e.statusCode = 404; throw e; }
    return { collection: { ...c, items: c.items.map(brief) } };
  });
  add('listPlaylists', "List the key user's own playlists: name and the number of items the agent may see in each.", { page: S.page, page_size: S.pageSize(25) }, [], async (p) => {
    const pg = paging(p); return shape((await api.playlists()).map((c) => ({ id: c.id, library_id: c.library_id, name: c.name, description: c.description, item_count: c.items.length, last_update: c.last_update })), pg, 'playlists');
  });
  add('getPlaylist', 'One of the key user\'s playlists by id with the items the agent may see (hidden items are left out).', { playlist_id: { type: 'string', description: 'playlist id as listPlaylists returns it' } }, ['playlist_id'], async (p) => {
    const id = v.id(req(p, 'playlist_id'), 'playlist_id'); const c = (await api.playlists()).find((x) => x.id === id); if (!c) { const e = new Error('Not found'); e.code = 'not_found'; e.statusCode = 404; throw e; }
    return { playlist: { ...c, items: c.items.map((i) => ({ ...brief(i.item), episode_id: i.episode_id })) } };
  });

  add('getItemProgress', "The key user's listening progress of one item (and optionally one podcast episode): progress 0-1, current time, finished flag. No progress yet answers progress null.", { item_id: S.item, episode_id: { type: 'string', description: 'podcast episode id (podcasts only)' } }, ['item_id'], async (p) => {
    const id = v.id(req(p, 'item_id'), 'item_id'); return { item_id: id, progress: await api.progress(id, opt(p, 'episode_id')) };
  });
  add('listItemsInProgress', 'The items the key user started and did not finish (continue listening), most recent first, only items the agent may see.', { page: S.page, page_size: S.pageSize(25) }, [], async (p) => {
    const pg = paging(p); return shape((await api.inProgress()).map((r) => ({ ...brief(r.item), last_update: r.last_update, episode: r.episode })), pg, 'items');
  });
  add('listFinishedItems', 'The items the key user finished listening to, most recently finished first, only items the agent may see.', { page: S.page, page_size: S.pageSize(25) }, [], async (p) => {
    const pg = paging(p); const ix = await api.index(); const rows = (await api.progressAll()).filter((x) => x.finished && !x.episode_id).sort((a, b) => (b.finished_at || 0) - (a.finished_at || 0));
    return shape(rows.map((x) => ({ ...brief(ix.map.get(x.item_id)), finished_at: x.finished_at })), pg, 'items');
  });
  add('listBookmarks', "The key user's bookmarks (item, title, time) on items the agent may see.", { page: S.page, page_size: S.pageSize(50) }, [], async (p) => {
    const pg = paging(p, 50); return shape(await api.bookmarks(), pg, 'bookmarks');
  });
  add('listPodcastEpisodes', 'The episodes of one podcast (title, season, episode, publication date, duration), newest first, in pages.', { item_id: S.item, page: S.page, page_size: S.pageSize(25) }, ['item_id'], async (p) => {
    const pg = paging(p); const { raw, out } = await api.item(v.id(req(p, 'item_id'), 'item_id'));
    if (out.media_type !== 'podcast') throw bad('item_id is not a podcast');
    return shape(api.episodes(raw).sort((a, b) => (b.published_at || 0) - (a.published_at || 0)), pg, 'episodes', { podcast: out.title });
  });
  add('listRecentEpisodes', 'The newest podcast episodes of one podcast library, only podcasts the agent may see.', { library_id: S.lib, limit: { type: 'integer', description: 'how many (default 10, max 50)' } }, ['library_id'], async (p) => {
    const e = await api.recentEpisodes(v.id(req(p, 'library_id'), 'library_id'), intIn(p, 'limit', 10, 1, 50), 0); return { count: e.length, episodes: e };
  });
  add('getListeningStats', "The key user's listening time from the items the agent may see: total seconds and the 50 most listened items. (Days and totals that include hidden items are not returned.)", {}, [], async () => api.listeningStats());
  add('listListeningSessions', "The key user's recent listening sessions (up to 250) on items the agent may see: item, start time, listening time. Device and IP details are not returned.", { page: S.page, page_size: S.pageSize(25) }, [], async (p) => {
    const pg = paging(p); const r = await api.sessions(5); return shape(r.sessions, pg, 'sessions');
  });

  return T.map((t) => ({ ...t, description: t.description.length > 600 ? t.description.slice(0, 600) : t.description }));
}

module.exports = { tools };
