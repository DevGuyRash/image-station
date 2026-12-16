use std::collections::BTreeMap;
use wasm_bindgen::prelude::*;
use weezl::{BitOrder, encode::Encoder};

type Color = [u8; 4];

fn pixel(p: &[u8], gif: bool) -> Color {
    if gif && p[3] < 128 {
        [0; 4]
    } else {
        [p[0], p[1], p[2], if gif { 255 } else { p[3] }]
    }
}
fn exact(src: &[u8], gif: bool) -> Option<(Vec<Color>, Vec<u8>)> {
    let mut map = BTreeMap::new();
    let mut colors = Vec::new();
    let mut indices = Vec::new();
    for p in src.chunks_exact(4) {
        let c = pixel(p, gif);
        let idx = map.entry(c).or_insert_with(|| {
            colors.push(c);
            colors.len() - 1
        });
        indices.push(u8::try_from(*idx).ok()?);
    }
    Some((colors, indices))
}

#[derive(Clone, Copy, Default)]
struct Bin {
    count: u32,
    sum: [u64; 3],
    index: u8,
}
impl Bin {
    fn mean(self, c: usize) -> u8 {
        ((self.sum[c] + self.count as u64 / 2) / self.count as u64) as u8
    }
}
fn key(p: &[u8]) -> usize {
    ((p[0] as usize >> 3) << 10) | ((p[1] as usize >> 3) << 5) | (p[2] as usize >> 3)
}

// Keep the opaque and transparent samples separate. Repeatedly split the group
// with the greatest weighted squared error along its most variable channel.
struct Group {
    ids: Vec<usize>,
    stats: Bin,
    axis: usize,
    error: f64,
}
impl Group {
    fn new(ids: Vec<usize>, bins: &[Bin]) -> Self {
        let mut stats = Bin::default();
        let mut squares = [0.; 3];
        for &i in &ids {
            let b = bins[i];
            stats.count += b.count;
            for (c, s) in squares.iter_mut().enumerate() {
                stats.sum[c] += b.sum[c];
                *s += (b.sum[c] as f64).powi(2) / b.count as f64;
            }
        }
        let mut axis = 0;
        let mut error = 0.;
        if ids.len() > 1 {
            for c in 0..3 {
                let e = (squares[c] - (stats.sum[c] as f64).powi(2) / stats.count as f64)
                    * [3., 4., 2.][c];
                if e > error {
                    axis = c;
                    error = e
                }
            }
        }
        Self {
            ids,
            stats,
            axis,
            error,
        }
    }
}
fn quantize(src: &[u8], gif: bool, limit: usize) -> Option<(Vec<Color>, Vec<u8>)> {
    let mut bins = vec![Bin::default(); 32768];
    let mut alpha = false;
    for p in src.chunks_exact(4) {
        if !gif && p[3] != 0 && p[3] != 255 {
            return None;
        }
        if p[3] < 128 {
            alpha = true;
            continue;
        }
        let b = &mut bins[key(p)];
        b.count += 1;
        for (s, &v) in b.sum.iter_mut().zip(p) {
            *s += v as u64;
        }
    }
    let mut colors = Vec::new();
    if alpha {
        colors.push([0; 4]);
    }
    let ids: Vec<_> = (0..bins.len()).filter(|&i| bins[i].count > 0).collect();
    if ids.is_empty() {
        return Some((colors, vec![0; src.len() / 4]));
    }
    let mut groups = vec![Group::new(ids, &bins)];
    while groups.len() + colors.len() < limit {
        let (i, g) = groups
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.error.total_cmp(&b.1.error))?;
        if g.error <= 0. {
            break;
        }
        let Group {
            mut ids,
            stats,
            axis,
            ..
        } = groups.swap_remove(i);
        ids.sort_unstable_by_key(|&i| bins[i].mean(axis));
        let split = ids
            .partition_point(|&i| bins[i].mean(axis) < stats.mean(axis))
            .clamp(1, ids.len() - 1);
        let other = ids.split_off(split);
        groups.push(Group::new(ids, &bins));
        groups.push(Group::new(other, &bins));
    }
    groups.sort_unstable_by_key(|g| g.stats.mean(1));
    for g in groups {
        for i in g.ids {
            bins[i].index = colors.len() as u8;
        }
        colors.push([g.stats.mean(0), g.stats.mean(1), g.stats.mean(2), 255]);
    }
    let indices = src
        .chunks_exact(4)
        .map(|p| if p[3] < 128 { 0 } else { bins[key(p)].index })
        .collect();
    Some((colors, indices))
}

// First byte = palette length minus one, then RGBA entries and compressed indices.
#[wasm_bindgen]
pub fn palette(
    src: &[u8],
    w: usize,
    h: usize,
    gif: bool,
    limit: usize,
    hard: bool,
) -> Option<Vec<u8>> {
    if !super::valid(w, h) || src.len() != 4 * w * h || limit > 256 || limit == 1 {
        return None;
    }
    let (colors, indices) = exact(src, gif).or_else(|| {
        if limit == 0 {
            None
        } else {
            quantize(src, gif, limit)
        }
    })?;
    let mut out = vec![(colors.len() - 1) as u8];
    out.extend(colors.iter().flatten());
    let bits = colors.len().next_power_of_two().ilog2().max(1) as u8;
    if gif {
        out.extend(
            Encoder::new(BitOrder::Lsb, bits.max(2))
                .encode(&indices)
                .ok()?,
        );
    } else {
        out.extend(super::pack::indices(
            &indices,
            w,
            bits.next_power_of_two() as usize,
            hard,
        )?);
    }
    Some(out)
}

#[test]
fn palette_boundaries() {
    let mut data = Vec::new();
    for n in 0..256 {
        data.extend([n as u8, 0, 0, 255]);
    }
    assert_eq!(palette(&data, 256, 1, false, 0, false).unwrap()[0], 255);
    data.extend([1, 1, 1, 255]);
    assert!(palette(&data, 257, 1, false, 0, false).is_none());
    assert!(palette(&data, 257, 1, true, 16, false).unwrap()[0] < 16);
    assert!(palette(&data[..4], 1, 1, true, 0, false).is_some());
    for p in data.chunks_exact_mut(4) {
        p[3] = 0;
    }
    assert_eq!(palette(&data, 257, 1, false, 256, false).unwrap()[0], 0);
}
