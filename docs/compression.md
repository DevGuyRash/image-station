# Choosing a smaller picture

**Best for each** weighs actual files. It adds any requested camera details before weighing a candidate, opens a possible winner with the browser and checks it against the original at the output size. The smallest passing file wins. By default it needs to save 5%. Picking another type allows a larger file. Picking the type the picture already has still requires a saving.

## How close is close enough?

The worker looks at eight-by-eight squares. It checks lightness, contrast and the pattern of light and dark using structural similarity (SSIM). It also compares how far the red and blue channels are from the brightness of each pixel. It averages the mean absolute and root mean square colour errors so a sharp fringe counts more than a scattering of rounding differences. It compares the average score with a second limit based on the worst square. A lost stroke on a white page can fail that check even if nearly the entire page matches.

Any change to transparency fails the check. A score of 1 requires equal displayed red, green, blue and alpha samples. The browser decides what people see, including colour management and rounding on soft edges. Hidden colour in fully transparent areas can disappear. The check cannot promise that two pictures will look identical at every zoom.

The same pass also measures how much detail changes at two scales. It separates the variation inside each two-by-two cell from the larger shapes that remain when those four pixels are averaged. A stripe still visible after averaging costs more than the same amount of alternating pixel noise. The check gives more weight to errors on smooth or dim surfaces and less to colour hidden by transparency. It combines the root mean square error with a fourth-power average that gives extra weight to the worst areas.

## How the worker finds a quality

For a large still picture, the worker copies up to sixteen patches of 32 × 32 pixels from a grid across the picture. They keep their original resolution. Shrinking the whole picture for this test would erase fine print and texture before the test even began. The worker encodes and reopens the sample, then halves the remaining range of qualities according to the measured error. It stops when the range is at most two quality points wide for JPEG and WebP, or six for the slower AVIF encoder.

| Detail   | Minimum local score | Sample error budget | WebP floor | WebP floor on coloured edges | JPEG floor | AVIF floor |
| -------- | ------------------: | ------------------: | ---------: | ---------------------------: | ---------: | ---------: |
| Highest  |               0.985 |               0.120 |         90 |                           96 |         88 |         76 |
| Balanced |               0.955 |               0.190 |         72 |                           78 |         72 |         52 |
| Smallest |               0.890 |               0.270 |         38 |                           56 |         40 |         28 |

The floors protect detail that an easy sample might miss. AVIF gets a 20% allowance on samples because the patch joins introduce extra edges. For every type, the full picture must pass the original local check and stay within 12% of the table's error budget. A failure sends the worker back up the quality range. At Balanced and Smallest, easy WebP samples get a check at the floor itself. When WebP is the only choice the worker can also try a lower setting on the whole picture. A forced conversion can still fall back to the best quality of the requested type. Settings do not guarantee a particular score from an outside judge.

A quality number skips the threshold. A byte limit counts any camera information that will be kept. At the requested dimensions, the worker first looks for a perfect fit. It can remove details, repack an existing JPEG or try lossless WebP when the chosen type allows it. Best for each also tries PNG, including indexed colour. An exact copy that fits wins. If necessary, Best for each can try smaller palettes on untagged pictures without soft transparency.

For still pictures of at least one megapixel, the size search estimates the byte rate from up to sixteen 96 × 96 patches. It skips full lossless and palette trials on a detailed photo when the sampled lossless WebP looks more than twice too large. Pictures with at most 256 colours in the sample always get them, because they can repeat in ways that no sample shows. So do flat pictures and pictures with nearly as few colours, except above 8 megapixels on a phone: a soft photo looks the same, and the exact copy would take most of a minute. The first full lossy encode tells the worker how to correct its estimate for the next try. Best for each also compares AVIF when the first choice misses the budget or falls below the Smallest local score and the camera settings permit it.

On smaller pictures and animations the search checks the lowest quality first and then divides the remaining range in half. It compares decoded still pictures that fit and prefers the highest fitting quality for an animation. Before reducing dimensions it checks the actual file at the lowest lossy quality. Each resize starts from the original. These searches can miss a better setting, especially if the patches are unrepresentative or the encoder has irregular size steps.

The app keeps the best fitting result from the worker while it searches. If the worker reaches its time limit, the app can still return that result. Cancellation discards it. A timeout before any file fits is still an error.

## What the worker tries

- **WebP** is the usual starting point for Best for each. An exact version competes on flat pictures with up to 256 colours. A count of matching neighbours and abrupt changes in colour helps distinguish these pictures from photographs.
- **AVIF** gets the first try on desktop for graphics with sharp colour changes on a dark background, where increasing WebP quality can leave colour bleeding around lettering. At Highest the worker also tries keeping colour at full resolution on graphics with many coloured edges. It skips that treatment for JPEG sources. Best for each also tries AVIF on small photographs when WebP does not find a winner. It skips AVIF when camera details must stay.
- **JPEG** can use shorter codes for common patterns without changing a single coefficient. Every pixel counts the symbols, assigns new Huffman codes, copies the original amplitude bits and checks the decoded result. This works on single-scan baseline grayscale and three-component files without restart intervals. Progressive scans and pictures carrying another picture are left out of this repacking step. Only a specific request to make a JPEG can flatten transparency against the chosen background.
- **PNG** and the editor share an encoder. It tries exact palettes with one, two, four or eight bits per entry. For direct colour it drops unused channels and tests PNG row predictors before compressing with zlib-rs. A requested PNG can also use a smaller set of colours. The worker splits the most varied colour group repeatedly and checks the finished palette against a floor of 0.977 or the requested level, whichever is higher. It skips this approximation for tagged pictures and soft transparency. Every pixel can refilter a non-interlaced 16-bit PNG directly, including the low bytes the display cannot show. The original colour and orientation information stays with those samples. If a shorter longest side would require resizing a 16-bit PNG, Every pixel leaves it alone. The resizer only handles eight bits per channel.
- **Take more time** keeps the normal winner. It narrows the range between a full-picture trial that failed the visual check and one that passed or was already too large. If nothing failed it searches down towards the floor. It tries up to three more full files per type, two for AVIF. It can also compare more types, test smaller PNG palettes and try more PNG filters. It keeps the encoder speed fixed during the quality search so each comparison uses the same scale.
- **Resizing** uses a Lanczos filter with three lobes. It mixes light in linear colour space and weights it by opacity so hidden colours cannot bleed through a soft edge. Seven rows hold the intermediate sums. For enlargement, such as making a 256-pixel icon from a small drawing, it buffers the input rows. For reductions it buffers the output rows.
- **Animations** use the browser's fully composited GIF, WebP or animated PNG frames. WebP and animated PNG can store just the changed rectangle. Sparse opaque changes can leave transparent holes over unchanged pixels. A fade or erasure replaces the rectangle. Each frame retains its delay, even if nothing changes. GIF has only one transparent colour and measures delays in hundredths of a second. The worker declines conversions whose timing or play count cannot be represented. It also skips unsupported decoders, high precision, tagged colour or rotated animations, animated AVIF and HEIC, and sequences over 500 frames or the cumulative pixel limit.
- **Drawings** with embedded editable source and layered Photoshop documents need both a chosen file type and Convert drawings too before the worker can flatten them. The worker reopens a traced SVG at the original tracing size and checks each source pixel against nearby colours and opacity. It allows slight movement and smoothing of edges. It declines a drawing that loses a distinct mark or changes its colour too far, even if the rest of the page is blank.
- **HDR and OpenEXR** stay in their original format unless a file type is explicitly chosen. A conversion uses the eight-bit display image and cannot preserve the full range of brightness.
- **Icons** with multiple sizes stay whole under Best for each and Every pixel. Converting to a chosen type at another detail level uses the largest picture in the icon.

## Large photos and phones

The limit is 26 megapixels on every device, set in `src/engine/protocol.ts`. What phones call 24 megapixels is 5712 × 4284, which is 24.47. The limits inside the Rust crates are only a backstop and sit higher.

An opened picture takes four bytes for every pixel, so what matters on a phone is how many copies exist at once. The worker therefore reads a decoded picture through a canvas of 512 rows, compares two pictures in strips of 512 rows, and empties each canvas as soon as it is done. The judge works in blocks of eight rows, so strips give exactly the same numbers as the whole picture.

- **Safari cannot write WebP.** The worker notices the first time and uses its own encoder from then on, with the Display P3 profile for wide colours.
- **An iPhone leaves a canvas over 4096 × 4096 pixels empty without an error.** Every canvas above that size is tried with one pixel first. WebP then uses the worker's encoder, which needs no canvas. JPEG and the editor refuse with an explanation.
- **Android opens a large JPEG at a fraction of its size when memory is short.** The worker compares the size with the one in the file and refuses.
- **AVIF stays out above 16 megapixels on a phone.** Its encoder brought the web view to 1.5 GB with a 24 megapixel photo.
- **When a search runs out of time, or a later try fails,** the best checked file so far is the result.

Measured in the web view of an emulated Android 17 phone with 4 GB of memory, on one synthetic scene made of two photos with added grain. Memory is the highest resident size of the web view's process, sampled about six times a second, including 150 to 380 MB it held before. Times come from a fast computer, so a real phone takes longer.

| 24.47 megapixel JPEG          | Before, with only the limit lifted           | Now                    |
| ----------------------------- | -------------------------------------------- | ---------------------- |
| Best for each, Balanced       | no smaller file, 12.3 s, 858 MB              | 41.7 %, 4.2 s, 637 MB  |
| Best for each, Take more time | no smaller file, 35.0 s, 1621 MB             | 26.6 %, 14.3 s, 789 MB |
| Under 500 KB                  | 7.3 % without a valid check, 10.5 s, 1590 MB | 7.3 %, 7.4 s, 682 MB   |
| Longest side 1600             | refused, 550 MB                              | 7.3 %, 2.8 s, 579 MB   |

The same photo as HEIC took 4.7 s and up to 926 MB. Files for 8 and 12 megapixels came out with the same size and score as before. A real iPhone has not been tried: its behaviour was imitated in the worker from what WebKit documents.

## Copies and colour

The browser converts tagged pictures into sRGB for BMP, TIFF, JPEG XL, icons, GIF, tracing and raster PDF pages. Colours beyond sRGB can be clipped. PNG, WebP, JPEG and AVIF can carry Display P3 colours, including when saved from the editor.

For a PDF, the worker requests one source at a time. It finishes writing each compressed page before asking for the next one. The caller retains the original files. The worker keeps the compressed pages and builds the final file from them. JPEG pages use the compressed image directly, without decoding a full-size bitmap. Other pages must fit the individual picture limit. The worker limits accumulated PDF data to 400 MB on desktop and 100 MB on mobile.

A PDF copy strips JPEG camera details even when the recipe keeps them for ordinary conversions. It uses the original compressed image data, applies orientation on the page and tells PDF readers about the JPEG colour profile.

Camera details normally come out. Where possible a picture with no smaller winner can lose just its camera information without changing its image data or turning it sideways. Keeping details depends on what the output can store.

## Measurements

The same 26 local pictures went through ten recipes in real Obsidian 1.13.4 on Linux using installer 1.5.8 and Chromium 120. Each row reads **0.2.0 → first 0.3.0 pass → quality search**. The first two are saved runs. All three used normal effort.

Total is the percentage of all input bytes left. Typical is the geometric mean of each file's output-to-input ratio. Both count unchanged files at their original size. The last column sums elapsed times for the public engine calls on the 22 still-picture cases. The four files labelled as animations count towards bytes only.

| Choice            |                  Total % |                Typical % |         Still seconds |
| ----------------- | -----------------------: | -----------------------: | --------------------: |
| Best, Highest     |    62.58 → 57.20 → 56.80 |    45.17 → 46.22 → 45.02 | 18.10 → 10.11 → 12.87 |
| Best, Balanced    |    51.29 → 44.96 → 44.54 |    28.96 → 28.34 → 26.70 |  16.78 → 9.88 → 10.67 |
| Best, Smallest    |    39.94 → 28.47 → 28.21 |    18.04 → 19.16 → 18.03 |   15.02 → 9.37 → 9.24 |
| Best, Every pixel |    82.27 → 75.56 → 75.56 |    77.61 → 74.45 → 74.45 | 15.47 → 13.22 → 14.89 |
| Keep, Balanced    |    88.00 → 83.81 → 80.57 |    68.20 → 76.57 → 72.11 |    3.19 → 3.10 → 4.48 |
| Keep, Every pixel |    98.82 → 97.10 → 97.10 |    98.29 → 96.05 → 96.05 |    1.57 → 2.68 → 3.34 |
| WebP, Balanced    |    52.16 → 45.45 → 42.12 |    29.60 → 28.40 → 24.84 |  15.70 → 9.46 → 11.22 |
| JPEG, Balanced    |    63.93 → 63.93 → 58.55 |    46.04 → 46.04 → 38.68 |    2.33 → 1.97 → 4.28 |
| AVIF, Balanced    |    56.10 → 56.18 → 55.26 |    36.19 → 36.52 → 34.75 | 12.76 → 13.52 → 26.22 |
| PNG, Balanced     | 250.87 → 217.28 → 217.28 | 138.47 → 144.48 → 144.48 |    6.27 → 9.17 → 7.84 |

The outside judge, SSIMULACRA2, scores changed still pictures only. It takes the lower score on black and white backgrounds and ignores colour profiles. Higher scores mean closer matches. Spread is the population standard deviation. Files that only lost camera information can score 100. Different sets of files can pass the savings test in different runs.

| Choice         |            Mean score |              Spread |           Lowest score |
| -------------- | --------------------: | ------------------: | ---------------------: |
| Best, Highest  | 86.44 → 90.77 → 89.59 | 12.86 → 7.34 → 7.24 |  50.37 → 79.83 → 80.74 |
| Best, Balanced | 77.36 → 79.54 → 77.74 | 10.07 → 8.01 → 5.65 |  50.37 → 63.15 → 70.57 |
| Best, Smallest | 50.24 → 69.55 → 66.99 | 38.50 → 7.26 → 4.69 | -52.07 → 53.92 → 55.19 |

All three levels reduced both size measures against both previous runs. Smallest's typical size was only 0.01 percentage point below 0.2.0. That small difference may disappear on another set of pictures. The lowest scores rose, while mean scores fell compared with the first pass. For example, the dark viewer screenshot went from 123,522 bytes and 63.15 points to 210,448 bytes and 81.28 points at Balanced. A map that had previously lost only its camera information went from 100 to 77.28 points.

To check how close the search came to the smallest acceptable file, a separate Obsidian run tried every lossy WebP quality from the applicable Balanced floor through 99 for six pictures. It compared 150 numbered outputs using the full-picture check. Normal matched the smallest passing result for four pictures. The other two were 2.5% and 3.5% larger. Take more time matched all six. This measures the search against the worker's own criteria. It does not measure visual quality independently or establish the optimum for other formats.

The PNG writer now computes the checksum a byte at a time with a lookup table, writing the chunk into one buffer. In seven alternating Node trials the median time to build a 1 MiB IDAT chunk fell from 44.0 to 2.9 ms. At 4 MiB it fell from 181.0 to 9.9 ms. These are chunk timings, not complete PNG encodes.

The times in the table come from separate runs and vary with machine load. Two additional Obsidian sessions compared the first pass and the new engine side by side on the 22 still pictures. Each session alternated which engine ran first for each picture and recipe. The second session reversed that order. All 440 pairs matched the output sizes from their respective separate runs.

At Normal effort, the three Best detail levels together took 33.92 → 25.96 seconds and 29.08 → 22.06 seconds, averaging 23.8% less time. Across all ten recipes the runs took 94.35 → 96.68 seconds and 81.45 → 80.94 seconds, averaging 1.0% more time. The overall difference changed sign between runs. Choosing AVIF explicitly was consistently slower, averaging 13.90 → 22.27 seconds for 22 pictures, because the search tries more encodes.

### Pictures it had not seen

The numbers above steered the work, so a second set of 16 pictures that nobody had looked at was measured once at the end: photographs, game art, icons, textures and screenshots. Two outside judges scored them. For SSIMULACRA2 higher is closer, for Butteraugli lower is closer. Each entry reads **0.2.0 → 0.3.0**.

| Choice         |     Total % |   Typical % | SSIMULACRA2, mean | SSIMULACRA2, lowest | Butteraugli, mean |   Seconds |
| -------------- | ----------: | ----------: | ----------------: | ------------------: | ----------------: | --------: |
| Best, Highest  | 40.7 → 39.3 | 42.7 → 39.0 |       90.5 → 88.2 |         80.3 → 81.0 |         1.3 → 1.4 | 8.9 → 3.1 |
| Best, Balanced | 25.1 → 22.3 | 23.1 → 20.8 |       79.5 → 76.7 |         72.0 → 70.4 |         1.9 → 2.0 | 8.6 → 2.4 |
| Best, Smallest | 11.6 → 13.5 | 12.3 → 12.9 |       60.5 → 66.0 |         10.3 → 55.7 |         2.6 → 2.4 | 9.2 → 2.3 |

Smallest became a little larger here, because 0.2.0 had ruined one of these pictures to get its number. The seconds come from one run each on a busy computer, so read them as a direction.
