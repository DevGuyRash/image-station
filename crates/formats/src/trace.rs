//! Trace the boundaries of stacked fills, so antialiasing cannot expose a seam.
use std::{collections::BTreeMap, fmt::Write};
use wasm_bindgen::prelude::*;

type Point = (i32, i32);
fn sub(a: Point, b: Point) -> Point {
    (a.0 - b.0, a.1 - b.1)
}
fn dot(a: Point, b: Point) -> f64 {
    (a.0 * b.0 + a.1 * b.1) as f64
}
fn midpoint(a: Point, b: Point) -> String {
    format!("{} {}", (a.0 + b.0) as f32 / 2., (a.1 + b.1) as f32 / 2.)
}

// Split a contour where the chord misses the most. Bound work on sawtooth edges.
fn path(points: &[Point], epsilon: f64, out: &mut String, budget: &mut usize) -> Option<()> {
    let mut stack = vec![(0, points.len() - 1)];
    let mut vertices = Vec::new();
    while let Some((l, r)) = stack.pop() {
        *budget = budget.checked_sub(r - l)?;
        let d = sub(points[r], points[l]);
        let norm = dot(d, d);
        let mut best = epsilon * epsilon;
        let mut split = l;
        for i in l + 1..r {
            let v = sub(points[i], points[l]);
            let u = dot(v, d).clamp(0., norm);
            let error = dot(v, v) - u * (2. * dot(v, d) - u) / norm.max(1.);
            if error > best {
                best = error;
                split = i
            }
        }
        if split != l {
            stack.push((split, r));
            stack.push((l, split))
        } else {
            vertices.push(points[l])
        }
    }
    let n = vertices.len();
    if n < 3 {
        return Some(());
    }
    let smooth = |i: usize| {
        let a = sub(vertices[i], vertices[(i + n - 1) % n]);
        let b = sub(vertices[(i + 1) % n], vertices[i]);
        dot(a, b) > 0.57 * (dot(a, a) * dot(b, b)).sqrt()
    };
    if smooth(0) {
        write!(out, "M{}", midpoint(vertices[n - 1], vertices[0])).ok()?
    } else {
        write!(out, "M{} {}", vertices[0].0, vertices[0].1).ok()?
    }
    for i in 0..n {
        let (x, y) = vertices[i];
        if smooth(i) {
            write!(
                out,
                "Q{x} {y} {}",
                midpoint(vertices[i], vertices[(i + 1) % n])
            )
            .ok()?
        } else if i > 0 {
            let prev = vertices[i - 1];
            if !smooth(i - 1) && prev.0 == x {
                write!(out, "V{y}").ok()?
            } else if !smooth(i - 1) && prev.1 == y {
                write!(out, "H{x}").ok()?
            } else {
                write!(out, "L{x} {y}").ok()?
            }
        }
    }
    out.push('Z');
    Some(())
}

#[wasm_bindgen]
pub fn trace(data: &[u8], w: usize, quality: usize) -> Option<String> {
    if w == 0
        || w > 16383
        || data.is_empty()
        || !data.len().is_multiple_of(4 * w)
        || data.len() > 96_000_000
    {
        return None;
    }
    let h = data.len() / 4 / w;
    let (limit, epsilon, step) = *[(32, 0.85, 8u8), (16, 1.15, 16), (8, 1.65, 32)].get(quality)?;
    let mut hist = BTreeMap::new();
    let mut visible = 0;
    let mut flat = 0;
    for (i, p) in data
        .chunks_exact(4)
        .enumerate()
        .step_by((w * h / 100000).max(1))
    {
        if p[3] < 96 {
            continue;
        }
        visible += 1;
        if i > 0 && p == &data[4 * i - 4..4 * i] {
            flat += 1
        }
        let color = [p[0], p[1], p[2], p[3]];
        *hist.entry(color).or_insert(0usize) += 1;
    }
    if visible == 0 || visible > 128 && flat * 3 < visible {
        return None;
    }
    let mut colors: Vec<_> = hist.into_iter().collect();
    colors.sort_by_key(|p| std::cmp::Reverse(p.1));
    let mut palette: Vec<[u8; 4]> = Vec::new();
    for (p, freq) in colors {
        if palette.len() >= limit || freq * 1000 < visible {
            break;
        }
        if palette
            .iter()
            .all(|q| (0..4).any(|k| p[k].abs_diff(q[k]) >= step))
        {
            palette.push(p)
        }
    }
    if palette.is_empty() {
        return None;
    }
    let mut labels = Vec::with_capacity(w * h);
    let mut error = 0u64;
    for p in data.chunks_exact(4) {
        if p[3] < 96 {
            labels.push(0);
            continue;
        }
        let mut best = i32::MAX;
        let mut index = 0;
        for (i, c) in palette.iter().enumerate() {
            let d = (0..4).map(|k| (p[k] as i32 - c[k] as i32).pow(2)).sum();
            if d < best {
                best = d;
                index = i + 1;
                if d == 0 {
                    break;
                }
            }
        }
        labels.push(index as u8);
        error += best as u64;
    }
    if error > 2400 * labels.len() as u64 {
        return None;
    }
    let mut svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">"#
    );
    let mut budget = 12_000_000;
    for (index, &[r, g, b, a]) in palette.iter().enumerate() {
        let inside = |i: usize| {
            let rank = labels[i] as usize;
            rank == index + 1 || rank > index + 1 && palette[rank - 1][3] == 255
        };
        let mut edges = BTreeMap::<Point, Vec<Point>>::new();
        for i in 0..labels.len() {
            if !inside(i) {
                continue;
            }
            let (x, y) = ((i % w) as i32, (i / w) as i32);
            if y == 0 || !inside(i - w) {
                edges.entry((x, y)).or_default().push((x + 1, y))
            }
            if x + 1 == w as i32 || !inside(i + 1) {
                edges.entry((x + 1, y)).or_default().push((x + 1, y + 1))
            }
            if y + 1 == h as i32 || !inside(i + w) {
                edges.entry((x + 1, y + 1)).or_default().push((x, y + 1))
            }
            if x == 0 || !inside(i - 1) {
                edges.entry((x, y + 1)).or_default().push((x, y))
            }
            if edges.len() > 150000 {
                return None;
            }
        }
        let mut d = String::new();
        while let Some((&start, _)) = edges.first_key_value() {
            let mut points = vec![start];
            let mut p = start;
            loop {
                let list = edges.get_mut(&p)?;
                let next = list.pop()?;
                if list.is_empty() {
                    edges.remove(&p);
                }
                points.push(next);
                if next == start {
                    break;
                }
                p = next;
            }
            path(
                &points,
                if points.len() < 16 { 0.6 } else { epsilon },
                &mut d,
                &mut budget,
            )?;
        }
        if !d.is_empty() {
            write!(svg, "<path fill=\"#{r:02x}{g:02x}{b:02x}\"").ok()?;
            if a != 255 {
                write!(svg, " fill-opacity=\"{:.3}\"", a as f32 / 255.).ok()?
            }
            write!(svg, " fill-rule=\"evenodd\" d=\"{d}\"/>").ok()?;
        }
        if svg.len() > labels.len().clamp(4096, 1_000_000) {
            return None;
        }
    }
    if !svg.contains("<path") {
        return None;
    }
    svg.push_str("</svg>");
    Some(svg)
}
