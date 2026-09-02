# Audiobookshelf AI Connect

Sidecar exposing Audiobookshelf REST as Servio-Protocol tools.

## Free
- `audiobookshelf.getMe`, `getLibraries`
- `audiobookshelf.getLibraryItems`, `getItem`, `searchLibrary`
- `audiobookshelf.getSeries`, `getAuthors`, `getRecentlyAdded`
- `audiobookshelf.getListeningSessions`

## Pro (`audiobookshelf-ai-connect-pro`)
- `audiobookshelf_pro.markItemFinished`, `updateProgress`
- `audiobookshelf_pro.createBookmark`, `deleteBookmark`
- `audiobookshelf_pro.updateItemMetadata`
- `audiobookshelf_pro.createPlaylist`, `addToPlaylist`
- `audiobookshelf_pro.scanLibrary` (admin), `createUser` (admin)

## Config
```
ABS_BASE_URL=https://abs.example.com
ABS_TOKEN=<from Settings → Users → API Token>
ABS_DEFAULT_LIBRARY_ID=<library id>
PORT=3125
```

## Run
```
npm install && npm start
```
