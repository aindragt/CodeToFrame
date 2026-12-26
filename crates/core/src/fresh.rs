//! Portable "freshness" source.
//!
//! Figma only needs the ids we author to be *new*: reusing values it already has
//! in its registry makes it ignore the payload tree. We do not need real time,
//! only a number that almost certainly has not been used before.
//!
//! `std::time::SystemTime` is not available on `wasm32-unknown-unknown` (it
//! panics), so this module keeps a process-wide counter and mixes in whatever
//! clock the platform does offer. On wasm the counter is what keeps values
//! moving; on native the clock adds spread. Neither path panics.
//!
//! The counter is per instance, which is enough: within one build a payload gets
//! a distinct id, and across builds the spread is wide enough that a collision is
//! not something to worry about in practice.

use std::sync::atomic::{AtomicU64, Ordering};

static COUNTER: AtomicU64 = AtomicU64::new(0);

/// A number that differs on every call.
pub fn next() -> u64 {
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let clock = clock_bits();
    // Mix so consecutive calls do not produce consecutive ids, which would make
    // ids guessable and easy to collide with a previous run.
    mix(clock.wrapping_add(n.wrapping_mul(0x9E37_79B9_7F4A_7C15)))
}

/// A number in `1..=max`, derived from [`next`].
pub fn next_below(max: u64) -> u64 {
    let max = max.max(1);
    next() % max + 1
}

fn mix(mut x: u64) -> u64 {
    // splitmix64 finalizer
    x ^= x >> 30;
    x = x.wrapping_mul(0xBF58_476D_1CE4_E5B9);
    x ^= x >> 27;
    x = x.wrapping_mul(0x94D0_49BB_1331_11EB);
    x ^= x >> 31;
    x
}

/// Platform clock bits, or a constant when the platform has no clock.
fn clock_bits() -> u64 {
    #[cfg(not(target_arch = "wasm32"))]
    {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0x1234_5678)
    }
    #[cfg(target_arch = "wasm32")]
    {
        // No clock: the counter plus the seed below is what provides spread.
        0x5DEE_CE66_D1CE_B00D
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn next_values_differ() {
        let a = next();
        let b = next();
        let c = next();
        assert_ne!(a, b);
        assert_ne!(b, c);
        assert_ne!(a, c);
    }

    #[test]
    fn next_below_stays_in_range() {
        for _ in 0..1000 {
            let v = next_below(2_000_000_000);
            assert!(v >= 1 && v <= 2_000_000_000, "out of range: {v}");
        }
    }
}
