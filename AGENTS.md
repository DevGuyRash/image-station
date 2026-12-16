# Image Station

An Obsidian plugin that shrinks, converts, resizes, edits and organizes pictures. It runs on desktop and mobile from three files (`main.js`, `manifest.json`, `styles.css`), so codecs are bundled into `main.js`.

- `src/contracts.ts` is the boundary between parts. `src/engine` turns bytes into better bytes in Web Workers. `src/vault` applies results to files and notes and can undo them. `src/display` decides how big pictures look in notes. `src/ui` is everything people click.
- The heavy work is Rust in `crates`, built to WebAssembly: `shrink` compresses and judges pictures, `formats` reads and writes the rarer types and traces drawings, `retouch` does the editor's pixel work. `pnpm run wasm` builds them into `wasm/`, where only the type declarations are in git. Every input there is untrusted: check sizes before allocating, and return nothing instead of panicking.
- A picture can be someone's only copy. Nothing is replaced or removed before its original is stored, and no link is left broken, even when a run is cancelled or Obsidian closes midway. Media folders are often symlinks outside git.
- Say things to people in plain words: "picture", not "asset"; what happened and what to do next.
- The directory scanner rejects `innerHTML`, inline styles, `!important` and `:has()`. Use `createEl`, classes and `setCssProps`. No network use except downloads the person asks for.
- The directory shows every scanner warning on the plugin's public page, so `pnpm run lint:obsidian` fails on each one. Change the code until it passes. Where the advice would harm someone's files, keep the code and accept the finding as `RELEASING.md` describes. Ways around the ones met so far:
    - `file as TFile`: check `file instanceof TFile`.
    - `clip-path`: hide what spills over with `overflow: hidden`. `.ims-stage-layer` shows how to cut a picture without moving it.
    - `display: contents`: give the element the parent it needs, as `.ims-run` has.
    - `break-inside`, `break-before`: `page-break-inside`, `page-break-before`. Browsers treat them as the same.
- Themes and phones restyle everything called `setting-item`, down to cutting off its corners. Rows inside a card of ours use `row()` in `src/ui/recipe-panel.ts`, which drops that name, so there is nothing to undo.
- `isDesktopOnly` is false: no Node or Electron modules in `src`.

## Commands

`pnpm install`, `pnpm run build`, `pnpm run check`, `pnpm run lint:rust`, `pnpm run test:rust`, `pnpm run lint:obsidian`. The build needs wasm-pack and the Rust version named in `rust-toolchain.toml`. `pnpm run build && pnpm run e2e` drives a real downloaded Obsidian in a throwaway vault on a virtual screen; pass `--spec <file>` for one spec. `e2e:latest` and `e2e:mobile` run the newest app and phone emulation. Tests reach the running plugin through `app.plugins.plugins["image-station"]`.

Work lands on `review` first; `main` publishes. See `RELEASING.md`.
