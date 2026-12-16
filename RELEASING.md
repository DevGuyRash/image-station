# Releasing Image Station

The shared [release contract](docs/RELEASE-CONTRACT.md) does the publishing. Viewgram owns that bundle and this repository carries an identical copy, so change it there first. `pnpm run release:parity` shows any drift.

## A new version

1. Set the same new version in `manifest.json`, `package.json` and `Cargo.toml`, run `cargo check` so that `Cargo.lock` follows, and add it to `versions.json` with the oldest Obsidian it supports. Never reuse a version: published releases cannot change.
2. Run `pnpm run release:qualify`. It builds, checks, scans, and drives the oldest supported Obsidian, the newest one and the phone layout.
3. Push to `review` and wait for the workflow. It validates and cannot publish.
4. Once the plugin is in Obsidian's directory, open its entry at [community.obsidian.md](https://community.obsidian.md), choose **Review branch**, enter the full commit and run the preview scan.
5. Open a pull request from `review` to `main`. Give every remaining warning a reason in it.
6. Merge. The push to `main` builds, attests and publishes `main.js`, `manifest.json` and `styles.css` under a tag equal to the version. A push that keeps a published version only validates.

Passing workflows, a published release and acceptance into Obsidian's directory are separate results. Report each one only when it has happened.

## Needed once

- The repository is public, because build attestations do not exist for private personal repositories.
- Immutable releases are on, and the repository variable `OBSIDIAN_IMMUTABLE_RELEASES_CONFIRMED` is `true`.
- The owner signs in at community.obsidian.md, accepts its terms and submits the repository. Obsidian then picks up later releases by itself.

## Known scanner warnings

| Warning                                                    | Why it stays                                                                                                                                                                                                                    |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sentence-case` for "Image Station"                        | It is the plugin's name.                                                                                                                                                                                                        |
| `prefer-file-manager-trash-file` in `src/vault/history.ts` | The original is stored and verified first, and undo needs the file to be gone when the call returns. `trashFile` can return on Linux while the file is still there. When originals are turned off, deleting does use the trash. |
| `css-clip-path`                                            | The before and after comparison clips a rectangle with `inset()`, which every supported version draws.                                                                                                                          |
| `multicolumn` for `break-inside` and `break-before`        | They only keep a picture and its caption together when a note is printed.                                                                                                                                                       |

## Codecs

`main.js` contains every codec as compressed WebAssembly, because a plugin is only three files. `THIRD-PARTY-NOTICES.txt` lists their licenses. HEIC decoding uses libheif and libde265, which are under the LGPL: keep the notice, keep this source public, and keep the build reproducible from the lockfile so that anyone can swap in their own build of those libraries.
