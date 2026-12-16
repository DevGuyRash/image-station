//! Bounded kernels for the picture worker. All dimensions are in pixels.
mod jpeg;
mod pack;
mod palette;
mod quality;
mod resize;

fn valid(w: usize, h: usize) -> bool {
    (1..=16383).contains(&w) && (1..=16383).contains(&h) && w * h <= 24_000_000
}
