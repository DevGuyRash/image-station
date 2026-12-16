//! Bounded kernels for the picture worker. All dimensions are in pixels.
mod jpeg;
mod pack;
mod palette;
mod quality;
mod resize;

/// Only a backstop against absurd sizes. The limit people meet is in `src/engine/protocol.ts`, and it is lower.
const MAX_PIXELS: usize = 32_000_000;

fn valid(w: usize, h: usize) -> bool {
    (1..=16383).contains(&w) && (1..=16383).contains(&h) && w * h <= MAX_PIXELS
}
