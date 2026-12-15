# Choosing a smaller picture

**Best for each** compares real encoded files, including requested metadata, against the original. It decodes any candidate that can beat the current winner and returns the smallest passing file. The default needs a 5% saving. A picture that has to become another type does so even if it grows. One that already has the chosen type is only replaced by a smaller file. A request to shrink the longest side changes the reference pixels before scoring. It does not force replacement if the savings test fails.

## What the score means

The worker compares corresponding 8 by 8 windows at output size in the same colour space. Luminance uses approximate Rec. 709 weights. Each window gets single-scale SSIM (population moments, 8-bit constants 6.5025 and 58.5225), minus mean absolute error in the red-minus-luma and blue-minus-luma channels divided by 510. This catches colour bleeding that luminance alone misses. The final score is the lower of the window mean and 1 minus a tenth of the worst window's error, floored at zero. This second limit keeps a missing stroke from disappearing into acres of white background. Any alpha change fails. Only equal decoded RGBA earns 1. The comparison is of displayed 8-bit pixels, including canvas premultiplication and colour management. It does not compare hidden RGB in fully transparent areas or preserve original high-bit-depth samples.

| Detail   | Minimum | WebP quality | JPEG quality | AVIF quality |
| -------- | ------: | -----------: | -----------: | -----------: |
| Highest  |   0.985 |           96 |           97 |           88 |
| Balanced |   0.955 |           84 |           88 |           68 |
| Smallest |   0.890 |           58 |           68 |           45 |

These are empirical guardrails. The unit test erases an eight-pixel stroke from a white page and requires balanced to reject it. The metric cannot guarantee perceptual equivalence at every zoom. Every pixel requires exact equality, so only WebP and PNG can deliver it. With a quality number the score is not checked. When a picture has to become another type and nothing passes, the best that type can do is taken.

For pages, small pictures and artwork, try indexed PNG and lossless WebP. Exact palettes take priority. On overflow, pool neighbouring RGB values while keeping alpha separate, and check the result after decoding. Use 1, 2, 4 or 8 bits per palette index. Tagged colour profiles bypass the palette. For photographs, start with browser WebP and JPEG. When a quality looks too different, try the next one up: WebP at 58, 76, 84, 92 and 96, JPEG at 68, 82, 88, 94 and 97, and AVIF at 45, 62, 68, 82 and 88, starting at the chosen detail. So less detail never makes a bigger file than more detail. JPEG and AVIF only climb when they are the one type to make, and every climb ends when the file stops being worth it. **Best for each** considers AVIF for non-flat pictures up to 500,000 pixels on desktop. Choosing AVIF, or keeping it, has no such limit. **Best for each** skips AVIF when retaining camera information. JPEG only competes on opaque pictures. Lossless WebP is still available as a fallback on photographic PNGs. A flat picture here has more than 18% equal adjacent samples or fewer than 65,536 pixels.

**Every pixel** leaves a picture with more than 8 bits per channel alone, because decoding would round it.

Re-encoding drops camera details unless they are kept. When no smaller file wins and details should go, PNG, JPEG and WebP lose only their metadata blocks, and SVG its metadata elements, with the picture data untouched. The way up is kept. AVIF, HEIC and TIFF have no such fallback, so an unchanged file of those types still carries them.

## Measurements

Real Obsidian 1.13.4 on Linux, installer 1.5.8, Chromium 120, virtual display, production worker. Each case ran through the plugin instance after an inspect, once in the order WebP 84, JPEG 88, AVIF 68, lossless, same-type, highest, balanced, smallest, then once in reverse. Time is elapsed milliseconds for the public optimize call including message copies and decoding. Ranges show both observations, including first codec use. Numbers are illustrative on a shared desktop. The six inputs are independent cases. Repeat runs are timing checks.

The local photos were KDE Palapeli citrus-fruits.jpg resized within 800 by 600 and saved as PNG, and castle-maintenon.jpg unchanged. The game screen was KDE KsirK default skin snapshot.jpg resized within the same bounds and saved as PNG. The generated 800 by 540 cases used 30 lines of 12 px dark and blue sans-serif text on white and 30 overlapping translucent blue rectangles on clear canvas. The 96 by 64 gradient is the test fixture. No private pictures were used.

These were measured with version 0.1.0, where **Best for each** was called Smart, **Every pixel** Lossless, and **Keep as is** Same type.

Each cell reports bytes / score / milliseconds. Conversion columns show the actual output even if larger. The JPEG conversion on transparent artwork was scored against a white matte, so is ineligible for Smart.

| Picture         | Original bytes | WebP 84                   | JPEG 88                 | AVIF 68                   |
| --------------- | -------------: | ------------------------- | ----------------------- | ------------------------- |
| Citrus          |         769532 | 88556 / .96685 / 88–108   | 126704 / .97031 / 60–65 | 94127 / .96588 / 158–273  |
| Game screen     |         436892 | 43574 / .98289 / 70–71    | 78468 / .98351 / 36–37  | 60595 / .96067 / 155–165  |
| Small text      |         138599 | 73730 / .98879 / 67–74    | 122353 / .99199 / 31–34 | 124360 / .97387 / 125–128 |
| Transparent art |          13043 | 3620 / .99736 / 55–57     | 14126 / .99632 / 32–36  | 9782 / .99216 / 109–118   |
| Castle JPEG     |         140024 | 110630 / .97770 / 131–143 | 143599 / .99307 / 67–85 | 98084 / .95296 / 224–245  |
| Gradient        |            415 | 680 / .98816 / 2–3        | 1021 / .99605 / 2       | 423 / .99237 / 5–6        |

| Picture         | Smart highest                  | Smart balanced                 | Smart smallest                |
| --------------- | ------------------------------ | ------------------------------ | ----------------------------- |
| Citrus          | AVIF 179393 / .98723 / 287–293 | WebP 88556 / .96685 / 210–220  | AVIF 39842 / .90463 / 217–240 |
| Game screen     | WebP 84362 / .98910 / 407–414  | WebP 43574 / .98289 / 402–409  | WebP 27804 / .96797 / 363–372 |
| Small text      | WebP 9528 / 1 / 131–191        | WebP 9528 / 1 / 127–132        | WebP 9528 / 1 / 116–120       |
| Transparent art | WebP 262 / .99959 / 95–101     | WebP 262 / .99959 / 100–124    | WebP 262 / .99959 / 95–104    |
| Castle JPEG     | Original 140024 / 1 / 293–295  | WebP 110630 / .97770 / 239–254 | WebP 63550 / .94728 / 228–272 |
| Gradient        | WebP 110 / 1 / 7–11            | WebP 110 / 1 / 7–8             | WebP 110 / 1 / 7              |

An initial screen tried lossless WebP even on the citrus photo. That candidate took 433–546 ms for 592366 bytes, while WebP 84 took 84–90 ms for 92804 bytes. The final search avoids this extra pass on a successful photographic conversion. Colour handling also changed between screens, so the timing difference cannot be assigned entirely to the search change. On text, exact WebP beat every lossy attempt. Same-type indexed PNG took 53–62 ms for 11406 bytes at .99977. On transparent art lossless chose indexed PNG at 1600 bytes, 68–91 ms. The 262-byte WebP differed by a small amount after rendering, so was rejected for lossless. All three fidelity levels can choose the same file, particularly when text dominates.

One separate throughput run completed 300 balanced Smart calls in 30.75 s with three workers. All 300 shrank, from 79,258,250 to 19,941,800 bytes total. It cycled 50 times through citrus, game screen, castle, Palapeli european-honey-bee.jpg (1620 by 1280), the gradient and the oriented JPEG fixture. This measures six repeated inputs, not 300 different pictures. It excludes disk access, backups and note changes.

## Runtime boundaries

Codecs live in the bundled worker script. The plugin creates workers on demand and inflates only the requested WASM modules. Native canvas handles JPEG, PNG, resizing and ordinary WebP. This avoids shipping a second JPEG implementation and a separate resizer. Lossless WebP uses libwebp for untagged input. AVIF uses the single-threaded libavif encoder. ICC-tagged browser images use a Display P3 working canvas. TIFF and HEIC use dedicated decoders with less colour-management support. The output of explicit AVIF conversion does not carry EXIF or XMP.

Desktop allows up to three workers, 64 MiB per file and 24 million pixels. Mobile allows one worker, 24 MiB and 8 million pixels. Each side is limited to 16,383 pixels. The worker has a 60 s deadline per picture. Cancellation terminates active workers. The document supplies a detached canvas for SVG rendering and WebViews missing worker canvas support. The DOM never receives SVG markup as HTML. SVG comparison checks one rasterization at the declared size or viewBox. Unknown dimensions are reported as zero and use a 300 by 150 fallback for rendering. Active content and multi-page TIFF are rejected.

Animations stay intact. GIF conversion needs ImageDecoder and worker canvas, at most 500 frames and 48 million total frame pixels. Each WebP frame replaces the whole previous frame with the composited GIF result. This trades compression on small moving regions for correct disposal. Other animations stay unchanged. A GIF that cannot shrink also stays unchanged.
