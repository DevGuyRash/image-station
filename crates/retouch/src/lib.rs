//! Operations on straight-alpha sRGB. All spatial filters weight colour by coverage.
use wasm_bindgen::prelude::*;

fn luma(p: &[u8]) -> usize {
    (54 * p[0] as usize + 183 * p[1] as usize + 19 * p[2] as usize + 128) >> 8
}

#[wasm_bindgen]
pub fn develop(data: &mut [u8], w: usize, tone: &[f32], scale: f32, areas: &[i32]) {
    if w == 0 || w > 16383 || !data.len().is_multiple_of(4 * w) || data.is_empty() {
        return;
    }
    let &[
        brightness,
        contrast,
        highlights,
        shadows,
        saturation,
        warmth,
        tint,
        sharpness,
        sepia,
        invert,
    ] = tone
    else {
        return;
    };
    if tone.iter().enumerate().any(|(i, v)| i != 7 && *v != 0.) {
        // A lookup in luminance space keeps hue independent of the tone curve.
        let lut: [[i32; 3]; 256] = std::array::from_fn(|i| {
            let x = i as f32 / 255.;
            let exposure = brightness / 100.;
            let mut y = x + exposure
                * if exposure > 0. {
                    (1. - x) * 0.65
                } else {
                    x * 0.65
                };
            // Each stage is monotone even at the ends of the slider range.
            let t = 2. * y - 1.;
            y += contrast / 100.
                * t
                * (if contrast > 0. {
                    0.24 * (1. - t * t)
                } else {
                    0.42
                });
            let lift = (1. - 2. * y).max(0.);
            let light = (2. * y - 1.).max(0.);
            y += shadows / 100. * lift * 0.38 + highlights / 100. * light * 0.38;
            let weight = 0.35 + 2.6 * x * (1. - x);
            let brown = sepia / 100. * weight;
            let base = y * 255.;
            let red = warmth * 0.56 + tint * 0.26;
            let blue = -warmth * 0.61 + tint * 0.29;
            [
                base + weight * red + brown * 37.,
                base - weight * tint * 0.42 + brown * 7.,
                base + weight * blue - brown * 39.,
            ]
            .map(|v| (v * 256.).round() as i32 + 128)
        });
        let sat = ((1. + saturation / 100.) * (1. - sepia / 100.) * 256.).round() as i32;
        let mask = if invert != 0. { 255 } else { 0 };
        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        let tail = if sat == 256 {
            offsets(data, &lut, mask)
        } else {
            &mut *data
        };
        #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
        let tail = &mut *data;
        for p in tail.chunks_exact_mut(4) {
            let l = luma(p);
            let bias = lut[l];
            for k in 0..3 {
                let value = (bias[k] + sat * (p[k] as i32 - l as i32)) >> 8;
                p[k] = value.clamp(0, 255) as u8 ^ mask;
            }
        }
    }
    if sharpness != 0. {
        detail(data, w, sharpness / 100., scale)
    }
    let h = data.len() / 4 / w;
    for a in areas.chunks_exact(5) {
        let x = a[0].max(0) as usize;
        let y = a[1].max(0) as usize;
        let right = (a[0].saturating_add(a[2]).max(0) as usize).min(w);
        let bottom = (a[1].saturating_add(a[3]).max(0) as usize).min(h);
        if right <= x || bottom <= y {
            continue;
        }
        let width = right - x;
        // The rectangle is already in preview coordinates. Use its original
        // extent before clipping, so zooming the viewport cannot weaken a cover.
        // A line of type needs blocks comparable with its letter height.
        let short = a[2].min(a[3]) as f32;
        let long = a[2].max(a[3]) as f32;
        let span = (short * 0.8).min((long / 10.).max(short / 6.));
        let step = span.max(scale.clamp(0., 1.) * 18.).round().max(2.) as usize;
        if a[4] == 1 {
            for j in (y..bottom).step_by(step) {
                for i in (x..right).step_by(step) {
                    let mut sum = [0; 4];
                    for row in j..(j + step).min(bottom) {
                        for p in data[4 * (row * w + i)..4 * (row * w + (i + step).min(right))]
                            .chunks_exact(4)
                        {
                            add(&mut sum, p, 1)
                        }
                    }
                    for row in j..(j + step).min(bottom) {
                        for p in data[4 * (row * w + i)..4 * (row * w + (i + step).min(right))]
                            .chunks_exact_mut(4)
                        {
                            write(p, sum)
                        }
                    }
                }
            }
        } else {
            let mut buf = vec![0; width * (bottom - y) * 4];
            for (j, row) in buf.chunks_exact_mut(width * 4).enumerate() {
                let start = 4 * ((y + j) * w + x);
                row.copy_from_slice(&data[start..start + row.len()])
            }
            let mut tmp = vec![0; buf.len()];
            for _ in 0..2 {
                blur_transpose(&buf, &mut tmp, width, step / 2);
                blur_transpose(&tmp, &mut buf, bottom - y, step / 2);
            }
            for (j, row) in buf.chunks_exact(width * 4).enumerate() {
                let start = 4 * ((y + j) * w + x);
                data[start..start + row.len()].copy_from_slice(row)
            }
        }
    }
}
// An opaque white block exceeds signed 32-bit sums at 182 x 182.
fn add(sum: &mut [i64; 4], p: &[u8], sign: i64) {
    let a = p[3] as i64 * sign;
    for k in 0..3 {
        sum[k] += p[k] as i64 * a
    }
    sum[3] += a;
}
fn write(p: &mut [u8], sum: [i64; 4]) {
    if sum[3] > 0 {
        for k in 0..3 {
            p[k] = ((sum[k] + sum[3] / 2) / sum[3]) as u8
        }
    }
}
fn blur_transpose(src: &[u8], out: &mut [u8], w: usize, r: usize) {
    let h = src.len() / 4 / w;
    for (y, row) in src.chunks_exact(w * 4).enumerate() {
        let mut sum = [0; 4];
        for p in row.chunks_exact(4).take(r) {
            add(&mut sum, p, 1)
        }
        for x in 0..w {
            if x + r < w {
                add(&mut sum, &row[(x + r) * 4..], 1)
            }
            if x > r {
                add(&mut sum, &row[(x - r - 1) * 4..], -1)
            }
            let dest = &mut out[4 * (x * h + y)..];
            write(dest, sum);
            dest[3] = row[4 * x + 3];
        }
    }
}

fn detail(data: &mut [u8], w: usize, amount: f32, scale: f32) {
    let h = data.len() / 4 / w;
    let src = data.to_vec();
    let radius = (scale * if amount < 0. { 3. } else { 1.5 })
        .round()
        .clamp(1., 4.) as usize;
    let gain = amount * scale.clamp(0.2, 1.).sqrt() * if amount < 0. { 0.85 } else { 0.95 };
    let mut i = 0;
    while i < w * h {
        let (x, y) = (i % w, i / w);
        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        if x >= radius
            && x + 4 + radius <= w
            && y >= radius
            && y + radius < h
            && detail4(&src, &mut data[i * 4..], i, w, radius, gain)
        {
            i += 4;
            continue;
        }
        let p = &mut data[i * 4..i * 4 + 4];
        i += 1;
        let mut sum = [0; 4];
        for j in [
            y * w + x.saturating_sub(radius),
            y * w + (x + radius).min(w - 1),
            y.saturating_sub(radius) * w + x,
            (y + radius).min(h - 1) * w + x,
        ] {
            add(&mut sum, &src[4 * j..], 1)
        }
        if sum[3] == 0 {
            continue;
        }
        for k in 0..3 {
            let v = p[k] as f32;
            let delta = v - sum[k] as f32 / sum[3] as f32;
            let change = if gain > 0. {
                delta.clamp(-24., 24.)
            } else {
                delta
            };
            p[k] = (v + gain * change + 0.5) as u8;
        }
    }
}

#[wasm_bindgen]
pub fn suggest(data: &[u8]) -> Vec<i32> {
    let mut hist = [0usize; 256];
    let mut count = 0;
    for p in data.chunks_exact(4).step_by((data.len() / 400000).max(1)) {
        if p[3] >= 128 {
            hist[luma(p)] += 1;
            count += 1
        }
    }
    if count < 32
        || hist.iter().max().copied().unwrap_or(0) > count / 5
        || hist[246..].iter().sum::<usize>() > count / 4
    {
        return vec![0; 4];
    }
    let percentile = |pct| {
        let mut n = 0;
        for (value, freq) in hist.iter().enumerate() {
            n += freq;
            if n * 100 >= count * pct {
                return value as i32;
            }
        }
        255
    };
    let (lo, mid, hi) = (percentile(3usize), percentile(50), percentile(97));
    let brightness = if mid < 100 {
        ((100 - mid) / 3).min(18)
    } else if mid > 165 {
        ((165 - mid) / 4).max(-12)
    } else {
        0
    };
    vec![
        brightness,
        ((190 - hi + lo) / 5).clamp(0, 16),
        -((hi - 238) / 2).max(0),
        ((75 - mid) / 3).clamp(0, 18),
    ]
}

fn distance(a: &[u8], b: &[u8]) -> u8 {
    (0..3).map(|i| a[i].abs_diff(b[i])).max().unwrap_or(0)
}
fn neighbors(i: usize, w: usize, n: usize) -> impl Iterator<Item = usize> {
    [
        i.wrapping_sub(w),
        i + w,
        if i.is_multiple_of(w) { n } else { i - 1 },
        if (i + 1).is_multiple_of(w) { n } else { i + 1 },
    ]
    .into_iter()
    .filter(move |&j| j < n)
}
#[wasm_bindgen]
pub fn cut(data: &mut [u8], w: usize, cuts: &[i32]) {
    let n = data.len() / 4;
    if w == 0 || w > 16383 || n == 0 {
        return;
    }
    for cut in cuts.chunks_exact(4) {
        let (x, y, t, connected) = (cut[0] as usize, cut[1] as usize, cut[2], cut[3]);
        if x >= w || y >= n / w {
            continue;
        }
        let seed = y * w + x;
        let bg = [data[4 * seed], data[4 * seed + 1], data[4 * seed + 2]];
        if data[4 * seed + 3] == 0 {
            continue;
        }
        let threshold = ((t.clamp(0, 100) * 255 + 50) / 100) as u8;
        let mut state = vec![0u8; n];
        if connected != 0 {
            let mut stack = vec![seed];
            state[seed] = 1;
            while let Some(i) = stack.pop() {
                for j in neighbors(i, w, n) {
                    if state[j] == 0 {
                        if distance(&data[j * 4..], &bg) <= threshold && data[j * 4 + 3] != 0 {
                            state[j] = 1;
                            stack.push(j)
                        } else {
                            state[j] = 2
                        }
                    }
                }
            }
        } else {
            for (s, p) in state.iter_mut().zip(data.chunks_exact(4)) {
                *s = if distance(p, &bg) <= threshold { 1 } else { 2 }
            }
        }
        for (i, &s) in state.iter().enumerate() {
            if s == 1 {
                data[4 * i + 3] = 0;
                continue;
            }
            if s != 2 || !neighbors(i, w, n).any(|j| state[j] == 1) {
                continue;
            }
            // Estimate coverage by projecting a mixed edge onto the local background-to-ink line.
            let p = &data[4 * i..];
            let Some(j) = neighbors(i, w, n)
                .filter(|&j| state[j] != 1 && data[j * 4 + 3] > 0)
                .max_by_key(|&j| distance(&bg, &data[j * 4..]))
            else {
                continue;
            };
            let d = |k: usize| data[j * 4 + k] as f32 - bg[k] as f32;
            let delta = |k: usize| p[k] as f32 - bg[k] as f32;
            let norm = (0..3).map(|k| d(k) * d(k)).sum::<f32>();
            let a = (0..3).map(|k| d(k) * delta(k)).sum::<f32>() / norm.max(1.);
            if a > 0. && a < 1. && (0..3).all(|k| (delta(k) - a * d(k)).abs() < 12.) {
                let p = &mut data[4 * i..];
                for k in 0..3 {
                    p[k] = (bg[k] as f32 + (p[k] as f32 - bg[k] as f32) / a + 0.5) as u8
                }
                p[3] = (p[3] as f32 * a + 0.5) as u8;
            }
        }
    }
}

#[wasm_bindgen]
pub fn bounds(data: &[u8], w: usize) -> Vec<usize> {
    if w == 0 || w > 16383 || data.len() < 4 * w {
        return vec![0; 4];
    }
    let h = data.len() / 4 / w;
    let whole = vec![0, 0, w, h];
    let pixel = |i: usize| &data[4 * i..4 * i + 4];
    let bg = pixel(0);
    let different =
        |p: &[u8]| p[3].abs_diff(bg[3]) > 8 || p[3].min(bg[3]) > 8 && distance(p, bg) > 12;
    if [w - 1, (h - 1) * w, w * h - 1]
        .iter()
        .any(|&i| different(pixel(i)))
    {
        return whole;
    }
    let (mut left, mut top, mut right, mut bottom) = (w, h, 0, 0);
    for (i, p) in data.chunks_exact(4).enumerate() {
        if different(p) {
            let (x, y) = (i % w, i / w);
            left = left.min(x);
            top = top.min(y);
            right = right.max(x + 1);
            bottom = bottom.max(y + 1);
        }
    }
    if right <= left || bottom <= top {
        whole
    } else {
        vec![left, top, right - left, bottom - top]
    }
}
// Four opaque pixels per vector. Transparent borders and short rows take the weighted path.
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
fn detail4(src: &[u8], dest: &mut [u8], i: usize, stride: usize, r: usize, gain: f32) -> bool {
    use core::arch::wasm32::*;
    let load = |j: usize| {
        let block = &src[j * 4..j * 4 + 16];
        // SAFETY: v128_load permits unaligned addresses and reads exactly the checked 16 bytes.
        unsafe { v128_load(block.as_ptr().cast()) }
    };
    let (top, bottom, left, right, mid) = (
        load(i - stride * r),
        load(i + stride * r),
        load(i - r),
        load(i + r),
        load(i),
    );
    let alpha = u32x4_splat(0xff000000);
    let all = v128_and(v128_and(top, bottom), v128_and(left, right));
    if v128_any_true(v128_andnot(alpha, all)) {
        return false;
    }
    let filter = |expand: fn(v128) -> v128| {
        let total = i16x8_add(
            i16x8_add(expand(top), expand(bottom)),
            i16x8_add(expand(left), expand(right)),
        );
        let p = expand(mid);
        let mut delta = i16x8_sub(i16x8_shl(p, 2), total);
        if gain > 0. {
            delta = i16x8_min(i16x8_max(delta, i16x8_splat(-96)), i16x8_splat(96))
        }
        let change = i16x8_mul(delta, i16x8_splat((gain * 32.).round() as i16));
        i16x8_add(p, i16x8_shr(i16x8_add(change, i16x8_splat(64)), 7))
    };
    let rgb = u8x16_narrow_i16x8(
        filter(u16x8_extend_low_u8x16),
        filter(u16x8_extend_high_u8x16),
    );
    let block = &mut dest[..16];
    // SAFETY: the exclusive slice spans exactly one unaligned SIMD store.
    unsafe { v128_store(block.as_mut_ptr().cast(), v128_bitselect(mid, rgb, alpha)) }
    true
}

// For unchanged saturation, each channel receives a constant signed offset
// indexed by luminance. Pack four sets of offsets for bytewise saturation.
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
fn offsets<'a>(data: &'a mut [u8], lut: &[[i32; 3]; 256], mask: u8) -> &'a mut [u8] {
    use core::arch::wasm32::*;
    let bias: [(u32, u32); 256] = std::array::from_fn(|i| {
        let d = lut[i].map(|v| (v >> 8) - i as i32);
        let pack = |sign: i32| {
            u32::from_le_bytes([
                (sign * d[0]).clamp(0, 255) as u8,
                (sign * d[1]).clamp(0, 255) as u8,
                (sign * d[2]).clamp(0, 255) as u8,
                0,
            ])
        };
        (pack(1), pack(-1))
    });
    let (chunks, rest) = data.as_chunks_mut::<16>();
    let flip = u32x4_splat(mask as u32 * 0x010101);
    for block in chunks {
        let a = bias[luma(block)];
        let b = bias[luma(&block[4..])];
        let c = bias[luma(&block[8..])];
        let d = bias[luma(&block[12..])];
        let add = u32x4(a.0, b.0, c.0, d.0);
        let sub = u32x4(a.1, b.1, c.1, d.1);
        // SAFETY: the exclusive 16-byte array is initialized and both operations allow unaligned access.
        unsafe {
            let p = v128_load(block.as_ptr().cast());
            let result = v128_xor(u8x16_sub_sat(u8x16_add_sat(p, add), sub), flip);
            v128_store(block.as_mut_ptr().cast(), result);
        }
    }
    rest
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn neutral_greys_and_order() {
        let ramp: Vec<u8> = (0..=255).flat_map(|x| [x, x, x, 127]).collect();
        for i in 0..5 {
            for value in [-100., 0., 100.] {
                let mut pixels = ramp.clone();
                let mut tone = [0.; 10];
                tone[i] = value;
                develop(&mut pixels, 256, &tone, 1., &[]);
                if value == 0. {
                    assert_eq!(pixels, ramp)
                }
                let mut prev = 0;
                for p in pixels.chunks_exact(4) {
                    assert_eq!(p, [p[0], p[0], p[0], 127]);
                    assert!(p[0] >= prev);
                    prev = p[0]
                }
            }
        }
    }
    #[test]
    fn edge_coverage_and_connectivity() {
        let bg = [255, 255, 255, 255];
        let edge = [255, 127, 127, 255];
        let red = [255, 0, 0, 255];
        let mut pixels = [bg, edge, red, bg].concat();
        cut(&mut pixels, 4, &[0, 0, 5, 1]);
        assert_eq!(&pixels[4..8], &[255, 0, 0, 128]);
        assert_eq!(pixels[3], 0);
        assert_eq!(pixels[15], 255);
        cut(&mut pixels, 4, &[3, 0, 5, 0]);
        assert_eq!(pixels[15], 0);
    }
    #[test]
    fn transparent_green_does_not_bleed() {
        for mode in [0, 1] {
            let mut pixels = [255, 0, 0, 255, 0, 255, 0, 0, 255, 0, 0, 255];
            let mut tone = [0.; 10];
            tone[7] = -80.;
            develop(&mut pixels, 3, &tone, 1., &[0, 0, 3, 1, mode]);
            assert_eq!(pixels[..4], [255, 0, 0, 255]);
            assert_eq!(pixels[7], 0);
        }
    }
    #[test]
    fn large_blocks_average_without_overflow() {
        let mut image = vec![255; 4 * 1200 * 1200];
        for row in image.chunks_exact_mut(4 * 1200) {
            for p in row.chunks_exact_mut(4).step_by(2) {
                p[0] = 0;
            }
        }
        develop(&mut image, 1200, &[0.; 10], 1., &[0, 0, 1200, 1200, 1]);
        assert!(image.chunks_exact(4).all(|p| p == [128, 255, 255, 255]));
    }

    #[test]
    fn crop_and_paper() {
        let mut pixels = vec![255; 10 * 10 * 4];
        assert_eq!(bounds(&pixels, 10), [0, 0, 10, 10]);
        for y in 2..7 {
            for x in 1..9 {
                pixels[(y * 10 + x) * 4] = 12
            }
        }
        pixels[12] = 246;
        assert_eq!(bounds(&pixels, 10), [1, 2, 8, 5]);
        assert_eq!(suggest(&pixels), [0; 4]);
    }
}
