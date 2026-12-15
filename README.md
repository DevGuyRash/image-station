# Image Station

One place in Obsidian for everything you do with pictures: make them smaller, change their type, decide how big they look, edit them, tidy them up, and undo any of it.

![The station comparing a picture before and after it is optimized](docs/images/optimize.webp)

## Make pictures smaller

Open the station from the ribbon, then drop in pictures or folders, or choose a folder, a note or the whole vault. Every picture on the list shows what it would weigh: green is what you save, red is what it would gain. Drag the line across the picture to compare before and after. Nothing changes until you press **Optimize**.

Two choices decide what happens, and they work together.

- **File type.** **Best for each** tries several types on every picture and keeps the smallest that still looks the same. **Keep as is** shrinks a PNG as a PNG and a JPEG as a JPEG. Or turn everything into **WebP**, **AVIF**, **JPEG** or **PNG**.
- **Detail to keep.** From **Every pixel**, which saves less and loses nothing unless you also scale the picture down, through **Highest** and **Balanced** to **Smallest**. With one of the named types you can set a quality number instead. [How it decides](docs/compression.md)

If one picture needs something else, select it and choose **Only this one**. It keeps its own settings while you change the rest, until you let it follow the shared ones again.

![One picture with its own settings, marked in the list](docs/images/own.webp)

SVG drawings stay drawings unless you ask, and pictures that Excalidraw or draw.io can still open are left alone.

Rest the pointer on any button to see what it does.

It reads PNG, JPEG, WebP, AVIF, GIF, SVG, BMP, ICO, TIFF and HEIC. You can also cap the longest side. Camera details such as the location are removed unless you keep them, even from a PNG, JPEG, WebP or SVG that cannot get any smaller. Pictures turned into AVIF always lose them. When a picture's type changes, every link to it changes with it, including in canvases, properties and Excalidraw notes.

You do not have to open the station. Right-click a picture or a folder to optimize it on the spot, or turn on **Optimize pictures as I add them** in the settings to shrink what you paste or drop into a note.

## Decide how big pictures look

Right-click a picture in a note and choose **Picture size**. The picture follows along as you move the slider.

![A picture in a note being resized with a slider](docs/images/note.webp)

To size many at once, set a size for a folder, with or without the folders inside it. You can go by where the pictures are kept or by which notes show them. The station lists the pictures a setting changes, and leaves out those with a closer size of their own.

![A folder setting with a sketch of the result](docs/images/sizes.webp)

Sizes can be a share of the window height or width, a share of the note's width, pixels, or a multiple of the text size. You can also type them in a link, like `![[photo.png|60vh|center]]` or `![[photo.png|small]]`, or give a whole note an `image-size` property. [Every way to write a size](docs/sizes.md)

The files stay as they are. If you turn the plugin off, pictures go back to Obsidian's normal size.

## Edit

Crop, rotate, flip, resize, and adjust light and color. Add arrows, boxes, drawings and text, or cover up something private. Save over the picture or as a copy. After you cover something, Image Station offers to delete the uncovered original too.

![The picture editor with a crop frame](docs/images/editor.webp)

## Tidy up

The library shows every picture in the vault, with its size and the notes that use it.

![The library showing thumbnails and the notes that use a picture](docs/images/library.webp)

- **Unused** pictures that no note links to.
- **Duplicates** with identical contents. Keep one and every note points to it.
- **Missing** pictures that a note links to but that are gone.
- **From the web** lists pictures loaded from a website, and can save a copy in your vault.
- Rename many at once with a [pattern](docs/naming.md), such as the note's name and a number.

A picture counts as unused when no note, canvas or property links to it. Image Station cannot see pictures used only by other plugins, CSS snippets or code, so check before you delete.

## Undo

Every change is listed under **History**, where you can compare and put back one picture or a whole run. Links go back too. **Put back the last change** is also a command.

Originals are kept for 30 days by default, in a hidden `.image-station` folder in your vault. You can keep new ones longer, or not at all. Those already stored keep the time they were given until you delete them. Obsidian Sync skips hidden folders, and the folder tells Git to ignore it, so originals stay on the device where you made the change. This is an undo, not a backup.

## Privacy

Everything runs on your device. There is no account, tracking or advertising. Outside your vault, it reads only the files and folders you drop on it or paste. The only network use is when you choose to save a picture from the web, which downloads it from the address in your note. Obsidian's own rules apply when a note shows a web picture.

## Limits

- Very large pictures are left alone: over 64 MB or 24 megapixels on a computer, and 24 MB or 8 megapixels on a phone.
- Animated GIFs become animated WebP. Other animations are kept as they are.
- A photo file can hold more than you see, such as a motion clip or a second angle. Only the picture you see survives being made smaller. **Every pixel** leaves such files whole.
- Links inside encrypted notes cannot be seen or updated.
- Tested on Linux with Obsidian 1.13.4 and 1.15.1, and with Obsidian's phone layout emulated. It has not been tested on a real phone.

## Install

Until it is in Obsidian's directory, download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/DevGuyRash/image-station/releases/latest) into `.obsidian/plugins/image-station/` in your vault. Restart Obsidian and turn on **Image Station** under **Settings → Community plugins**. It needs Obsidian 1.13.4 or newer.

## Build it yourself

With Node 22.13 or newer and pnpm 11:

```sh
pnpm install
pnpm run build
pnpm run check
pnpm run e2e
```

The last one drives a real copy of Obsidian in a throwaway vault.

## License

[MIT](LICENSE). The bundled codecs have their own licenses, listed in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
