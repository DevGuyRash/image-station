//! Trace the boundaries of stacked fills, so antialiasing cannot expose a seam.
use std::{collections::BTreeMap, fmt::Write};
use wasm_bindgen::prelude::*;

type Point = (i32, i32);
fn sub(a: Point, b: Point) -> Point {
    (a.0 - b.0, a.1 - b.1)
}
fn dot(a: Point, b: Point) -> f64 {
    f64::from(a.0) * f64::from(b.0) + f64::from(a.1) * f64::from(b.1)
}
fn midpoint(a: Point, b: Point) -> String {
    format!("{} {}", (a.0 + b.0) as f32 / 2., (a.1 + b.1) as f32 / 2.)
}

// Each run has two endpoints chosen by the largest residual, which biases
// both towards the outside of bends. Refit against all the boundary samples.
fn adjust(points: &[Point], starts: &[usize]) -> Vec<Point> {
    let n = starts.len();
    let point = |p: Point| [p.0 as f64, p.1 as f64];
    let mut lines = Vec::with_capacity(n);
    for (i, &l) in starts.iter().enumerate() {
        let r = starts.get(i + 1).copied().unwrap_or(points.len() - 1);
        let p = point(points[l]);
        let q = point(points[r]);
        let dx = q[0] - p[0];
        let dy = q[1] - p[1];
        let len = dx.hypot(dy).max(1.);
        let (u, v) = (dx / len, dy / len);
        let mut offsets = [0.; 4];
        let mut count = 0.;
        for &b in &points[l..=r] {
            let x = b.0 as f64 - p[0];
            let y = b.1 as f64 - p[1];
            let t = (x * u + y * v) / len;
            let z = y * u - x * v;
            offsets[0] += t;
            offsets[1] += t * t;
            offsets[2] += z;
            offsets[3] += t * z;
            count += 1.;
        }
        let [t, tt, z, tz] = offsets;
        let slope = (count * tz - t * z) / (count * tt - t * t).max(1e-6);
        let a = (z - t * slope) / count;
        lines.push((
            [p[0] - v * a, p[1] + u * a],
            [q[0] - v * (a + slope), q[1] + u * (a + slope)],
        ));
    }
    (0..n)
        .map(|i| {
            let (a, b) = lines[(i + n - 1) % n];
            let (c, d) = lines[i];
            let (u, v) = (b[0] - a[0], b[1] - a[1]);
            let (x, y) = (d[0] - c[0], d[1] - c[1]);
            let det = u * y - v * x;
            let mut p = [(b[0] + c[0]) * 0.5, (b[1] + c[1]) * 0.5];
            if det.abs() > 0.12 * u.hypot(v) * x.hypot(y) {
                let t = ((c[0] - b[0]) * y - (c[1] - b[1]) * x) / det;
                let cross = [b[0] + u * t, b[1] + v * t];
                if (cross[0] - p[0]).hypot(cross[1] - p[1]) < 100. {
                    p = cross
                }
            }
            (
                (p[0] / 5.).round() as i32 * 5,
                (p[1] / 5.).round() as i32 * 5,
            )
        })
        .collect()
}

// Blend only the ends of adjacent segments. Extending the bend halfway
// across a long straight turns the side of a polygon into a bow.
fn draw(vertices: &[Point], out: &mut String) -> Option<()> {
    let n = vertices.len();
    let mut previous = None;

    for i in 0..n {
        let p = vertices[i];
        let a = sub(vertices[(i + n - 1) % n], p);
        let b = sub(vertices[(i + 1) % n], p);
        let (l, r) = (dot(a, a).sqrt(), dot(b, b).sqrt());
        let cosine = -dot(a, b) / (l * r);
        // A long straight connector meeting a polygon is a corner, even
        // when its turn is shallow. Short chords can describe a bend.
        let corner = l.min(r) > 1800. && cosine < 0.9;
        let radius = if !corner && cosine > 0.62 {
            (l.min(r) * 0.5).min(470. / (1. - cosine).sqrt())
        } else {
            0.
        };
        let end = |d: Point, len: f64| -> Point {
            let t = if radius > 0. { radius / len } else { 0. };
            (
                p.0 + (d.0 as f64 * t).round() as i32,
                p.1 + (d.1 as f64 * t).round() as i32,
            )
        };
        let enter = end(a, l);
        let exit = end(b, r);
        let coord = |x: i32| (x as f32 / 10.).round() / 10.;
        let pair = |p: Point| format!("{} {}", coord(p.0), coord(p.1));
        match previous {
            None => write!(out, "M{}", pair(enter)).ok()?,
            Some(v) if v == enter => {}
            Some((x, _)) if x == enter.0 => write!(out, "V{}", coord(enter.1)).ok()?,
            Some((_, y)) if y == enter.1 => write!(out, "H{}", coord(enter.0)).ok()?,
            _ => write!(out, "L{}", pair(enter)).ok()?,
        }
        if radius > 0. {
            write!(out, "Q{} {}", pair(p), pair(exit)).ok()?
        }
        previous = Some(exit);
    }
    out.push('Z');
    Some(())
}

// Split a contour where the chord misses the most. Bound work on sawtooth edges.
fn path(
    points: &[Point],
    epsilon: f64,
    fitted: bool,
    out: &mut String,
    budget: &mut usize,
) -> Option<()> {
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
            vertices.push(l)
        }
    }
    let n = vertices.len();
    if n < 3 && fitted && epsilon > 55. {
        return path(points, 55., fitted, out, budget);
    }
    if n < 3 {
        return Some(());
    }
    if fitted {
        return draw(&adjust(points, &vertices), out);
    }
    let vertices: Vec<_> = vertices.into_iter().map(|i| points[i]).collect();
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
            if !smooth(i - 1) && prev.0 == vertices[i].0 {
                write!(out, "V{y}").ok()?
            } else if !smooth(i - 1) && prev.1 == vertices[i].1 {
                write!(out, "H{x}").ok()?
            } else {
                write!(out, "L{x} {y}").ok()?
            }
        }
    }
    out.push('Z');
    Some(())
}

type Color = [u8; 4];
fn hex(c: Color) -> String {
    format!("#{:02x}{:02x}{:02x}", c[0], c[1], c[2])
}
fn distance(a: Color, b: Color) -> i32 {
    (0..4)
        .map(|k| (i32::from(a[k]) - i32::from(b[k])).pow(2))
        .sum()
}

struct Paint {
    color: Color,
    gradient: Option<Gradient>,
}

struct Gradient {
    // Coordinates are in picture space. A linear gradient uses origin and end;
    // a radial gradient uses centre and a point on the outer circle.
    origin: [f64; 2],
    end: [f64; 2],
    radial: bool,
    stops: Vec<(f64, Color)>,
}
impl Gradient {
    fn write(&self, svg: &mut String, id: usize) -> Option<()> {
        let [x, y] = self.origin;
        let [u, v] = self.end;
        let (kind, coords) = if self.radial {
            (
                "radial",
                format!(r#"cx="{x:.2}" cy="{y:.2}" r="{:.2}""#, u - x),
            )
        } else {
            (
                "linear",
                format!(r#"x1="{x:.2}" y1="{y:.2}" x2="{u:.2}" y2="{v:.2}""#),
            )
        };
        write!(
            svg,
            r#"<{kind}Gradient id="g{id}" gradientUnits="userSpaceOnUse" {coords}>"#
        )
        .ok()?;
        for &(offset, c) in &self.stops {
            write!(
                svg,
                r#"<stop offset="{offset:.4}" stop-color="{}"/>"#,
                hex(c)
            )
            .ok()?;
        }
        write!(svg, "</{kind}Gradient>").ok()
    }
}

fn solve(xx: f64, xy: f64, yy: f64, x: f64, y: f64) -> Option<[f64; 2]> {
    let det = xx * yy - xy * xy;
    (det > 1e-8).then(|| [(x * yy - y * xy) / det, (y * xx - x * xy) / det])
}

fn position(i: usize, w: usize) -> [f64; 2] {
    [(i % w) as f64 + 0.5, (i / w) as f64 + 0.5]
}

// Fit a direction to the most variable colour channel. For circular fills,
// normals to the colour contours should intersect at a common centre.
fn gradient(
    samples: &[usize],
    pixels: &[Color],
    w: usize,
    mean: Color,
    q: usize,
) -> Option<Gradient> {
    if samples.len() < 80 {
        return None;
    }
    let mut variance = [0u64; 3];
    let (mut mx, mut my) = (0., 0.);
    for &i in samples {
        let [x, y] = position(i, w);
        mx += x;
        my += y;
        for k in 0..3 {
            variance[k] += u64::from(pixels[i][k].abs_diff(mean[k])).pow(2)
        }
    }
    let k = (0..3).max_by_key(|&k| variance[k])?;
    if variance[k] < samples.len() as u64 * 16 {
        return None;
    }
    mx /= samples.len() as f64;
    my /= samples.len() as f64;
    let mut plane = [0.; 5];
    let mut normals = [0.; 5];
    for &i in samples {
        let [x, y] = position(i, w);
        let (a, b) = (x - mx, y - my);
        let z = f64::from(pixels[i][k]) - f64::from(mean[k]);
        for (sum, v) in plane.iter_mut().zip([a * a, a * b, b * b, a * z, b * z]) {
            *sum += v
        }
        let r = 3;
        if i % w < r || i % w + r >= w || i < r * w || i + r * w >= pixels.len() {
            continue;
        }
        let value = |j: usize| f64::from(pixels[j][k]);
        let dx = value(i + r) - value(i - r);
        let dy = value(i + r * w) - value(i - r * w);
        if dx.abs().max(dy.abs()) > 32. {
            continue;
        }
        let t = dy * x - dx * y;
        for (sum, v) in normals
            .iter_mut()
            .zip([dy * dy, -dy * dx, dx * dx, t * dy, -t * dx])
        {
            *sum += v
        }
    }
    let mut best = None;
    let mut error = variance.iter().sum::<u64>() as f64 * 0.65;
    for (radial, [xx, xy, yy, x, y]) in [(false, plane), (true, normals)] {
        let Some([mut a, mut b]) = solve(xx, xy, yy, x, y) else {
            continue;
        };
        if !radial {
            let len = a.hypot(b);
            if len < 1e-6 {
                continue;
            }
            a /= len;
            b /= len;
        } else if a.abs() > 2. * w as f64 || b.abs() > 2. * (pixels.len() / w) as f64 {
            continue;
        }
        let project = |i| {
            let [x, y] = position(i, w);
            if radial {
                (x - a).hypot(y - b)
            } else {
                x * a + y * b
            }
        };
        let (mut min, mut max) = (f64::INFINITY, f64::NEG_INFINITY);
        for &i in samples {
            let t = project(i);
            min = min.min(t);
            max = max.max(t)
        }
        let range = max - min;
        if range < 8. {
            continue;
        }
        let mut bins = [[0.; 5]; 64];
        for &i in samples {
            let t = (project(i) - min) / range;
            let bin = &mut bins[((t * 64.) as usize).min(63)];
            bin[0] += 1.;
            bin[1] += t;
            for c in 0..3 {
                bin[2 + c] += f64::from(pixels[i][c])
            }
        }
        let mut stops = Vec::new();
        for [n, t, r, g, b] in bins {
            if n > 0. {
                stops.push((
                    t / n,
                    [
                        (r / n).round() as u8,
                        (g / n).round() as u8,
                        (b / n).round() as u8,
                        255,
                    ],
                ))
            }
        }
        if stops.len() < 5 {
            continue;
        }
        // Remove redundant stops, retaining changes of slope and flat ends.
        let tolerance = [1.1, 2.5, 6.][q];
        let mut keep = vec![stops[0]];
        let mut start = 0;
        while start + 1 < stops.len() {
            let (u, c) = stops[start];
            let mut end = start + 1;
            for j in start + 2..stops.len() {
                let (v, d) = stops[j];
                if stops[start + 1..j].iter().any(|&(t, p)| {
                    (0..3).any(|k| {
                        (f64::from(p[k])
                            - f64::from(c[k])
                            - (f64::from(d[k]) - f64::from(c[k])) * (t - u) / (v - u))
                            .abs()
                            > tolerance
                    })
                }) {
                    break;
                }
                end = j;
            }
            keep.push(stops[end]);
            start = end;
        }
        if keep.len() > [20, 12, 7][q] {
            continue;
        }
        let mut sse = 0.;
        for &i in samples {
            let t = (project(i) - min) / range;
            let j = keep
                .partition_point(|&(u, _)| u < t)
                .clamp(1, keep.len() - 1);
            let (u, c) = keep[j - 1];
            let (v, d) = keep[j];
            let f = ((t - u) / (v - u)).clamp(0., 1.);
            for k in 0..3 {
                sse += (f64::from(pixels[i][k])
                    - f64::from(c[k])
                    - (f64::from(d[k]) - f64::from(c[k])) * f)
                    .powi(2)
            }
        }
        if sse >= error || sse > 100. * samples.len() as f64 {
            continue;
        }
        error = sse;
        let (origin, end) = if radial {
            for (t, _) in &mut keep {
                *t = (min + *t * range) / max
            }
            ([a, b], [a + max, b])
        } else {
            ([min * a, min * b], [max * a, max * b])
        };
        best = Some(Gradient {
            origin,
            end,
            radial,
            stops: keep,
        });
    }
    best
}
// Label coherent regions before choosing paint. A slowly changing colour can
// span the entire gamut without using a separate path for each shade.
fn regions(pixels: &[Color], w: usize, q: usize) -> Option<Vec<Paint>> {
    let n = pixels.len();
    let mut stack = Vec::new();
    let mut samples = Vec::new();
    let mut paints = Vec::new();
    let mut covered = 0;
    let mut visible = 0;
    let mut first = None;
    let mut monochrome = true;
    let mut alpha = 0;
    let mut solid = None;
    for &p in pixels {
        if p[3] < 4 {
            continue;
        }
        if p[3] > alpha {
            alpha = p[3];
            solid = Some(p)
        }
        if p[3] < 48 {
            continue;
        }
        visible += 1;
        let c = first.get_or_insert(p);
        if (0..3).any(|k| p[k].abs_diff(c[k]) > 6) {
            monochrome = false
        }
    }
    if monochrome {
        let color = solid?;
        // Fractional coverage at a stroke boundary is not a second paint.
        // A uniform translucent patch inside a mark, however, must survive.
        // Symmetric curves repeat a value in 2 by 2 pixels, never in 3 by 3.
        let patch = pixels.iter().enumerate().any(|(i, p)| {
            let a = p[3];
            a >= 24
                && a < alpha.saturating_sub(16)
                && i / w > 1
                && i % w > 1
                && (0..9).all(|k| pixels[i - k / 3 * w - k % 3][3] == a)
        });
        if !patch {
            return Some(vec![Paint {
                color,
                gradient: None,
            }]);
        }
    }
    let mut seen = vec![false; n];
    let limit = [32, 20, 12][q];
    let threshold = [36, 64, 121][q];
    let mut flat = 0;
    for start in 0..n {
        if seen[start] || pixels[start][3] < 48 {
            continue;
        }
        stack.push(start);
        seen[start] = true;
        samples.clear();
        let mut size = 0usize;
        let mut sums = [0u64; 4];
        let mut step = 1;
        while let Some(i) = stack.pop() {
            let p = pixels[i];
            size += 1;
            for k in 0..4 {
                sums[k] += u64::from(p[k])
            }
            if size.is_multiple_of(step) {
                samples.push(i);
                if samples.len() == 16384 {
                    for j in 0..8192 {
                        samples[j] = samples[2 * j]
                    }
                    samples.truncate(8192);
                    step *= 2;
                }
            }
            if i > 0 && pixels[i - 1] == p {
                flat += 1
            }
            for j in [
                if i.is_multiple_of(w) { n } else { i - 1 },
                if (i + 1).is_multiple_of(w) { n } else { i + 1 },
                i.wrapping_sub(w),
                i + w,
            ] {
                if j < n && !seen[j] && pixels[j][3] >= 48 && distance(p, pixels[j]) <= threshold {
                    seen[j] = true;
                    stack.push(j)
                }
            }
        }

        if size < (visible / 30000).max(5) {
            continue;
        }
        let color = sums.map(|s| ((s + size as u64 / 2) / size as u64) as u8);
        if paints
            .iter()
            .any(|p: &Paint| distance(p.color, color) < threshold)
        {
            covered += size;
            continue;
        }
        if paints.len() >= limit {
            continue;
        }
        let gradient = gradient(&samples, pixels, w, color, q);
        if gradient.is_none()
            && samples
                .iter()
                .filter(|&&i| distance(color, pixels[i]) > 625)
                .count()
                * 8
                > samples.len()
        {
            continue;
        }
        covered += size;
        paints.push(Paint { color, gradient });
    }
    if paints.is_empty()
        || covered * 100 < visible * 90
        || flat * 4 < visible && !paints.iter().any(|p| p.gradient.is_some())
    {
        return None;
    }
    // The silhouette under the other fills is best drawn in the outline colour.
    let corner = pixels[0];
    paints.sort_by_key(|p| {
        (
            corner[3] == 255 && distance(corner, p.color) > 10,
            p.color[..3].iter().map(|&v| u16::from(v)).sum::<u16>(),
        )
    });
    Some(paints)
}

// A boundary pixel records how much of the pixel is covered. Recover that
// fractional crossing along each grid edge before fitting the outline.
fn crossing(
    i: usize,
    j: usize,
    layer: usize,
    labels: &[u8],
    pixels: &[Color],
    paints: &[Paint],
) -> f64 {
    if j >= labels.len() {
        return 0.;
    }
    let front = paints[labels[i] as usize - 1].color;
    let a = pixels[i];
    let b = pixels[j];
    if labels[j] == 0 {
        return ((f64::from(a[3]) + f64::from(b[3])) / f64::from(front[3]) - 1.).clamp(-0.5, 0.5);
    }
    let back = paints[labels[j] as usize - 1].color;
    if layer == 0 || front[3] != 255 || back[3] != 255 {
        return 0.;
    }
    let mut dot = 0;
    let mut norm = 0;
    for k in 0..3 {
        let d = i32::from(front[k]) - i32::from(back[k]);
        dot += d * (i32::from(a[k]) + i32::from(b[k]) - i32::from(front[k]) - i32::from(back[k]));
        norm += d * d;
    }
    (f64::from(dot) / f64::from(norm.max(1))).clamp(-0.5, 0.5)
}

fn refine(
    points: &[Point],
    w: usize,
    count: usize,
    offset: impl Fn(usize, usize) -> f64,
) -> Vec<Point> {
    let mut result = Vec::with_capacity(points.len());
    let mut last = (0, 0);
    let n = points.len() - 1;
    for step in 0..=n {
        let i = (step + n - 1) % n;
        let p = points[i];
        let (dx, dy) = sub(points[i + 1], p);
        let x = p.0 + dx.min(0) + (-dy).min(0);
        let y = p.1 + dy.min(0) + dx.min(0);
        let index = y as usize * w + x as usize;
        let neighbor = if x + dy < 0 || x + dy >= w as i32 || y - dx < 0 {
            count
        } else {
            (y - dx) as usize * w + (x + dy) as usize
        };
        let delta = (offset(index, neighbor) * 100.).round() as i32;
        let shift = (dy * delta, -dx * delta);
        if step > 0 {
            result.push((
                100 * p.0 + (shift.0 + last.0) / 2,
                100 * p.1 + (shift.1 + last.1) / 2,
            ));
        }
        last = shift;
    }
    result.push(result[0]);
    result
}

// At one pixel wide even a perfect ring can disconnect on the thresholded
// grid. Fit concentric strokes from the coverage integral instead. Verify
// every band against the observed coverage before accepting the model.
fn rings(pixels: &[Color], w: usize, color: Color) -> Option<String> {
    let h = pixels.len() / w;
    let (mut x, mut y, mut mass) = (0., 0., 0.);
    let mut fractional = 0;
    for (i, p) in pixels.iter().enumerate() {
        if p[3] == 0 {
            continue;
        }
        let [u, v] = position(i, w);
        let a = f64::from(p[3]) / f64::from(color[3]);
        x += a * u;
        y += a * v;
        mass += a;
        if a < 1. {
            fractional += 1
        }
    }
    if fractional < 24 || mass < 24. {
        return None;
    }
    x /= mass;
    y /= mass;
    let radius = |i| {
        let [u, v] = position(i, w);
        (u - x).hypot(v - y)
    };
    let mut bins = vec![(0., 0.); 2 * (w + h) + 1];
    for (i, p) in pixels.iter().enumerate() {
        if p[3] == 0 {
            continue;
        }
        let r = radius(i);
        let a = f64::from(p[3]) / f64::from(color[3]);
        let bin = &mut bins[(2. * r) as usize];
        bin.0 += a;
        bin.1 += a * r;
    }
    let mut bands = Vec::new();
    for bin in bins.split(|b| b.0 == 0.).filter(|b| !b.is_empty()) {
        let sum = bin.iter().map(|p| p.0).sum::<f64>();
        let r = bin.iter().map(|p| p.1).sum::<f64>() / sum;
        let width = sum / (std::f64::consts::TAU * r);
        if r < 6. || !(0.5..=8.).contains(&width) || bands.len() >= 64 {
            return None;
        }
        bands.push((r, width));
    }
    let mut error = 0.;
    // Renderers smooth an edge with a handful of samples, which adds up along
    // a ring but evens out in every stretch of four pixels. A gap does not.
    let mut arcs: Vec<Vec<(f64, f64)>> = bands
        .iter()
        .map(|&(r, _)| vec![(0., 0.); (std::f64::consts::TAU * r / 4.) as usize])
        .collect();
    for (i, p) in pixels.iter().enumerate() {
        let r = radius(i);
        let j = bands.partition_point(|&(center, width)| center + width / 2. + 0.5 < r);
        let found = f64::from(p[3]) / f64::from(color[3]);
        let mut coverage = 0.;
        if let Some(&(center, width)) = bands.get(j) {
            coverage = (0.5 + width / 2. - (center - r).abs()).clamp(0., 1.);
            if coverage > 0. || found > 0. {
                let [u, v] = position(i, w);
                let turn = (v - y).atan2(u - x) / std::f64::consts::TAU + 0.5;
                let part = &mut arcs[j];
                let at = ((turn * part.len() as f64) as usize).min(part.len() - 1);
                part[at].0 += coverage;
                part[at].1 += found;
            }
        }
        error += (coverage - found).powi(2);
        if error > mass * 0.05 {
            return None;
        }
    }
    if arcs
        .iter()
        .flatten()
        .any(|&(model, found)| (model - found).abs() > 0.4 * model)
    {
        return None;
    }
    let mut svg = root(w, h);
    write!(
        svg,
        r#"<g fill="none" stroke="{}" stroke-opacity="{:.3}">"#,
        hex(color),
        f64::from(color[3]) / 255.
    )
    .ok()?;
    for (r, width) in bands {
        write!(
            svg,
            r#"<circle cx="{x:.2}" cy="{y:.2}" r="{r:.2}" stroke-width="{width:.2}"/>"#
        )
        .ok()?;
    }
    svg.push_str("</g></svg>");
    Some(svg)
}

fn root(w: usize, h: usize) -> String {
    format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">"#
    )
}

// Store the outgoing edges as four bits at each vertex. At a diagonal
// contact follow the later scanline first, preserving the palette tracer's
// winding and starting vertex. Only the current contour needs a point list.
fn contours(
    w: usize,
    n: usize,
    max_vertices: usize,
    inside: impl Fn(usize) -> bool,
    mut emit: impl FnMut(&[Point]) -> Option<()>,
) -> Option<()> {
    let h = n / w;
    let stride = h + 1;
    let mut edges = vec![0u8; (w + 1) * stride];
    let mut vertices = 0;
    for i in 0..n {
        if !inside(i) {
            continue;
        }
        let (x, y) = (i % w, i / w);
        let p = x * stride + y;
        let mut edge = |j: usize, bit| {
            vertices += usize::from(edges[j] == 0);
            edges[j] |= bit;
        };
        if y == 0 || !inside(i - w) {
            edge(p, 1)
        }
        if x + 1 == w || !inside(i + 1) {
            edge(p + stride, 2)
        }
        if y + 1 == h || !inside(i + w) {
            edge(p + stride + 1, 4)
        }
        if x == 0 || !inside(i - 1) {
            edge(p + 1, 8)
        }
        if vertices > max_vertices {
            return None;
        }
    }
    let mut points = Vec::new();
    for start in 0..edges.len() {
        while edges[start] != 0 {
            points.clear();
            let mut i = start;
            loop {
                points.push(((i / stride) as i32, (i % stride) as i32));
                let dir = edges[i].trailing_zeros();
                edges[i] &= edges[i] - 1;
                i = match dir {
                    0 => i + stride,
                    1 => i + 1,
                    2 => i - stride,
                    3 => i - 1,
                    _ => return None,
                };
                if i == start {
                    break;
                }
            }
            points.push(points[0]);
            emit(&points)?;
        }
    }
    Some(())
}
// In a shaded diagram the grid can have more distinct colours than
// the surfaces. Estimate the paper under the ink at a coarser scale,
// then follow high-contrast strokes at full resolution.
fn diagram(pixels: &[Color], w: usize, q: usize) -> Option<String> {
    let n = pixels.len();
    let h = n / w;
    if n > 3_000_000 || w < 64 || h < 64 {
        return None;
    }
    let mut left = w;
    let mut right = 0;
    let mut top = h;
    let mut bottom = 0;
    let mut opaque = 0;
    for (i, c) in pixels.iter().enumerate() {
        if c[3] >= 128 {
            left = left.min(i % w);
            right = right.max(i % w + 1);
            top = top.min(i / w);
            bottom = bottom.max(i / w + 1);
            opaque += 1
        }
    }
    if opaque < n / 2 || opaque != (right - left) * (bottom - top) {
        return None;
    }
    let bright = |c: Color| (u32::from(c[0]) + 2 * u32::from(c[1]) + u32::from(c[2])) / 4;
    if pixels.iter().filter(|&&c| bright(c) > 248).count() < n / 4 {
        return None;
    }
    let side = [4, 4, 6][q];
    let cols = w.div_ceil(side);
    let rows = h.div_ceil(side);
    let mut paper = vec![[0, 0, 0, 255]; cols * rows];
    let mut darkest = vec![[255; 4]; paper.len()];
    let block = |i: usize| i / w / side * cols + i % w / side;
    for (i, &p) in pixels.iter().enumerate() {
        let j = block(i);
        let p = if p[3] < 128 { [255; 4] } else { p };
        if bright(p) > bright(paper[j]) {
            paper[j] = p
        }
        if bright(p) < bright(darkest[j]) {
            darkest[j] = p
        }
    }
    // Reject photographs, dense text and pictures with dark solid regions.
    let ink_group = |p: Color| {
        if p[0].abs_diff(p[2]) < 62 {
            0
        } else if p[0] > p[2] {
            1
        } else {
            2
        }
    };
    let mut ink = [[0u64; 4]; 3];
    let mut dark = 0;
    for (&a, b) in paper.iter().zip(darkest) {
        if bright(a) < 140 {
            dark += 1
        }
        if bright(b) + 68 < bright(a) {
            let i = ink_group(b);
            for k in 0..3 {
                ink[i][k] += u64::from(b[k])
            }
            ink[i][3] += 1;
        }
    }
    if dark > paper.len() / 60 || ink[0][3] < (paper.len() / 12) as u64 {
        return None;
    }
    if paper.iter().filter(|&&c| bright(c) < 234).count() < paper.len() / 5 {
        return None;
    }
    let bg = paper_fills(&paper, cols, q)?;
    let mut svg = root(w, h);
    write!(svg,r#"<clipPath id="sheet"><rect x="{left}" y="{top}" width="{}" height="{}"/></clipPath><g clip-path="url(#sheet)">"#,right-left,bottom-top).ok()?;

    write!(svg, r#"<g transform="scale({side})">{}</g>"#, bg).ok()?;
    let mut masks = ink.map(|_| vec![0u8; n]);
    let inks = ink.map(|sum| {
        let mut p = [255; 4];
        for k in 0..3 {
            p[k] = (sum[k] / sum[3].max(1)) as u8
        }
        p
    });
    const INK: u8 = 70;
    let mut strokes = 0;
    for (i, &p) in pixels.iter().enumerate() {
        let back = paper[block(i)];
        if p[3] < 128 || bright(p) + 12 >= bright(back) {
            continue;
        }
        let group = ink_group(p);
        let k = if ink[group][3] > 5 && distance(p, inks[group]) < distance(p, inks[0]) {
            group
        } else {
            0
        };
        let amount = bright(back) - bright(p);
        let span = bright(back).saturating_sub(bright(inks[k])).max(60);
        masks[k][i] = (amount * 255 / span).min(255) as u8;
        if masks[k][i] > INK {
            strokes += 1
        }
    }
    if strokes < n / 28 || strokes > n / 4 {
        return None;
    }
    let mut budget = 10_000_000;
    for (mask, color) in masks.iter_mut().zip(inks) {
        if !mask.iter().any(|&a| a > INK) {
            continue;
        }
        // Join diagonal samples along the better-covered side of a
        // saddle. Otherwise a one-pixel grid becomes a series of gaps.
        for y in 0..h - 1 {
            for x in 0..w - 1 {
                let i = y * w + x;
                let [a, b, c, d] = [i, i + 1, i + w, i + w + 1];
                let (u, v) = match [a, b, c, d].map(|j| mask[j] > INK) {
                    [true, false, false, true] => (b, c),
                    [false, true, true, false] => (a, d),
                    _ => continue,
                };
                let j = if mask[u] > mask[v] { u } else { v };
                mask[j] = INK + 1;
            }
        }
        let mut d = String::new();
        contours(
            w,
            n,
            320000,
            |i| mask[i] > INK,
            |points| {
                let border = refine(points, w, n, |i, j| {
                    let other = mask.get(j).copied().unwrap_or(0);
                    ((f64::from(mask[i]) + f64::from(other)) / 255. - 1.).clamp(-0.25, 0.45)
                });
                // A tighter chord tolerance follows the pixel grid. At highest detail,
                // spend the extra bytes on the underlying colours instead.
                path(
                    &border,
                    if q == 2 { 118. } else { 92. },
                    true,
                    &mut d,
                    &mut budget,
                )?;
                (d.len() < 800000).then_some(())
            },
        )?;
        write!(
            svg,
            r#"<path fill="{}" fill-rule="evenodd" d="{d}"/>"#,
            hex(color)
        )
        .ok()?;
    }
    svg.push_str("</g></svg>");
    Some(svg)
}
fn valid(data: &[u8], w: usize) -> bool {
    (1..=16383).contains(&w)
        && !data.is_empty()
        && data.len() <= 4 * crate::MAX_PIXELS as usize
        && data.len().is_multiple_of(4 * w)
        && data.len() / 4 / w <= 16383
}

// Check the actual rasterized drawing, including all tracing fallbacks.
// An edge can move by a few pixels and antialiasing can mix adjacent colours.
// A missing stroke or a new hue must not disappear into a page-wide average.
#[wasm_bindgen]
pub fn keeps_marks(source: &[u8], rendered: &[u8], w: usize) -> bool {
    if !valid(source, w) || source.len() != rendered.len() {
        return false;
    }
    let original = source.as_chunks::<4>().0;
    let traced = rendered.as_chunks::<4>().0;
    let h = original.len() / w;
    let channels = |[r, g, b, a]: Color| {
        let [r, g, b] = [r, g, b].map(|c| (i32::from(c) * i32::from(a) + 127) / 255);
        [r, g, b, i32::from(a), r - g, g - b, b - r]
    };
    // Allow antialiasing near a contour, much less on a blank fill.
    const RADIUS: usize = 3;
    const FLAT: i32 = 32;
    for (i, &pixel) in original.iter().enumerate() {
        if pixel == traced[i] {
            continue;
        }
        let src = channels(pixel);
        let dst = channels(traced[i]);
        if (0..7).all(|k| (src[k] - dst[k]).abs() <= FLAT) {
            continue;
        }
        let (x, y) = (i % w, i / w);
        let mut low = dst;
        let mut high = dst;
        for row in y.saturating_sub(RADIUS)..=(y + RADIUS).min(h - 1) {
            for col in x.saturating_sub(RADIUS)..=(x + RADIUS).min(w - 1) {
                let c = channels(traced[row * w + col]);
                for k in 0..7 {
                    low[k] = low[k].min(c[k]);
                    high[k] = high[k].max(c[k]);
                }
            }
        }
        // A quantized gradient can become one flat shade. Apply the
        // tighter limit when a distinct edge disappeared into that fill.
        let lost_edge = low == high
            && (y.saturating_sub(1)..=(y + 1).min(h - 1)).any(|row| {
                (x.saturating_sub(1)..=(x + 1).min(w - 1)).any(|col| {
                    let neighbor = channels(original[row * w + col]);
                    (0..7).any(|k| (src[k] - neighbor[k]).abs() > 48)
                })
            });
        let tolerance = if lost_edge { FLAT } else { 80 };
        if (0..7).any(|k| src[k] < low[k] - tolerance || src[k] > high[k] + tolerance) {
            return false;
        }
    }
    true
}

#[wasm_bindgen]
pub fn trace(data: &[u8], w: usize, quality: usize) -> Option<String> {
    if quality > 2 || !valid(data, w) {
        return None;
    }
    let pixels = data.as_chunks::<4>().0;
    let paints = regions(pixels, w, quality);
    if paints.is_none()
        && let Some(svg) = diagram(pixels, w, quality)
    {
        return Some(svg);
    }
    if let Some(paints) = paints {
        if paints.len() == 1
            && paints[0].gradient.is_none()
            && let Some(svg) = rings(pixels, w, paints[0].color)
        {
            return Some(svg);
        }
        if let Some(body) = render(pixels, w, quality, &paints, true, pixels.len()) {
            return Some(root(w, pixels.len() / w) + &body + "</svg>");
        }
    }
    // Complex shading may not support a reliable fit. Keep the existing
    // palette tracer and its acceptance limits for these pictures.
    let palette = palette(pixels, quality)?;
    let body = render(pixels, w, quality, &palette, false, pixels.len())?;
    Some(root(w, pixels.len() / w) + &body + "</svg>")
}
fn paper_fills(pixels: &[Color], w: usize, q: usize) -> Option<String> {
    let mut hist = BTreeMap::new();
    for &c in pixels {
        *hist.entry(c).or_insert(0u64) += 1
    }
    let mut palette = vec![[255; 4]];
    while palette.len() < [24, 15, 9][q] {
        let score = |c: Color, count: u64| {
            palette
                .iter()
                .map(|&p| distance(p, c) as u64)
                .min()
                .unwrap_or(0)
                * count.isqrt()
        };
        let (&c, &count) = hist.iter().max_by_key(|&(&c, &count)| score(c, count))?;
        if score(c, count) < 500 {
            break;
        }
        palette.push(c)
    }
    let paints: Vec<_> = palette
        .into_iter()
        .map(|color| Paint {
            color,
            gradient: None,
        })
        .collect();
    render(pixels, w, q, &paints, true, 180000)
}
fn palette(pixels: &[Color], quality: usize) -> Option<Vec<Paint>> {
    let (limit, step) = [(32, 8u8), (16, 16), (8, 32)][quality];
    let data = pixels.as_flattened();
    let mut hist = BTreeMap::new();
    let mut visible = 0;
    let mut flat = 0;
    for (i, p) in data
        .chunks_exact(4)
        .enumerate()
        .step_by((pixels.len() / 100000).max(1))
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
    Some(
        palette
            .into_iter()
            .map(|color| Paint {
                color,
                gradient: None,
            })
            .collect(),
    )
}
fn render(
    pixels: &[Color],
    w: usize,
    quality: usize,
    paints: &[Paint],
    fitted: bool,
    max_bytes: usize,
) -> Option<String> {
    let epsilon = [0.85, 1.15, 1.65][quality];
    let palette: Vec<_> = paints.iter().map(|p| p.color).collect();
    let mut labels = Vec::with_capacity(pixels.len());
    let mut error = 0u64;
    for p in pixels {
        if p[3] < if fitted { 24 } else { 96 } {
            labels.push(0);
            continue;
        }
        let mut best = i32::MAX;
        let mut index = 0;
        for (i, c) in palette.iter().enumerate() {
            let d = distance(*p, *c);
            if d < best {
                best = d;
                index = i + 1;
                if d == 0 {
                    break;
                }
            }
        }
        if fitted && p[3] < palette[index - 1][3] / 2 {
            index = 0
        }
        labels.push(index as u8);
        error += best as u64;
    }
    if !fitted && error > 2400 * labels.len() as u64 {
        return None;
    }
    let mut svg = String::new();
    let mut budget = 12_000_000;
    for (index, &[r, g, b, a]) in palette.iter().enumerate() {
        let inside = |i: usize| {
            let rank = labels[i] as usize;
            rank == index + 1 || rank > index + 1 && palette[rank - 1][3] == 255
        };
        let mut d = String::new();
        contours(w, labels.len(), 150000, inside, |points| {
            if fitted {
                let refined = refine(points, w, pixels.len(), |i, j| {
                    crossing(i, j, index, &labels, pixels, paints)
                });
                path(
                    &refined,
                    100. * if points.len() < 16 {
                        0.55
                    } else {
                        [0.87, 1.12, 1.65][quality]
                    },
                    true,
                    &mut d,
                    &mut budget,
                )?;
            } else {
                path(
                    points,
                    if points.len() < 16 { 0.6 } else { epsilon },
                    false,
                    &mut d,
                    &mut budget,
                )?;
            }
            Some(())
        })?;
        if !d.is_empty() {
            if let Some(g) = &paints[index].gradient {
                g.write(&mut svg, index)?;
                write!(svg, r#"<path fill="url(#g{index})""#).ok()?
            } else {
                write!(svg, "<path fill=\"#{r:02x}{g:02x}{b:02x}\"").ok()?;
            }
            if a != 255 {
                write!(svg, " fill-opacity=\"{:.3}\"", a as f32 / 255.).ok()?
            }
            write!(svg, " fill-rule=\"evenodd\" d=\"{d}\"/>").ok()?;
        }
        if svg.len() > max_bytes.clamp(4096, 1_000_000) {
            return None;
        }
    }
    if !svg.contains("<path") {
        return None;
    }
    Some(svg)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn small_mark_cannot_be_lost_or_change_hue() {
        let mut page = vec![255; 4 * 256 * 256];
        let mut copy = page.clone();
        page[1024..1028].copy_from_slice(&[190, 190, 190, 255]);
        assert!(!keeps_marks(&page, &copy, 256));
        copy[1024..1028].copy_from_slice(&[190, 190, 190, 255]);
        assert!(keeps_marks(&page, &copy, 256));
        page[1024..1028].copy_from_slice(&[255, 0, 0, 255]);
        copy[1024..1028].copy_from_slice(&[0, 0, 255, 255]);
        assert!(!keeps_marks(&page, &copy, 256));
        assert!(!keeps_marks(&page, &copy, 0));
        assert!(!keeps_marks(&page, &copy[4..], 256));
    }

    #[test]
    fn diagonal_gradient_is_one_fill_in_every_setting() {
        let mut ramp = Vec::new();
        for y in 0..96u8 {
            for x in 0..96u8 {
                ramp.extend([x + y, 230 - x - y, 70, 255]);
            }
        }
        for q in 0..3 {
            let svg = trace(&ramp, 96, q).unwrap();
            assert_eq!(svg.matches("<path").count(), 1);
            assert_eq!(svg.matches("<linearGradient").count(), 1);
            assert!(!svg.contains("NaN"));
        }
    }

    #[test]
    fn diagonally_touching_squares_keep_both_outlines() {
        let mut edges = Vec::new();
        contours(
            2,
            4,
            7,
            |i| i == 0 || i == 3,
            |points| {
                assert_eq!(points.first(), points.last());
                edges.extend(points.windows(2).map(|p| (p[0], p[1])));
                Some(())
            },
        )
        .unwrap();
        assert_eq!(edges.len(), 8);
        assert!(edges.contains(&((0, 0), (1, 0))));
        assert!(edges.contains(&((2, 2), (1, 2))));
    }

    #[test]
    fn a_thin_stroke_survives_simplification() {
        let mut stroke = vec![0; 128 * 12 * 4];
        for p in stroke.chunks_exact_mut(4).skip(128 * 5 + 4).take(120) {
            p.copy_from_slice(&[10, 20, 30, 128]);
        }
        for q in 0..3 {
            let svg = trace(&stroke, 128, q).unwrap();
            assert!(svg.contains("#0a141e"));
            assert!(svg.contains("fill-opacity=\"0.502\""));
            assert!(svg.contains("H124") && svg.contains("V6"));
        }
    }

    // A symmetric curve repeats the same partial coverage in neighbouring pixels.
    #[test]
    fn thin_rings_are_circles_wherever_their_edges_fall() {
        for (radius, width) in [(74f64, 1.), (60.5, 1.), (40., 1.5), (33.3, 2.), (80., 3.)] {
            let mut ring = vec![0u8; 192 * 192 * 4];
            for (i, p) in ring.chunks_exact_mut(4).enumerate() {
                let r = ((i % 192) as f64 - 95.5).hypot((i / 192) as f64 - 95.5);
                let cover: f64 = 0.5 + width / 2. - (r - radius).abs();
                p[3] = (cover.clamp(0., 1.) * 255.) as u8;
            }
            let svg = trace(&ring, 192, 1).unwrap();
            assert_eq!(svg.matches("<circle").count(), 1, "{radius} {width}");
        }
    }

    #[test]
    fn coarse_edges_are_still_a_ring_but_a_gap_or_an_ellipse_is_not() {
        let draw = |stretch: f64, gap: f64| {
            let mut ring = vec![0u8; 192 * 192 * 4];
            for (i, p) in ring.chunks_exact_mut(4).enumerate() {
                let hits = (0..4).filter(|s| {
                    let x = (i % 192) as f64 + (2 * (s % 2) + 1) as f64 / 4. - 96.;
                    let y = (i / 192) as f64 + (2 * (s / 2) + 1) as f64 / 4. - 96.;
                    let r = x.hypot(y * stretch);
                    (73.5..74.5).contains(&r) && y.abs() >= gap / 2.
                });
                p[3] = (hits.count() * 255 / 4) as u8;
            }
            trace(&ring, 192, 1).is_some_and(|svg| svg.contains("<circle"))
        };
        assert!(draw(1., 0.));
        assert!(!draw(1., 5.));
        assert!(!draw(1.04, 0.));
    }

    #[test]
    fn translucent_fill_is_not_an_antialiased_edge() {
        let mut ink = vec![0u8; 32 * 32 * 4];
        for (i, p) in ink.chunks_exact_mut(4).enumerate() {
            p[3] = if i % 32 < 16 { 128 } else { 255 }
        }
        let svg = trace(&ink, 32, 1).unwrap();
        assert!(svg.contains("fill-opacity=\"0.502\""));
        assert_eq!(svg.matches("<path").count(), 2);
    }

    #[test]
    fn incorrect_dimensions_and_noise_are_refused() {
        assert!(trace(&[255; 4], 0, 0).is_none());
        assert!(trace(&[255; 5], 1, 1).is_none());
        assert!(trace(&[255; 4], 1, 3).is_none());
        let mut state = 1u32;
        let mut noise = Vec::new();
        for _ in 0..128 * 128 {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            noise.extend((state | 0xff000000).to_le_bytes());
        }
        for q in 0..3 {
            assert!(trace(&noise, 128, q).is_none())
        }
    }
}
