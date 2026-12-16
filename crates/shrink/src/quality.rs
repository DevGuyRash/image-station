use wasm_bindgen::prelude::*;

fn luma(rgb: &[u8]) -> f64 {
    (54. * rgb[0] as f64 + 183. * rgb[1] as f64 + 19. * rgb[2] as f64) / 256.
}

/// Compares two pictures of the same size, handed over in strips from the top. Every strip but the last has to hold
/// whole blocks of eight rows.
#[wasm_bindgen]
pub struct Judge {
    width: usize,
    scores: f64,
    worst: f64,
    mean: f64,
    tail: f64,
    blocks: f64,
    same: bool,
}

#[wasm_bindgen]
impl Judge {
    #[wasm_bindgen(constructor)]
    pub fn new(width: usize) -> Judge {
        Judge {
            width,
            scores: 0.,
            worst: 1.,
            mean: 0.,
            tail: 0.,
            blocks: 0.,
            same: true,
        }
    }

    /// 1 only when every pixel is the same.
    pub fn score(&self) -> f64 {
        if self.same {
            return 1.;
        }
        (self.scores / self.blocks)
            .min(1. - (1. - self.worst) * 0.1)
            .clamp(0., 0.99999999)
    }

    pub fn distance(&self) -> f64 {
        if self.same {
            return 0.;
        }
        0.55 * (self.mean / self.blocks).sqrt() + 0.45 * (self.tail / self.blocks).sqrt().sqrt()
    }

    /// False when the strips cannot be compared or differ in how see-through they are. That settles it.
    // Compare the fine detail inside each 2x2 cell and the broader shapes
    // left after averaging those cells. Contrast masks a given error less
    // on smooth shading than on textured surfaces. Don't let sharp edges
    // mask all the colour error along them.
    pub fn compare(&mut self, a: &[u8], b: &[u8]) -> bool {
        let w = self.width;
        if w == 0 || a.is_empty() || !a.len().is_multiple_of(4 * w) || a.len() != b.len() {
            return false;
        }
        let h = a.len() / (4 * w);
        if a == b {
            // Equal blocks score exactly 1 and have no error.
            let blocks = (w.div_ceil(8) * h.div_ceil(8)) as f64;
            self.scores += blocks;
            self.blocks += blocks;
            return true;
        }
        self.same = false;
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
                                    return false;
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
                let lightness =
                    (2. * sx * sy + 6.5025 * n * n) / (sx * sx + sy * sy + 6.5025 * n * n);
                let score = structure * lightness - (color / n + (square / n).sqrt()) / 1020.;
                self.scores += score;
                self.worst = self.worst.min(score);
                let contrast = ((light - sum * sum / n) / n).max(0.).sqrt().min(32.);
                let mask = 9. + 0.65 * contrast;
                let dc = bias * bias / n;
                let energy = ((fine - coarse) + 1.6 * (coarse - dc) + 0.6 * dc) / (mask * mask)
                    + chroma / (60. + contrast).powi(2);
                // A fixed code-value error stands out more on a dim, low-contrast
                // background. Taper this boost on busy or already bright blocks.
                let gain = 1. + 0.52 * (1. - sum / (128. * n)).max(0.) * 6. / (6. + contrast);
                let error = (gain * gain * energy / n).min(0.36);
                self.mean += error;
                self.tail += error * error;
                self.blocks += 1.;
            }
        }
        true
    }
}

#[cfg(test)]
fn measure(a: &[u8], b: &[u8], w: usize) -> (f64, f64) {
    let mut judge = Judge::new(w);
    if judge.compare(a, b) {
        (judge.score(), judge.distance())
    } else {
        (0., f64::INFINITY)
    }
}

#[test]
fn local_stroke_and_alpha() {
    let similarity = |a: &[u8], b: &[u8], w| measure(a, b, w).0;
    let white = vec![255; 512 * 512 * 4];
    let mut stroke = white.clone();
    assert_eq!(similarity(&white, &stroke, 512), 1.);
    for i in 0..8 {
        stroke[i * 512 * 4..i * 512 * 4 + 3].fill(0);
    }
    assert!(similarity(&white, &stroke, 512) < 0.955);
    stroke.copy_from_slice(&white);
    stroke[3] = 254;
    assert_eq!(similarity(&white, &stroke, 512), 0.);
    assert_eq!(similarity(&[], &[], 1), 0.);
}

#[test]
fn fine_and_coarse_errors() {
    let distance = |a: &[u8], b: &[u8], w| measure(a, b, w).1;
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
    let fine = distance(&original, &image(180, 1), 8);
    let bands = distance(&original, &image(180, 2), 8);
    // Both errors have exactly the same per-pixel magnitude. Only the
    // two-pixel bands remain after averaging each square of four samples.
    assert!(bands > fine && fine > 0.);
    assert!(distance(&gray(32).repeat(64), &image(32, 1), 8) > fine);
    assert_eq!(distance(&original, &original, 8), 0.);
    assert!(distance(&original, &[], 8).is_infinite());
    let mut alpha = original.clone();
    alpha[255] = 254;
    assert!(distance(&original, &alpha, 8).is_infinite());
}

#[test]
fn strips_add_up_to_the_whole() {
    let picture = |seed: usize| -> Vec<u8> {
        (0..40 * 37 * 4)
            .map(|i| {
                if i % 4 == 3 {
                    255
                } else {
                    ((i * 31 + i / 160 * seed) % 251) as u8
                }
            })
            .collect()
    };
    let (a, mut b) = (picture(7), picture(9));
    // The first strip is the same in both.
    b[..16 * 160].copy_from_slice(&a[..16 * 160]);
    let mut judge = Judge::new(40);
    for (a, b) in a.chunks(16 * 160).zip(b.chunks(16 * 160)) {
        assert!(judge.compare(a, b));
    }
    assert!(judge.score() < 1.);
    assert_eq!((judge.score(), judge.distance()), measure(&a, &b, 40));
}
