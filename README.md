# Audiobookshelf AI Connect (Servio sidecar) 2.0.0

Read-only Servio tools for [Audiobookshelf](https://www.audiobookshelf.org/) (self-hosted audiobooks and podcasts): libraries, items, series, authors, narrators, collections, playlists, progress, bookmarks and podcast episodes (28 tools, all `read` scope). Everything that writes is in the Pro package.

Inbound security: OAuth 2 + PKCE through `servio-sidecar-kit` 1.2.0 (vendored in `src/lib`), per-user rate limit, 127.0.0.1 bind.

## Upstream key

`ABS_TOKEN` must be an **API key of a normal Audiobookshelf user** (type `user` or `guest`) with **no update / delete / upload permission**. Limit that user's libraries, item tags and explicit-content setting in Audiobookshelf - they apply to the agent. The sidecar checks the key against `/api/me` and refuses an admin / root key or a write-capable user (`key_not_read_only`). Extra operator lists: `ABS_HIDDEN_TAGS` (tags or globs) and `ABS_HIDDEN_LIBRARIES` (ids or names).

What Audiobookshelf does not do and the sidecar adds: a hidden item answers 404 like a missing one (Audiobookshelf says 403), counts / authors / series / narrators / tags are computed from the visible items (library stats, filterdata, the search "tags" section and playlists leak hidden items in the raw API), the user's login token, server paths and device IPs are never returned, descriptions have credential lines and URL secrets removed. Only GET requests on a fixed allow-list are sent (Audiobookshelf has GET routes with side effects; none is used).

```
ABS_BASE_URL=http://127.0.0.1:13378 ABS_TOKEN=... SERVIO_PUBLIC_URL=https://... SERVIO_USERS_FILE=... node src/index.js   # 127.0.0.1:3125
npm test
```
