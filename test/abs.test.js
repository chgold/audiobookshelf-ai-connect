'use strict';
// node --test test/   - unit tests against a fake Audiobookshelf (no network). Live run: /workspace/platforms/sidecar-instances/qa/plans/audiobookshelf.js
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const kit = require('../src/lib/servio-sidecar-kit');
const { createApp } = require('../src/index');
const { v, safeUrl, safeText } = require('../src/services/absApi');
const { tools } = require('../src/tools');
const { testUsers, listen, token, call } = require('./helpers');

const KEY = 'abskey_SECRETVALUE'; const LOGIN = 'LOGINTOKENSECRET1'; const DS = 'DESCSECRETXYZ'; const seen = []; let TYPE = 'user'; let PERMS = { update: false, delete: false, upload: false };
const L1 = 'lib00001-aaaa'; const L2 = 'lib00002-vault';
const it = (id, title, tags, extra = {}) => ({ id, libraryId: L1, mediaType: 'book', addedAt: 1, updatedAt: 2, size: 10, isMissing: false, path: '/srv/books/' + title, media: { tags, duration: 100, numTracks: 1, numChapters: 0, metadata: { title, authorName: 'Ann Author', narratorName: 'Nick', seriesName: 'Saga #1', genres: ['Fiction'], description: `About ${title}`, ...extra } } });
const ITEMS = [it('item0001-aaaa', 'Visible One', ['fantasy']), it('item0002-aaaa', 'Secret Salary', ['private']), it('item0003-aaaa', 'Credential Book', ['x'], { description: `intro\nadmin password: ${DS}\noutro` }), it('item0004-aaaa', 'Lonely Tale', [], { authorName: 'Hidden Only', seriesName: '' })];
ITEMS[3].media.tags = ['private'];
function upstream() {
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'); seen.push({ method: req.method, path: u.pathname, auth: req.headers.authorization });
    const send = (st, b) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(b === undefined ? '' : JSON.stringify(b)); };
    if (u.pathname === '/status') return send(200, { serverVersion: '2.39.0', isInit: true, authMethods: ['local'], ConfigPath: '/srv/config' });
    if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, {});
    if (u.pathname === '/api/me') return send(200, { id: 'user0001-aaaa', username: 'ai-reader', type: TYPE, token: LOGIN, isActive: true, permissions: PERMS, librariesAccessible: [L1], mediaProgress: [{ libraryItemId: 'item0001-aaaa', progress: 0.5, currentTime: 50, duration: 100, isFinished: false }, { libraryItemId: 'item0002-aaaa', progress: 1, isFinished: true }], bookmarks: [] });
    if (u.pathname === '/api/libraries') return send(200, { libraries: [{ id: L1, name: 'Books', mediaType: 'book', folders: [{ fullPath: '/srv/books' }] }] });
    let m = /^\/api\/libraries\/([^/]+)\/items$/.exec(u.pathname); if (m) { const nat = ITEMS.filter((i) => !i.media.tags.includes('private')); return send(200, { results: m[1] === L1 ? nat : [], total: m[1] === L1 ? nat.length : 0 }); }
    m = /^\/api\/libraries\/([^/]+)\/search$/.exec(u.pathname); if (m) return send(200, { book: ITEMS.filter((i) => !i.media.tags.includes('private')).map((i) => ({ libraryItem: i })), tags: [{ name: 'private', numItems: 2 }], authors: [{ name: 'Hidden Only' }], series: [], narrators: [], genres: [] });
    m = /^\/api\/libraries\/([^/]+)\/authors$/.exec(u.pathname); if (m) return send(200, { authors: [{ id: 'auth0001-aaaa', name: 'Ann Author' }, { id: 'auth0002-aaaa', name: 'Hidden Only' }] });
    m = /^\/api\/items\/([^/]+)$/.exec(u.pathname); if (m) { const x = ITEMS.find((i) => i.id === m[1]); return x ? (x.id === 'item0002-aaaa' ? send(403) : send(200, { ...x, userMediaProgress: { libraryItemId: x.id, progress: 0.5, currentTime: 50, duration: 100 } })) : send(404); }
    if (u.pathname === '/api/playlists') return send(200, { playlists: [{ id: 'play0001-aaaa', libraryId: L1, name: 'Mine', items: [{ libraryItemId: 'item0001-aaaa' }, { libraryItemId: 'item0002-aaaa' }] }] });
    if (u.pathname === '/api/collections') return send(200, { collections: [{ id: 'coll0001-aaaa', libraryId: L1, name: 'All hidden', books: [{ id: 'item0002-aaaa' }] }, { id: 'coll0002-aaaa', libraryId: L1, name: 'Mixed', books: [{ id: 'item0001-aaaa' }, { id: 'item0002-aaaa' }] }] });
    if (u.pathname === '/api/me/items-in-progress') return send(200, { libraryItems: [{ id: 'item0001-aaaa' }, { id: 'item0002-aaaa' }] });
    return send(404);
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, url: `http://127.0.0.1:${srv.address().port}` })));
}
async function boot(extra = {}) {
  const up = await upstream(); const dataDir = require('fs').mkdtempSync(require('os').tmpdir() + '/abs-');
  const app = createApp({ upstreamEnv: { ABS_BASE_URL: up.url, ABS_TOKEN: KEY, ...extra }, users: testUsers(kit), dataDir, env: { SERVIO_PUBLIC_URL: 'http://127.0.0.1:1' } });
  const s = await listen(app); const tok = await token(s.base, { user: 'reader', scope: 'read' });
  const run = async (t, body) => { const r = await call(s.base, `audiobookshelf.${t}`, tok, body); const j = await r.json(); return { status: r.status, data: j.data !== undefined ? j.data : j.result !== undefined ? j.result : j, raw: j }; };
  return { run, close: () => { s.srv.close(); up.srv.close(); } };
}

test('validators', () => {
  assert.throws(() => v.id('../x'), /id/); assert.throws(() => v.id('a;b;c;d;e;f;g;h'), /id/); assert.equal(v.id('item0001-aaaa'), 'item0001-aaaa');
  assert.throws(() => v.int(0, 'p', 1, 5)); assert.equal(v.int('3', 'p', 1, 5), 3);
  assert.equal(safeUrl('https://u:p@x.test/a?token=abc&b=1'), 'https://x.test/a?token=[redacted]&b=1');
  assert.ok(!safeText('a\nadmin password: ZZZ\nb').includes('ZZZ')); assert.equal(safeText('<b>hi</b> there'), 'hi there');
});
test('28 read tools, all read scope, names get / list / search', () => {
  const t = tools({}); assert.equal(t.length, 28); assert.ok(t.every((x) => x.required_scope === 'read' && /^audiobookshelf\.(get|list|search)[A-Z]/.test(x.name)));
});
test('hidden item = 404 like a missing one (upstream says 403), tag hide-list, redaction, no login token or path', async () => {
  const b = await boot({ ABS_HIDDEN_TAGS: 'fantasy' });
  try {
    const hid = await b.run('getItem', { item_id: 'item0002-aaaa' }); const mis = await b.run('getItem', { item_id: 'item9999-zzzz' }); assert.equal(hid.status, 404); assert.equal(mis.status, 404);
    assert.equal((await b.run('getItem', { item_id: 'item0001-aaaa' })).status, 404, 'operator hide-list tag fantasy');
    const c = await b.run('getItem', { item_id: 'item0003-aaaa' }); assert.equal(c.status, 200); const j = JSON.stringify(c.data); assert.ok(!j.includes(DS) && !j.includes('/srv/') && !j.includes(LOGIN) && j.includes('line redacted'));
    const ps = await b.run('getProfile', {}); assert.ok(!JSON.stringify(ps.data).includes(LOGIN));
    const li = await b.run('listItems', {}); assert.equal(li.data.total, 1); assert.equal(li.data.items[0].title, 'Credential Book');
  } finally { b.close(); }
});
test('lists are rebuilt from visible items: authors, search sections, playlists, collections, progress', async () => {
  const b = await boot();
  try {
    const au = await b.run('listAuthors', { library_id: L1 }); assert.deepEqual(au.data.authors.map((a) => a.name), ['Ann Author']);
    const se = await b.run('searchLibrary', { library_id: L1, query: 'private' }); assert.equal(se.data.books.length, 0); assert.deepEqual(se.data.matching_tags, []); assert.ok(!JSON.stringify(se.data).includes('Hidden Only'));
    const pl = await b.run('listPlaylists', {}); assert.equal(pl.data.playlists[0].item_count, 1);
    const co = await b.run('listCollections', {}); assert.deepEqual(co.data.collections.map((c) => c.name), ['Mixed']); assert.equal(co.data.collections[0].item_count, 1);
    assert.equal((await b.run('getCollection', { collection_id: 'coll0001-aaaa' })).status, 404);
    const ip = await b.run('listItemsInProgress', {}); assert.deepEqual(ip.data.items.map((i) => i.title), ['Visible One']);
    assert.equal((await b.run('getLibrary', { library_id: L2 })).status, 404);
    const bh = await boot({ ABS_HIDDEN_LIBRARIES: 'books' }); try { assert.equal((await bh.run('getLibrary', { library_id: L1 })).status, 404, 'operator hide-list library'); assert.equal((await bh.run('listLibraries', {})).data.total, 0); } finally { bh.close(); }
    const st = await b.run('getLibraryStats', { library_id: L1 }); assert.equal(st.data.item_count, 2); assert.ok(!JSON.stringify(st.data).includes('Secret Salary'));
  } finally { b.close(); }
});
test('only GET requests on the allow-list; unknown parameters and bad ids are refused', async () => {
  const b = await boot();
  try {
    seen.length = 0; await b.run('listLibraries', {}); await b.run('getItem', { item_id: 'item0001-aaaa' }); await b.run('listPlaylists', {});
    assert.ok(seen.length > 0 && seen.every((s) => s.method === 'GET')); assert.ok(!seen.some((s) => /remove-from-continue|checknew|notifications|backups|apply|users/.test(s.path)));
    assert.equal((await b.run('getItem', { item_id: 'item0001-aaaa', evil: 1 })).status, 422); assert.equal((await b.run('getItem', { item_id: '../x' })).status, 422);
  } finally { b.close(); }
});
test('an admin key or a user with update / delete / upload is refused', async () => {
  const b = await boot();
  try {
    TYPE = 'admin'; await new Promise((r) => setTimeout(r, 1)); let r = await b.run('listLibraries', {}); assert.ok([403, 502].includes(r.status), 'admin'); assert.equal(r.raw.code || (r.raw.error && r.raw.error.code), 'key_not_read_only');
  } finally { TYPE = 'user'; b.close(); }
  PERMS = { update: true, delete: false, upload: false }; const b2 = await boot();
  try { const r = await b2.run('listItems', {}); assert.ok([403, 502].includes(r.status), 'update permission'); assert.ok(!JSON.stringify(r.raw).includes(KEY)); } finally { PERMS = { update: false, delete: false, upload: false }; b2.close(); }
});
