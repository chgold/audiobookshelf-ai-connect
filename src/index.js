'use strict';
/**
 * Audiobookshelf AI Connect - Servio sidecar for Audiobookshelf (self-hosted audiobooks and podcasts), over its REST API.
 *
 * 2.0.0 is a rewrite (Deep Research round, 2026-12-24). 1.x had no inbound auth (anyone who reached the port could read everything the API token could), listened on 0.0.0.0, returned raw answers
 * (the user's own login token from /me, server paths, titles of items the user may not see) and treated 403 and 404 differently. Now:
 *   - inbound: OAuth 2 + PKCE, scope check, per-user rate limit, 127.0.0.1 bind (servio-sidecar-kit 1.2.0, vendored in src/lib);
 *   - upstream: src/services/absApi.js - GET only on a fixed allow-list, the API key of a NORMAL user without update / delete / upload is required (checked against /api/me), operator hide-lists (tags, libraries),
 *     every list rebuilt from the visible items, 403 = 404, no tokens / paths / device IPs, no search oracle;
 *   - core = 26 READ tools (src/tools.js). Every write: Pro.
 * Run: ABS_BASE_URL=... ABS_TOKEN=... [ABS_HIDDEN_TAGS=private,secret-*] [ABS_HIDDEN_LIBRARIES=Vault]
 *      SERVIO_PUBLIC_URL=https://... SERVIO_USERS_FILE=... node src/index.js   (listens on 127.0.0.1:${PORT:-3125})
 */
const express = require('express');
const { createServio, listen } = require('./lib/servio-sidecar-kit');
const { createClient } = require('./services/absApi');
const { tools } = require('./tools');

const PORT = 3125;

function createApp(opts = {}) {
  const api = opts.api || createClient(opts.upstreamEnv || process.env);
  const servio = createServio({
    slug: 'audiobookshelf-ai-connect',
    name: 'Audiobookshelf AI Connect',
    version: require('../package.json').version,
    description: 'Audiobookshelf (self-hosted audiobooks and podcasts): libraries, items, series, authors, collections, playlists, progress and podcast episodes as read-only Servio tools',
    tools: tools(api),
    port: PORT,
    env: opts.env,
    dataDir: opts.dataDir,
    users: opts.users,
    clients: opts.clients,
    execute: async (tool, params) => tool.handler(params || {}),
  });
  return servio.mount(express(), express);
}

if (require.main === module) {
  listen(createApp(), { port: Number(process.env.PORT || PORT), label: 'Audiobookshelf AI Connect' });
}

module.exports = { createApp };
