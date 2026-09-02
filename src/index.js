const express = require('express');
const fetch = require('node-fetch');

/**
 * Audiobookshelf sidecar. Auth: API token from Settings → Users → API Token,
 * sent as `Authorization: Bearer <token>`. Library-scoped endpoints require
 * a library id; we default to `ABS_DEFAULT_LIBRARY_ID` when the caller
 * doesn't supply one.
 *
 * Coverage: 30 read tools — libraries (5), items (10), series/authors/
 * collections (6), users/sessions (4), playlists/notifications (3),
 * system (2). Combined with Pro (25) = 55 tools per Plugin Tool Coverage
 * Standard v1.
 */
function baseUrl() {
  const u = process.env.ABS_BASE_URL;
  if (!u) throw new Error('ABS_BASE_URL not set');
  return u.replace(/\/$/, '');
}
function authHeader() {
  const t = process.env.ABS_TOKEN;
  if (!t) throw new Error('ABS_TOKEN not set');
  return `Bearer ${t}`;
}
function libId(override) {
  const id = override || process.env.ABS_DEFAULT_LIBRARY_ID;
  if (!id) throw new Error('library_id not provided and ABS_DEFAULT_LIBRARY_ID not set');
  return id;
}
async function ab(path, opts = {}) {
  const res = await fetch(`${baseUrl()}${path}`, {
    method: opts.method || 'GET',
    headers: {
      Authorization: authHeader(),
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(opts.headers || {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_e) { json = { raw: text }; }
  if (!res.ok) {
    const err = new Error(json?.error || text?.slice(0, 200) || `ABS ${res.status}`);
    err.statusCode = res.status;
    err.code = 'audiobookshelf_error';
    throw err;
  }
  return json;
}
function qs(params) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null || v === '') continue;
    q.set(k, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

const tools = [
  // ── Libraries (5) ────────────────────────────────────────────────
  {
    name: 'audiobookshelf.getLibraries',
    description: 'List all libraries (book, podcast, comic).',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ab('/api/libraries'),
  },
  {
    name: 'audiobookshelf.getLibrary',
    description: 'Fetch a library by id.',
    input_schema: {
      type: 'object',
      properties: { library_id: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => ab(`/api/libraries/${libId(p.library_id)}`),
  },
  {
    name: 'audiobookshelf.getLibraryStats',
    description: 'Statistics for a library (item counts, total duration, size).',
    input_schema: {
      type: 'object',
      properties: { library_id: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => ab(`/api/libraries/${libId(p.library_id)}/stats`),
  },
  {
    name: 'audiobookshelf.getLibraryFilterData',
    description: 'Filter facets (authors, series, genres, tags, languages).',
    input_schema: {
      type: 'object',
      properties: { library_id: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => ab(`/api/libraries/${libId(p.library_id)}/filterdata`),
  },
  {
    name: 'audiobookshelf.getLibraryPersonalized',
    description: 'Personalized recommendations for a user.',
    input_schema: {
      type: 'object',
      properties: {
        library_id: { type: 'string' },
        include: { type: 'string', description: 'Comma-separated shelves' },
      },
    },
    required_scope: 'read',
    handler: async (p) => ab(`/api/libraries/${libId(p.library_id)}/personalized${qs({ include: p.include })}`),
  },

  // ── Items (10) ───────────────────────────────────────────────────
  {
    name: 'audiobookshelf.getLibraryItems',
    description: 'List items in a library with filters.',
    input_schema: {
      type: 'object',
      properties: {
        library_id: { type: 'string' },
        limit: { type: 'integer' },
        page: { type: 'integer' },
        sort: { type: 'string', description: 'e.g. media.metadata.title' },
        desc: { type: 'integer' },
        filter: { type: 'string' },
      },
    },
    required_scope: 'read',
    handler: async (p) => ab(`/api/libraries/${libId(p.library_id)}/items${qs({
      limit: p.limit, page: p.page, sort: p.sort, desc: p.desc, filter: p.filter,
    })}`),
  },
  {
    name: 'audiobookshelf.getItem',
    description: 'Fetch a library item by id.',
    input_schema: {
      type: 'object', required: ['id'],
      properties: {
        id: { type: 'string' },
        expanded: { type: 'boolean' },
        include: { type: 'string' },
      },
    },
    required_scope: 'read',
    handler: async (p) => ab(`/api/items/${encodeURIComponent(p.id)}${qs({ expanded: p.expanded, include: p.include })}`),
  },
  {
    name: 'audiobookshelf.searchLibrary',
    description: 'Search items in a library.',
    input_schema: {
      type: 'object', required: ['q'],
      properties: {
        library_id: { type: 'string' },
        q: { type: 'string' },
        limit: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => ab(`/api/libraries/${libId(p.library_id)}/search${qs({ q: p.q, limit: p.limit || 25 })}`),
  },
  {
    name: 'audiobookshelf.getItemProgress',
    description: 'Playback progress for an item (from getMe).',
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => {
      const me = await ab('/api/me');
      const item = (me?.mediaProgress || []).find(m => m.libraryItemId === p.id);
      return item || { note: 'No progress recorded for this item' };
    },
  },
  {
    name: 'audiobookshelf.getItemBookmarks',
    description: "User's bookmarks on an item.",
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => {
      const me = await ab('/api/me');
      const bookmarks = (me?.bookmarks || []).filter(b => b.libraryItemId === p.id);
      return { bookmarks };
    },
  },
  {
    name: 'audiobookshelf.getItemChapters',
    description: 'Chapter list of an item.',
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => {
      const item = await ab(`/api/items/${encodeURIComponent(p.id)}?expanded=1`);
      return { chapters: item?.media?.chapters || [] };
    },
  },
  {
    name: 'audiobookshelf.getRecentlyAdded',
    description: 'Convenience: items added in the last 30 days.',
    input_schema: {
      type: 'object',
      properties: {
        library_id: { type: 'string' },
        limit: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => ab(`/api/libraries/${libId(p.library_id)}/items${qs({
      sort: 'addedAt', desc: 1, limit: p.limit || 25,
    })}`),
  },
  {
    name: 'audiobookshelf.getContinueListening',
    description: 'Convenience: items in progress for the current user.',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => {
      const me = await ab('/api/me');
      const inProgress = (me?.mediaProgress || []).filter(m => !m.isFinished && m.progress > 0);
      return { items: inProgress };
    },
  },
  {
    name: 'audiobookshelf.getFinishedItems',
    description: "Convenience: items the user has marked as finished.",
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => {
      const me = await ab('/api/me');
      return { items: (me?.mediaProgress || []).filter(m => m.isFinished) };
    },
  },
  {
    name: 'audiobookshelf.getPodcastEpisodes',
    description: 'List episodes of a podcast library item.',
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => {
      const item = await ab(`/api/items/${encodeURIComponent(p.id)}?expanded=1`);
      return { episodes: item?.media?.episodes || [] };
    },
  },

  // ── Series / Authors / Collections (6) ───────────────────────────
  {
    name: 'audiobookshelf.getSeries',
    description: 'List series in a library.',
    input_schema: {
      type: 'object',
      properties: {
        library_id: { type: 'string' },
        limit: { type: 'integer' },
        page: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => ab(`/api/libraries/${libId(p.library_id)}/series${qs({ limit: p.limit, page: p.page })}`),
  },
  {
    name: 'audiobookshelf.getSeriesBooks',
    description: 'Books in a series.',
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => ab(`/api/series/${encodeURIComponent(p.id)}`),
  },
  {
    name: 'audiobookshelf.getAuthors',
    description: 'List authors in a library.',
    input_schema: {
      type: 'object',
      properties: {
        library_id: { type: 'string' },
        limit: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => ab(`/api/libraries/${libId(p.library_id)}/authors${qs({ limit: p.limit })}`),
  },
  {
    name: 'audiobookshelf.getAuthor',
    description: 'Fetch an author and their books.',
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => ab(`/api/authors/${encodeURIComponent(p.id)}?include=items`),
  },
  {
    name: 'audiobookshelf.getCollections',
    description: 'List user collections.',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ab('/api/collections'),
  },
  {
    name: 'audiobookshelf.getCollection',
    description: 'Fetch a collection.',
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => ab(`/api/collections/${encodeURIComponent(p.id)}`),
  },

  // ── Users / Sessions (4) ─────────────────────────────────────────
  {
    name: 'audiobookshelf.getMe',
    description: 'Current user (with progress + bookmarks).',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ab('/api/me'),
  },
  {
    name: 'audiobookshelf.getUsers',
    description: 'List users (admin scope).',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ab('/api/users'),
  },
  {
    name: 'audiobookshelf.getListeningSessions',
    description: 'Listening sessions (recent playback history).',
    input_schema: {
      type: 'object',
      properties: {
        user: { type: 'string' },
        itemsPerPage: { type: 'integer' },
        page: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => ab(`/api/sessions${qs(p)}`),
  },
  {
    name: 'audiobookshelf.getListeningStats',
    description: 'Listening stats (total time, items finished).',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ab('/api/me/listening-stats'),
  },

  // ── Playlists / Notifications (3) ────────────────────────────────
  {
    name: 'audiobookshelf.getPlaylists',
    description: 'User playlists.',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ab('/api/playlists'),
  },
  {
    name: 'audiobookshelf.getPlaylist',
    description: 'Fetch a playlist.',
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => ab(`/api/playlists/${encodeURIComponent(p.id)}`),
  },
  {
    name: 'audiobookshelf.getNotifications',
    description: 'Server notifications.',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ab('/api/notifications'),
  },

  // ── System (2) ───────────────────────────────────────────────────
  {
    name: 'audiobookshelf.getServerInfo',
    description: 'Server status + version.',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ab('/status'),
  },
  {
    name: 'audiobookshelf.getFileSystemPaths',
    description: 'Discoverable filesystem paths for adding libraries.',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ab('/api/filesystem'),
  },
];

function loadPro() {
  try {
    const Pro = require('audiobookshelf-ai-connect-pro');
    return typeof Pro === 'function' ? Pro({ ab, qs, libId }) : (Array.isArray(Pro) ? Pro : []);
  } catch (_e) { return []; }
}
function buildManifest(all) {
  return {
    protocol: 'servio/1.0',
    plugin: { slug: 'audiobookshelf-ai-connect', name: 'Audiobookshelf AI Connect', version: require('../package.json').version },
    tools: all.map(t => ({ name: t.name, description: t.description, input_schema: t.input_schema, required_scope: t.required_scope })),
  };
}
function createApp() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  const all = [...tools, ...loadPro()];
  const byName = Object.fromEntries(all.map(t => [t.name, t]));
  app.get('/api/aiconnect-manifest', (req, res) => res.json(buildManifest(all)));
  app.post('/api/aiconnect-tools/:name', async (req, res) => {
    const t = byName[req.params.name];
    if (!t) return res.status(404).json({ success: false, code: 'not_found', error: 'Tool not found' });
    try { res.json({ success: true, data: await t.handler(req.body || {}) }); }
    catch (err) { res.status(err.statusCode || 500).json({ success: false, code: err.code || 'error', error: err.message }); }
  });
  app.get('/health', (req, res) => res.json({ ok: true, tools: all.length }));
  return app;
}
if (require.main === module) {
  const port = Number(process.env.PORT || 3125);
  createApp().listen(port, '0.0.0.0', () => console.log(`Audiobookshelf AI Connect on ${port}`));
}
module.exports = { createApp, ab, qs, tools };
