use std::f32::consts::PI;
use wasm_bindgen::prelude::*;

// Widen the low-pass kernel with the reduction ratio. Clip and renormalize at edges.
fn weights(n: usize, m: usize) -> Vec<(usize, Vec<f32>)> {
    let scale = n as f32 / m as f32;
    let radius = scale.max(1.);
    (0..m)
        .map(|i| {
            let center = (i as f32 + 0.5) * scale - 0.5;
            let start = (center - 3. * radius).ceil() as usize;
            let end = n.min((center + 3. * radius).ceil() as usize);
            let mut taps: Vec<_> = (start..end)
                .map(|j| {
                    let t = PI * (j as f32 - center) / radius;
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

type Pixel = [f32; 4];

fn add(dst: &mut [Pixel], src: &[Pixel], weight: f32) {
    for (d, s) in dst.iter_mut().zip(src) {
        for c in 0..4 {
            d[c] += s[c] * weight;
        }
    }
}

fn emit(out: &mut Vec<u8>, row: &mut [Pixel]) {
    for v in row {
        let a = v[3].round() as u8;
        if a == 0 {
            out.extend([0; 4]);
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
}

// Store rows on the shorter side of the vertical pass. At most seven
// overlap, independent of magnification and reduction.
#[wasm_bindgen]
pub fn resize(src: &[u8], w: usize, h: usize, dw: usize, dh: usize) -> Option<Vec<u8>> {
    if !super::valid(w, h) || !super::valid(dw, dh) || src.len() != 4 * w * h {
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
        if dh > h {
            std::mem::swap(&mut rows[y % 7], &mut reduced);
            while let Some((start, taps)) = ys.get(first) {
                if start + taps.len() > y + 1 {
                    break;
                }
                reduced.fill([0.; 4]);
                for (i, t) in taps.iter().enumerate() {
                    add(&mut reduced, &rows[(start + i) % 7], *t);
                }
                emit(&mut out, &mut reduced);
                first += 1;
            }
        } else {
            for (j, (start, taps)) in ys.iter().enumerate().skip(first) {
                if *start > y {
                    break;
                }
                let buf = &mut rows[j % 7];
                add(buf, &reduced, taps[y - start]);
                if y + 1 == start + taps.len() {
                    emit(&mut out, buf);
                    first = j + 1;
                }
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

#[test]
fn enlarge_across_more_than_seven_output_rows() {
    // Odd magnification places the source sample centres exactly on output centres.
    let src = [255, 0, 0, 255, 0, 0, 255, 255];
    let enlarged = resize(&src, 1, 2, 17, 34).unwrap();
    assert_eq!(enlarged.len(), 17 * 34 * 4);
    for (y, color) in [(8, &src[..4]), (25, &src[4..])] {
        for x in 0..17 {
            let i = 4 * (17 * y + x);
            assert_eq!(&enlarged[i..i + 4], color);
        }
    }
    assert_eq!(
        resize(&[31, 51, 81, 128], 1, 1, 256, 256).unwrap(),
        [31, 51, 81, 128].repeat(256 * 256)
    );
}
