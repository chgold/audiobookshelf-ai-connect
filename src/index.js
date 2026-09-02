const express = require('express');
const fetch = require('node-fetch');

/**
 * Audiobookshelf sidecar. Auth: API token from Settings → Users → API Token,
 * sent as `Authorization: Bearer <token>`. Library-scoped endpoints require
 * a library id; we default to `ABS_DEFAULT_LIBRARY_ID` when the caller
 * doesn't supply one.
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
      'Authorization': authHeader(),
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      ...(opts.headers || {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_e) {}
  if (!res.ok) {
    const err = new Error(json?.error || text?.slice(0, 200) || `ABS API ${res.status}`);
    err.statusCode = res.status;
    err.code = 'audiobookshelf_error';
    throw err;
  }
  return json;
}

const tools = [
  {
    name: 'audiobookshelf.getMe',
    description: 'Return the user bound to the current token (with progress + bookmarks).',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ab('/api/me'),
  },
  {
    name: 'audiobookshelf.getLibraries',
    description: 'List all libraries (book, podcast, or comic).',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ab('/api/libraries'),
  },
  {
    name: 'audiobookshelf.getLibraryItems',
    description: 'List items (books/podcasts) in a library.',
    input_schema: {
      type: 'object',
      properties: {
        library_id: { type: 'string' },
        limit: { type: 'integer' },
        page: { type: 'integer' },
        sort: { type: 'string', description: 'e.g. "media.metadata.title"' },
        desc: { type: 'boolean' },
        filter: { type: 'string', description: 'e.g. "authors.Author%20Name"' },
      },
    },
    required_scope: 'read',
    handler: async (p) => {
      const qs = new URLSearchParams();
      if (p.limit) qs.set('limit', String(p.limit));
      if (p.page) qs.set('page', String(p.page));
      if (p.sort) qs.set('sort', p.sort);
      if (p.desc !== undefined) qs.set('desc', p.desc ? '1' : '0');
      if (p.filter) qs.set('filter', p.filter);
      const q = qs.toString();
      return ab(`/api/libraries/${encodeURIComponent(libId(p.library_id))}/items${q ? '?' + q : ''}`);
    },
  },
  {
    name: 'audiobookshelf.getItem',
    description: 'Fetch a library item by id (book/podcast with all metadata).',
    input_schema: {
      type: 'object', required: ['item_id'],
      properties: {
        item_id: { type: 'string' },
        expanded: { type: 'boolean', description: 'Include tracks + progress' },
      },
    },
    required_scope: 'read',
    handler: async (p) => ab(`/api/items/${encodeURIComponent(p.item_id)}${p.expanded ? '?expanded=1' : ''}`),
  },
  {
    name: 'audiobookshelf.searchLibrary',
    description: 'Search a library by title/author/series.',
    input_schema: {
      type: 'object', required: ['q'],
      properties: {
        library_id: { type: 'string' },
        q: { type: 'string' },
        limit: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => {
      const qs = new URLSearchParams({ q: p.q });
      if (p.limit) qs.set('limit', String(p.limit));
      return ab(`/api/libraries/${encodeURIComponent(libId(p.library_id))}/search?${qs.toString()}`);
    },
  },
  {
    name: 'audiobookshelf.getSeries',
    description: 'List series in a library.',
    input_schema: {
      type: 'object',
      properties: {
        library_id: { type: 'string' },
        limit: { type: 'integer' },
        page: { type: 'integer' },
        sort: { type: 'string' },
      },
    },
    required_scope: 'read',
    handler: async (p) => {
      const qs = new URLSearchParams();
      if (p.limit) qs.set('limit', String(p.limit));
      if (p.page) qs.set('page', String(p.page));
      if (p.sort) qs.set('sort', p.sort);
      const q = qs.toString();
      return ab(`/api/libraries/${encodeURIComponent(libId(p.library_id))}/series${q ? '?' + q : ''}`);
    },
  },
  {
    name: 'audiobookshelf.getAuthors',
    description: 'List authors (with book counts).',
    input_schema: {
      type: 'object',
      properties: { library_id: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => ab(`/api/libraries/${encodeURIComponent(libId(p.library_id))}/authors`),
  },
  {
    name: 'audiobookshelf.getRecentlyAdded',
    description: 'Recently-added items across libraries.',
    input_schema: {
      type: 'object',
      properties: {
        library_id: { type: 'string' },
        limit: { type: 'integer', description: 'default 10' },
      },
    },
    required_scope: 'read',
    handler: async (p) => ab(`/api/libraries/${encodeURIComponent(libId(p.library_id))}/recent-shelves?limit=${p.limit || 10}`),
  },
  {
    name: 'audiobookshelf.getListeningSessions',
    description: "List the user's recent listening sessions.",
    input_schema: {
      type: 'object',
      properties: {
        user_id: { type: 'string', description: 'Filter to a user (admin only)' },
        limit: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => {
      const qs = new URLSearchParams();
      if (p.user_id) qs.set('userId', p.user_id);
      if (p.limit) qs.set('itemsPerPage', String(p.limit));
      const q = qs.toString();
      return ab(`/api/sessions${q ? '?' + q : ''}`);
    },
  },
];

function loadPro() {
  try {
    const Pro = require('audiobookshelf-ai-connect-pro');
    return typeof Pro === 'function' ? Pro({ ab, libId }) : (Array.isArray(Pro) ? Pro : []);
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
module.exports = { createApp, ab, tools };
