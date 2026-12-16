# Choosing a smaller picture

**Best for each** weighs actual files. It adds any requested camera details before weighing a candidate, opens a possible winner with the browser and checks it against the original at the output size. The smallest passing file wins. By default it needs to save 5%. Picking another type allows a larger file. Picking the type the picture already has still requires a saving.

## How close is close enough?

The worker looks at eight-by-eight squares. It checks lightness, contrast and the pattern of light and dark using structural similarity (SSIM). It also compares how far the red and blue channels are from the brightness of each pixel. It averages the mean absolute and root mean square colour errors so a sharp fringe counts more than a scattering of rounding differences. It compares the average score with a second limit based on the worst square. A lost stroke on a white page can fail that check even if nearly the entire page matches.

Any change to transparency fails the check. A score of 1 requires equal displayed red, green, blue and alpha samples. The browser decides what people see, including colour management and rounding on soft edges. Hidden colour in fully transparent areas can disappear. The check cannot promise that two pictures will look identical at every zoom.

| Detail   | Minimum score | WebP qualities | JPEG qualities | AVIF qualities |
| -------- | ------------: | -------------: | -------------: | -------------: |
| Highest  |         0.985 |             96 |             97 |             88 |
| Balanced |         0.955 |         84, 91 |         88, 94 |         68, 82 |
| Smallest |         0.890 |         70, 80 |         68, 82 |         52, 62 |

If the first result looks too different the worker moves up through the higher qualities. A chosen type can fall back to its highest quality when none passes. A quality number skips the threshold. A byte limit includes camera information. The search checks the lowest quality first, then searches between the qualities that fit and those that do not. It compares decoded still pictures that fit and prefers the highest fitting quality for an animation. It reduces dimensions only after missing the budget, starting again from the original each time. Encoders can have irregular size steps, so this search can miss a better setting. An impossible limit leaves the original alone.

## What the worker tries

- **WebP** is the first lossy option for Best for each. On artwork it also competes with a lossless version. Flat areas show up as matching neighbours in a sample across the picture. A large JPEG can have plenty of matching neighbours even when its fine noise is expensive to store exactly, so normal effort skips that lossless trial on JPEG at the three visual levels.
- **AVIF** competes on smaller photographs on desktop. It can take longer than WebP, especially on a phone. Best for each skips it when camera details must stay. Choosing AVIF directly removes the small-picture limit.
- **JPEG** can use shorter codes for common patterns without changing a single coefficient. Every pixel counts the symbols, assigns new Huffman codes, copies the original amplitude bits and checks the decoded result. This works on single-scan baseline grayscale and three-component files without restart intervals. Progressive scans and pictures carrying another picture are left out of this repacking step. Only a specific request to make a JPEG can flatten transparency against the chosen background.
- **PNG** and the editor share an encoder. It tries exact palettes with one, two, four or eight bits per entry. For direct colour it drops unused channels and tests PNG row predictors before compressing with zlib-rs. A requested PNG can also use a smaller set of colours. The worker splits the most varied colour group repeatedly and checks the finished palette against a floor of 0.977 or the requested level, whichever is higher. It skips this approximation for tagged pictures and soft transparency. Every pixel can refilter a non-interlaced 16-bit PNG directly, including the low bytes the display cannot show. The original colour and orientation information stays with those samples.
- **Thorough** keeps the normal winner while trying more candidates. Depending on the type these include slower WebP or AVIF settings, extra PNG filter and compression trials, and JPEG on opaque pictures. Some choices already use the same search at both efforts.
- **Resizing** uses a Lanczos filter with three lobes. It mixes light in linear colour space and weights it by opacity so hidden colours cannot bleed through a soft edge. Seven rows hold the intermediate sums even for a large reduction.
- **Animations** use the browser's fully composited GIF, WebP or animated PNG frames. WebP and animated PNG can store just the changed rectangle. Sparse opaque changes can leave transparent holes over unchanged pixels. A fade or erasure replaces the rectangle. Each frame retains its delay, even if nothing changes. GIF has only one transparent colour and measures delays in hundredths of a second. The worker declines conversions whose timing or play count cannot be represented. It also skips unsupported decoders, high precision, tagged colour or rotated animations, animated AVIF and HEIC, and sequences over 500 frames or the cumulative pixel limit.
- **Drawings** keep their editable source unless conversion is explicitly requested. Raster-to-SVG calls the tracing engine and leaves a picture alone if it has no useful tracing.

Camera details normally come out. Where possible a picture with no smaller winner can lose just its camera information without changing its image data or turning it sideways. Keeping details depends on what the output can store.

## Measurements

The comparison used 26 local pictures, ten recipes and 260 calls to the public engine in real Obsidian 1.13.4 on Linux with installer 1.5.8 and Chromium 120. All 260 calls returned without errors. The earlier column uses the saved 0.2.0 run on the same files. Both runs used normal effort. The measurements precede the separate checks of animated byte limits and a grayscale profile fallback.

Each pair reads **0.2.0 → 0.3.0 worker**. Total is the percentage of all input bytes left. Typical is the geometric mean of each file's output-to-input ratio, counting unchanged files at their original size. Higher SSIMULACRA2 scores are better. The judge scores changed still pictures only, ignores colour profiles and skips all four inputs labelled as animations. The JPEG quality column is omitted because flattening transparency makes that comparison misleading. Seconds are the sum of the engine call times in one run per version on a shared computer.

| Choice            |       Total % |     Typical % |  Mean score | Lowest score |     Seconds |
| ----------------- | ------------: | ------------: | ----------: | -----------: | ----------: |
| Best, Highest     |   62.6 → 57.2 |   45.2 → 46.2 | 86.4 → 90.8 |  50.4 → 79.8 | 20.5 → 21.9 |
| Best, Balanced    |   51.3 → 45.0 |   29.0 → 28.3 | 77.4 → 79.5 |  50.4 → 63.1 | 18.6 → 23.5 |
| Best, Smallest    |   39.9 → 28.5 |   18.0 → 19.2 | 50.2 → 69.6 | −52.1 → 53.9 | 16.8 → 19.7 |
| Best, Every pixel |   82.3 → 75.6 |   77.6 → 74.5 | 97.5 → 97.5 |  87.3 → 87.3 | 17.4 → 20.1 |
| Keep, Balanced    |   88.0 → 83.8 |   68.2 → 76.6 | 83.7 → 93.5 |  41.6 → 76.6 |   3.3 → 7.2 |
| Keep, Every pixel |   98.8 → 97.1 |   98.3 → 96.0 |  100 → 99.3 |   100 → 91.8 |   1.6 → 2.9 |
| WebP, Balanced    |   52.2 → 45.4 |   29.6 → 28.4 | 77.5 → 77.5 |  63.1 → 63.1 | 17.7 → 31.9 |
| JPEG, Balanced    |   63.9 → 63.9 |   46.0 → 46.0 |           — |            — |   2.4 → 2.1 |
| AVIF, Balanced    |   56.1 → 56.2 |   36.2 → 36.5 | 81.0 → 81.2 |  71.3 → 71.3 | 13.6 → 13.9 |
| PNG, Balanced     | 250.9 → 217.3 | 138.5 → 144.5 | 83.1 → 92.2 |  41.6 → 83.3 |   6.3 → 9.4 |

The largest savings came from animations. Across the 22 remaining pictures, Best for each used 3.4% more bytes than before at Highest, 1.4% more at Balanced and 18.7% more at Smallest. Avoiding poor palettes improved the worst scores. No matched Best for each still score dropped by more than 0.1 point. The lowest Keep, Every pixel score came from a tagged screenshot that matched exactly in the browser's Display P3 comparison. Files with different tags can have different raw samples.

The 22 still pictures took 10.1, 9.9 and 9.4 seconds at Highest, Balanced and Smallest, compared with 18.1, 16.8 and 15.0 seconds before. Processing a screen recording that previously went untouched added substantial work. Timings vary with machine load. In a separate check, decoding all three GIFs and their Every pixel WebP results with Pillow gave identical RGBA samples, delays and looping across 323 frames.

Thorough reduced four lossless PNGs by a further 4–15% and took 3.4–5.6 times as long as Normal. On a plot and a rendered picture it produced 298,568 and 272,657 bytes. ZopfliPNG with one iteration compressed the normal outputs to 290,991 and 264,752 bytes. A WebAssembly trial of Zopfli took 2.4–13.5 seconds per picture for the four cases. Its extra cost kept it out of the plugin.

A resizing check compared three generated patterns with ImageMagick using linear RGB and Lanczos. The reductions were 320 × 240 to 160 × 120, 997 × 521 to 193 × 101, and 4096 × 240 to 64 × 4. All RGB samples matched. These patterns test fine lines and varying frequencies. They do not establish a ranking across photographs or other filters.
