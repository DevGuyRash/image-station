use wasm_bindgen::prelude::*;
use zlib_rs::{DeflateConfig, ReturnCode, compress_bound, compress_slice, decompress_slice};

fn predict(mode: u8, a: u8, b: u8, c: u8) -> u8 {
    match mode {
        0 => 0,
        1 => a,
        2 => b,
        3 => a.midpoint(b),
        _ => {
            let da = b.abs_diff(c) as i16;
            let db = a.abs_diff(c) as i16;
            let dc = (a as i16 + b as i16 - 2 * c as i16).abs();
            if da <= db && da <= dc {
                a
            } else if db <= dc {
                b
            } else {
                c
            }
        }
    }
}
fn compress(src: &[u8], level: i32) -> Option<Vec<u8>> {
    let mut out = vec![0; compress_bound(src.len())];
    let (data, status) = compress_slice(
        &mut out,
        src,
        DeflateConfig {
            level,
            ..Default::default()
        },
    );
    if status != ReturnCode::Ok {
        return None;
    }
    let len = data.len();
    out.truncate(len);
    Some(out)
}

// PNG predictor operates on bytes, even for 16-bit samples.
fn filter(src: &[u8], stride: usize, bpp: usize, adaptive: bool) -> Vec<u8> {
    let mut rows = Vec::with_capacity(src.len() + src.len() / stride);
    let mut trial = vec![0; stride];
    let zeroes = vec![0; stride];
    let mut above = zeroes.as_slice();
    for row in src.chunks_exact(stride) {
        let pos = rows.len();
        rows.push(0);
        rows.extend_from_slice(row);
        if adaptive {
            let mut best: u32 = row.iter().map(|&v| (v as i8).unsigned_abs() as u32).sum();
            for mode in 1..=4 {
                let mut score = 0;
                for i in 0..stride {
                    let (left, corner) = if i >= bpp {
                        (row[i - bpp], above[i - bpp])
                    } else {
                        (0, 0)
                    };
                    trial[i] = row[i].wrapping_sub(predict(mode, left, above[i], corner));
                    score += (trial[i] as i8).unsigned_abs() as u32;
                    if score >= best {
                        break;
                    }
                }
                if score < best {
                    best = score;
                    rows[pos] = mode;
                    rows[pos + 1..].copy_from_slice(&trial);
                }
            }
        }
        above = row;
    }
    rows
}
fn deflate(src: &[u8], stride: usize, bpp: usize, indexed: bool, hard: bool) -> Option<Vec<u8>> {
    let mut best = compress(&filter(src, stride, bpp, !indexed), 6)?;
    if hard {
        for adaptive in [false, true] {
            let other = compress(&filter(src, stride, bpp, adaptive), 9)?;
            if other.len() < best.len() {
                best = other;
            }
        }
    }
    Some(best)
}

#[wasm_bindgen]
pub fn scanlines(src: &[u8], w: usize, h: usize, hard: bool) -> Option<Vec<u8>> {
    if !super::valid(w, h) || src.len() != 4 * w * h {
        return None;
    }
    let opaque = src.chunks_exact(4).all(|p| p[3] == 255);
    let gray = src.chunks_exact(4).all(|p| p[0] == p[1] && p[1] == p[2]);
    let channels = 4 - 2 * gray as usize - opaque as usize;
    let mut raw = Vec::with_capacity(channels * w * h);
    for p in src.chunks_exact(4) {
        raw.extend_from_slice(&p[..if gray { 1 } else { 3 }]);
        if !opaque {
            raw.push(p[3]);
        }
    }
    let mut out = vec![[0, 0, 4, 2, 6][channels]];
    out.extend(deflate(&raw, w * channels, channels, false, hard)?);
    Some(out)
}
pub fn indices(data: &[u8], w: usize, depth: usize, hard: bool) -> Option<Vec<u8>> {
    let stride = (w * depth).div_ceil(8);
    let mut packed = vec![0; stride * (data.len() / w)];
    for (row, out) in data.chunks_exact(w).zip(packed.chunks_exact_mut(stride)) {
        for (x, v) in row.iter().enumerate() {
            out[x * depth / 8] |= v << (8 - depth - x * depth % 8);
        }
    }
    deflate(&packed, stride, 1, true, hard)
}

#[wasm_bindgen]
pub fn refilter(data: &[u8], w: usize, h: usize, bpp: usize, hard: bool) -> Option<Vec<u8>> {
    if !super::valid(w, h) || ![2, 4, 6, 8].contains(&bpp) || w * h * bpp > 4 * super::MAX_PIXELS {
        return None;
    }
    let stride = w * bpp;
    let mut decoded = vec![0; h * (stride + 1)];
    let len = decoded.len();
    let (rows, status) = decompress_slice(&mut decoded, data, Default::default());
    if status != ReturnCode::Ok || rows.len() != len {
        return None;
    }
    let mut raw = vec![0; stride * h];
    for (y, row) in rows.chunks_exact(stride + 1).enumerate() {
        if row[0] > 4 {
            return None;
        }
        for x in 0..stride {
            let i = y * stride + x;
            raw[i] = row[x + 1].wrapping_add(predict(
                row[0],
                if x >= bpp { raw[i - bpp] } else { 0 },
                if y > 0 { raw[i - stride] } else { 0 },
                if x >= bpp && y > 0 {
                    raw[i - stride - bpp]
                } else {
                    0
                },
            ));
        }
    }
    drop(decoded);
    deflate(&raw, stride, bpp, false, hard)
}

#[test]
fn deep_samples() {
    let bytes = (0..128).collect::<Vec<_>>();
    let source = compress(&filter(&bytes, 16, 2, false), 1).unwrap();
    let result = refilter(&source, 8, 8, 2, false).unwrap();
    assert!(result.len() < source.len());
    assert_eq!(refilter(&result, 8, 8, 2, false).unwrap(), result);
    for n in 0..source.len() {
        assert!(refilter(&source[..n], 8, 8, 2, false).is_none());
    }
    assert!(refilter(&source, 1, 1, 2, true).is_none());
}

#[wasm_bindgen]
pub fn rgba(src: &[u8], w: usize, h: usize, hard: bool) -> Option<Vec<u8>> {
    if !super::valid(w, h) || src.len() != w * h * 4 {
        return None;
    }
    deflate(src, w * 4, 4, false, hard)
}

#[test]
fn randomized_filters_and_limits() {
    let mut state = 41_u32;
    for stride in [2, 4, 16, 62, 128] {
        let raw: Vec<_> = (0..stride * 16)
            .map(|_| {
                state = state.wrapping_mul(1664525).wrapping_add(1013904223);
                (state >> 24) as u8
            })
            .collect();
        let source = compress(&filter(&raw, stride, 2, false), 1).unwrap();
        let filtered = refilter(&source, stride / 2, 16, 2, false).unwrap();
        assert_eq!(
            refilter(&filtered, stride / 2, 16, 2, false).unwrap(),
            filtered
        );
        assert!(refilter(&raw, stride / 2, 16, 2, false).is_none());
    }
    assert!(refilter(&[], usize::MAX, usize::MAX, 8, true).is_none());
    assert!(refilter(&compress(&[5, 0, 0], 1).unwrap(), 1, 1, 2, false).is_none());
}
