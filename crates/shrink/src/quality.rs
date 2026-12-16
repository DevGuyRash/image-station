use wasm_bindgen::prelude::*;

fn luma(rgb: &[u8]) -> f64 {
    (54. * rgb[0] as f64 + 183. * rgb[1] as f64 + 19. * rgb[2] as f64) / 256.
}

// Compare the fine detail inside each 2x2 cell and the broader shapes
// left after averaging those cells. Contrast masks a given error less
// on smooth shading than on textured surfaces. Don't let sharp edges
// mask all the colour error along them.
#[wasm_bindgen]
pub fn assess(a: &[u8], b: &[u8], w: usize, h: usize) -> Vec<f64> {
    let (score, error) = measure(a, b, w, h);
    vec![score, error]
}

fn measure(a: &[u8], b: &[u8], w: usize, h: usize) -> (f64, f64) {
    if !super::valid(w, h) || a.len() != 4 * w * h || b.len() != a.len() {
        return (0., f64::INFINITY);
    }
    if a == b {
        return (1., 0.);
    }
    let mut scores = 0.;
    let mut worst = 1f64;
    let mut mean = 0.;
    let mut tail = 0.;
    let mut count = 0.;
    for row in (0..h).step_by(8) {
        for col in (0..w).step_by(8) {
            let (mut sx, mut sy, mut xx, mut yy, mut xy, mut color, mut square) =
                (0., 0., 0., 0., 0., 0., 0.);
            let (mut sum, mut light, mut fine, mut coarse, mut chroma, mut bias, mut n) =
                (0., 0., 0., 0., 0., 0., 0.);
            for y in (row..h.min(row + 8)).step_by(2) {
                for x in (col..w.min(col + 8)).step_by(2) {
                    let mut cell = 0.;
                    let mut area = 0.;
                    for j in y..h.min(y + 2) {
                        for i in x..w.min(x + 2) {
                            let pos = (j * w + i) * 4;
                            let p = &a[pos..pos + 4];
                            let q = &b[pos..pos + 4];
                            if p[3] != q[3] {
                                return (0., f64::INFINITY);
                            }
                            let alpha = p[3] as f64 / 255.;
                            let l = luma(p);
                            let m = luma(q);
                            let d = l - m;
                            sx += l;
                            sy += m;
                            xx += l * l;
                            yy += m * m;
                            xy += l * m;
                            let r = p[0] as f64 - q[0] as f64 - d;
                            let blue = p[2] as f64 - q[2] as f64 - d;
                            let fringe = r.abs() + blue.abs();
                            color += fringe;
                            square += fringe * fringe;
                            let err = d * alpha;
                            let visible = 128. + alpha * (l - 128.);
                            sum += visible;
                            light += visible * visible;
                            fine += err * err;
                            chroma += (r * r + 0.5 * blue * blue) * alpha * alpha;
                            cell += err;
                            area += 1.;
                        }
                    }
                    bias += cell;
                    coarse += cell * cell / area;
                    n += area;
                }
            }
            // Preserve the original SSIM and local stroke guard. Gather both
            // measurements in one walk, including the alpha comparison.
            let structure = (2. * (xy - sx * sy / n) + 58.5225 * n)
                / (xx + yy - (sx * sx + sy * sy) / n + 58.5225 * n);
            let lightness = (2. * sx * sy + 6.5025 * n * n) / (sx * sx + sy * sy + 6.5025 * n * n);
            let score = structure * lightness - (color / n + (square / n).sqrt()) / 1020.;
            scores += score;
            worst = worst.min(score);
            let contrast = ((light - sum * sum / n) / n).max(0.).sqrt().min(32.);
            let mask = 9. + 0.65 * contrast;
            let dc = bias * bias / n;
            let energy = ((fine - coarse) + 1.6 * (coarse - dc) + 0.6 * dc) / (mask * mask)
                + chroma / (60. + contrast).powi(2);
            // A fixed code-value error stands out more on a dim, low-contrast
            // background. Taper this boost on busy or already bright blocks.
            let gain = 1. + 0.52 * (1. - sum / (128. * n)).max(0.) * 6. / (6. + contrast);
            let error = (gain * gain * energy / n).min(0.36);
            mean += error;
            tail += error * error;
            count += 1.;
        }
    }
    let quality = (scores / count)
        .min(1. - (1. - worst) * 0.1)
        .clamp(0., 0.99999999);
    (
        quality,
        0.55 * (mean / count).sqrt() + 0.45 * (tail / count).sqrt().sqrt(),
    )
}

#[test]
fn local_stroke_and_alpha() {
    let similarity = |a: &[u8], b: &[u8], w, h| measure(a, b, w, h).0;
    let white = vec![255; 512 * 512 * 4];
    let mut stroke = white.clone();
    assert_eq!(similarity(&white, &stroke, 512, 512), 1.);
    for i in 0..8 {
        stroke[i * 512 * 4..i * 512 * 4 + 3].fill(0);
    }
    assert!(similarity(&white, &stroke, 512, 512) < 0.955);
    stroke.copy_from_slice(&white);
    stroke[3] = 254;
    assert_eq!(similarity(&white, &stroke, 512, 512), 0.);
    assert_eq!(similarity(&[], &[], 1, 1), 0.);
}

#[test]
fn fine_and_coarse_errors() {
    let distance = |a: &[u8], b: &[u8], w, h| measure(a, b, w, h).1;
    let gray = |v: u8| [v, v, v, 255];
    let image = |base: u8, period: usize| {
        (0..64)
            .flat_map(|i| {
                gray(if (i / period).is_multiple_of(2) {
                    base - 4
                } else {
                    base + 4
                })
            })
            .collect::<Vec<_>>()
    };
    let original = gray(180).repeat(64);
    let fine = distance(&original, &image(180, 1), 8, 8);
    let bands = distance(&original, &image(180, 2), 8, 8);
    // Both errors have exactly the same per-pixel magnitude. Only the
    // two-pixel bands remain after averaging each square of four samples.
    assert!(bands > fine && fine > 0.);
    assert!(distance(&gray(32).repeat(64), &image(32, 1), 8, 8) > fine);
    assert_eq!(distance(&original, &original, 8, 8), 0.);
    assert!(distance(&original, &[], 8, 8).is_infinite());
    let mut alpha = original.clone();
    alpha[255] = 254;
    assert!(distance(&original, &alpha, 8, 8).is_infinite());
}
