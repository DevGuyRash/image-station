# Image Station

An Obsidian plugin that shrinks, converts, resizes, edits and organizes pictures. It runs on desktop and mobile from three files (`main.js`, `manifest.json`, `styles.css`), so codecs are bundled into `main.js`.

- `src/contracts.ts` is the boundary between parts. `src/engine` turns bytes into better bytes in Web Workers. `src/vault` applies results to files and notes and can undo them. `src/display` decides how big pictures look in notes. `src/ui` is everything people click.
- A picture can be someone's only copy. Nothing is replaced or removed before its original is stored, and no link is left broken, even when a run is cancelled or Obsidian closes midway. Media folders are often symlinks outside git.
- Say things to people in plain words: "picture", not "asset"; what happened and what to do next.
- The directory scanner rejects `innerHTML`, inline styles, `!important` and `:has()`. Use `createEl`, classes and `setCssProps`. No network use except downloads the person asks for.
- `isDesktopOnly` is false: no Node or Electron modules in `src`.

## Commands

`pnpm install`, `pnpm run build`, `pnpm run check`, `pnpm run lint:obsidian`. `pnpm run build && pnpm run e2e` drives a real downloaded Obsidian in a throwaway vault on a virtual screen; pass `--spec <file>` for one spec. `e2e:latest` and `e2e:mobile` run the newest app and phone emulation. Tests reach the running plugin through `app.plugins.plugins["image-station"]`.

Work lands on `review` first; `main` publishes. See `RELEASING.md`.
