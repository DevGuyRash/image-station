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

## Private installation from GitHub

Private installation can proceed without waiting for Obsidian Community acceptance. Require the technically qualified signed source, verified build provenance, and verified immutable GitHub release and all three runtime files. Smoke-test the exact files in a disposable vault before installing or activating them in a live vault.

Community release acceptance is still required for distribution through the Obsidian directory. A private install does not establish directory acceptance or change the submission and review process.

## Needed once

- The repository is public, because build attestations do not exist for private personal repositories.
- Immutable releases are on, and the repository variable `OBSIDIAN_IMMUTABLE_RELEASES_CONFIRMED` is `true`.
- The owner signs in at community.obsidian.md, accepts its terms and submits the repository. Obsidian then picks up later releases by itself.

## What the directory reports

`pnpm run lint:obsidian` runs the scanner's public rules and fails on every warning, also on GitHub. The directory's own scan can still find more, because some of its rules are not public. When it does, fix the cause, and add a check here if the finding could come back.

One warning is accepted. `eslint.obsidian.accepted.json` counts it, so a second one in the same file fails, and so does an entry that is no longer needed. To accept another, add its file, rule and count there and its reason to this table. That works for code only: a warning about `styles.css` always has to be fixed.

| Warning                                                    | Why it stays                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prefer-file-manager-trash-file` in `src/vault/history.ts` | It removes what is left of a picture after its original was stored and verified. The trash would fill up with second copies, and it does not take files from a media folder on another disk. `trashFile` can also return on Linux while the file is still there, and undo needs it gone. When originals are turned off, deleting does use the trash. |

Two recommendations describe what the plugin is for. They are not warnings, and nothing needs fixing:

- **Vault Enumeration**: it lists files to find pictures and the notes that link to them.
- **Clipboard Access**: it copies pictures and links when someone asks for that, and handles pictures pasted into notes.

## Codecs

`main.js` contains every codec as compressed WebAssembly, because a plugin is only three files. `THIRD-PARTY-NOTICES.txt` lists their licenses. HEIC decoding uses libheif and libde265, which are under the LGPL: keep the notice, keep this source public, and keep the build reproducible from the lockfile so that anyone can swap in their own build of those libraries.
