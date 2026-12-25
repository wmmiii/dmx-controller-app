use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Milliseconds since the Unix epoch, the time base every render entry point
/// takes. Only a system clock set before 1970 can fail, which yields 0 rather
/// than taking down a render loop.
#[must_use]
#[allow(clippy::cast_possible_truncation)]
pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since_epoch| since_epoch.as_millis() as u64)
}

/// Advances `frame_start`, the scheduled start of the current frame, to the next
/// frame and sleeps until then.
///
/// Counting from the scheduled start keeps late wake-ups from adding up. A frame
/// that overran restarts the schedule instead of rushing later frames to catch up.
///
/// `tokio::time::sleep` can be delayed 100ms+ on Windows when the tokio scheduler
/// is busy with Tauri/WebView work. `block_in_place` runs the sleep on an OS thread,
/// bypassing the tokio scheduler entirely for precise frame timing.
pub(crate) fn sleep_until_next_frame(frame_start: &mut Instant, frame_duration: Duration) {
    // Windows sleeps overshoot in practice, so spin through the last stretch.
    // Elsewhere that costs up to 13% of a core per output to trim ~0.5ms of jitter.
    const SPIN_BUDGET: Duration = Duration::from_millis(if cfg!(windows) { 3 } else { 0 });

    let now = Instant::now();
    *frame_start = (*frame_start + frame_duration).max(now);
    let remaining = *frame_start - now;
    if remaining.is_zero() {
        return;
    }

    tokio::task::block_in_place(|| {
        std::thread::sleep(remaining.saturating_sub(SPIN_BUDGET));
        while Instant::now() < *frame_start {
            std::hint::spin_loop();
        }
    });
}

/// Takes a lock, recovering the guard if a previous holder panicked.
///
/// Every mutex in this crate guards state that stays usable after a panic
/// elsewhere — device handles, cached connections — so propagating poison
/// would stop output for a fault that has already passed.
pub(crate) fn lock_or_recover<'a, T>(mutex: &'a Mutex<T>, guarded: &str) -> MutexGuard<'a, T> {
    mutex.lock().unwrap_or_else(|e| {
        log::error!("{guarded} lock poisoned, recovering");
        e.into_inner()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_overrun_frame_restarts_the_schedule() {
        let before = Instant::now();
        let mut frame_start = before.checked_sub(Duration::from_secs(1)).unwrap();

        sleep_until_next_frame(&mut frame_start, Duration::from_millis(20));

        assert!(frame_start >= before);
    }
}
