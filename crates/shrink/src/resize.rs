use std::f32::consts::PI;
use wasm_bindgen::prelude::*;

// Widen the low-pass kernel with the reduction ratio. Clip and renormalize at edges.
fn weights(n: usize, m: usize) -> Vec<(usize, Vec<f32>)> {
    let scale = n as f32 / m as f32;
    (0..m)
        .map(|i| {
            let center = (i as f32 + 0.5) * scale - 0.5;
            let start = (center - 3. * scale).ceil() as usize;
            let end = n.min((center + 3. * scale).ceil() as usize);
            let mut taps: Vec<_> = (start..end)
                .map(|j| {
                    let t = PI * (j as f32 - center) / scale;
                    if t.abs() < 1e-5 {
                        1.
                    } else {
                        3. * t.sin() * (t / 3.).sin() / (t * t)
                    }
                })
                .collect();
            let sum: f32 = taps.iter().sum();
            for v in &mut taps {
                *v /= sum;
            }
            (start, taps)
        })
        .collect()
}

fn linear(x: f32) -> f32 {
    if x <= 0.04045 {
        x / 12.92
    } else {
        ((x + 0.055) / 1.055).powf(2.4)
    }
}
fn gamma(x: f32) -> u8 {
    let y = if x <= 0.0031308 {
        x * 12.92
    } else {
        1.055 * x.powf(1. / 2.4) - 0.055
    };
    (y * 255.).round() as u8
}

// Push each horizontally filtered row to the few output rows it contributes to.
// Seven rows suffice even for a reduction by thousands.
#[wasm_bindgen]
pub fn resize(src: &[u8], w: usize, h: usize, dw: usize, dh: usize) -> Option<Vec<u8>> {
    if !super::valid(w, h) || !super::valid(dw, dh) || dw > w || dh > h || src.len() != 4 * w * h {
        return None;
    }
    let lut: [f32; 256] = std::array::from_fn(|i| linear(i as f32 / 255.));
    let xs = weights(w, dw);
    let ys = weights(h, dh);
    let mut out = Vec::with_capacity(4 * dw * dh);
    let mut rows = vec![vec![[0.; 4]; dw]; 7];
    let mut first = 0;
    let mut line = vec![[0.; 4]; w];
    let mut reduced = vec![[0.; 4]; dw];
    for (y, row) in src.chunks_exact(4 * w).enumerate() {
        for (v, p) in line.iter_mut().zip(row.chunks_exact(4)) {
            let a = p[3] as f32;
            *v = [
                lut[p[0] as usize] * a,
                lut[p[1] as usize] * a,
                lut[p[2] as usize] * a,
                a,
            ];
        }
        for (dst, (start, taps)) in reduced.iter_mut().zip(&xs) {
            *dst = [0.; 4];
            for (v, t) in line[*start..].iter().zip(taps) {
                for c in 0..4 {
                    dst[c] += v[c] * t;
                }
            }
        }
        for (j, (start, taps)) in ys.iter().enumerate().skip(first) {
            if *start > y {
                break;
            }
            let buf = &mut rows[j % 7];
            for (dst, v) in buf.iter_mut().zip(&reduced) {
                for c in 0..4 {
                    dst[c] += v[c] * taps[y - start];
                }
            }
            if y + 1 == start + taps.len() {
                for v in buf {
                    let a = v[3].round() as u8;
                    if a == 0 {
                        out.extend([0; 4])
                    } else {
                        out.extend([
                            gamma(v[0] / v[3]),
                            gamma(v[1] / v[3]),
                            gamma(v[2] / v[3]),
                            a,
                        ]);
                    }
                    *v = [0.; 4];
                }
                first = j + 1;
            }
        }
    }
    Some(out)
}

#[test]
fn linear_light_and_transparency() {
    assert_eq!(
        resize(&[0, 0, 0, 255, 255, 255, 255, 255], 2, 1, 1, 1).unwrap(),
        [188, 188, 188, 255]
    );
    assert_eq!(
        resize(&[255, 0, 0, 0, 0, 0, 255, 255], 1, 2, 1, 1).unwrap(),
        [0, 0, 255, 128]
    );
    assert!(resize(&[], usize::MAX, 2, 1, 1).is_none());
    for h in 1..40 {
        for dh in 1..=h {
            assert_eq!(
                resize(&[50, 60, 70, 80].repeat(h), 1, h, 1, dh).unwrap(),
                [50, 60, 70, 80].repeat(dh)
            );
        }
    }
}
