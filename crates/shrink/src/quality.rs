use wasm_bindgen::prelude::*;

fn luma(rgb: &[u8]) -> f64 {
    (54. * rgb[0] as f64 + 183. * rgb[1] as f64 + 19. * rgb[2] as f64) / 256.
}

// Local SSIM plus chroma error. The second moment gives a sparse coloured
// fringe more weight than many nearly imperceptible rounding differences.
#[wasm_bindgen]
pub fn similarity(a: &[u8], b: &[u8], w: usize, h: usize) -> f64 {
    if !super::valid(w, h) || a.len() != w * h * 4 || a.len() != b.len() {
        return 0.;
    }
    if a == b {
        return 1.;
    }
    let mut sum = 0.;
    let mut worst = 1f64;
    for row in (0..h).step_by(8) {
        for col in (0..w).step_by(8) {
            let (mut sx, mut sy, mut xx, mut yy, mut xy, mut color, mut square, mut n) =
                (0., 0., 0., 0., 0., 0., 0., 0.);
            for y in row..h.min(row + 8) {
                let range = (y * w + col) * 4..(y * w + w.min(col + 8)) * 4;
                for (p, q) in a[range.clone()]
                    .chunks_exact(4)
                    .zip(b[range].chunks_exact(4))
                {
                    if p[3] != q[3] {
                        return 0.;
                    }
                    let x = luma(p);
                    let y = luma(q);
                    let err = (p[0] as f64 - q[0] as f64 - x + y).abs()
                        + (p[2] as f64 - q[2] as f64 - x + y).abs();
                    color += err;
                    square += err * err;
                    sx += x;
                    sy += y;
                    xx += x * x;
                    yy += y * y;
                    xy += x * y;
                    n += 1.;
                }
            }
            let structure = (2. * (xy - sx * sy / n) + 58.5225 * n)
                / (xx + yy - (sx * sx + sy * sy) / n + 58.5225 * n);
            let light = (2. * sx * sy + 6.5025 * n * n) / (sx * sx + sy * sy + 6.5025 * n * n);
            let score = structure * light - (color / n + (square / n).sqrt()) / 1020.;
            sum += score;
            worst = worst.min(score);
        }
    }
    let avg = sum / (w.div_ceil(8) * h.div_ceil(8)) as f64;
    avg.min(1. - (1. - worst) * 0.1).clamp(0., 0.99999999)
}

#[test]
fn local_stroke_and_alpha() {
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
