use std::collections::{HashMap, VecDeque};
use std::time::Duration;

use reqwest::header::HeaderMap;
use tokio::sync::Mutex;
use tokio::time::Instant;

#[derive(Debug, Default)]
struct BucketState {
    blocked_until: Option<Instant>,
    last_request_at: Option<Instant>,
}

#[derive(Debug, Default)]
struct LimiterInner {
    buckets: HashMap<String, BucketState>,
    window_timestamps: VecDeque<Instant>,
    dynamic_window_secs: Option<u64>,
    dynamic_max_requests: Option<usize>,
}

/// Shared rate-limit coordinator for official Riot Web API routes.
/// Honors HTTP 429 `Retry-After` headers and enforces conservative global, bucket, and 120s sliding-window pacing.
#[derive(Debug)]
pub struct RiotRateLimiter {
    inner: Mutex<LimiterInner>,
    min_spacing: Duration,
    window: Duration,
    max_requests: usize,
}

impl Default for RiotRateLimiter {
    fn default() -> Self {
        Self::with_default_pacing()
    }
}

impl RiotRateLimiter {
    pub fn new(min_spacing: Duration) -> Self {
        Self::new_with_window(min_spacing, Duration::from_secs(120), 95)
    }

    pub fn new_with_window(min_spacing: Duration, window: Duration, max_requests: usize) -> Self {
        Self {
            inner: Mutex::new(LimiterInner::default()),
            min_spacing,
            window,
            max_requests,
        }
    }

    pub fn with_default_pacing() -> Self {
        Self::new(Duration::from_millis(65))
    }

    /// Waits for any active cooldown, minimum spacing, or sliding-window cap on global and bucket limits.
    pub async fn acquire(&self, bucket: &str) {
        loop {
            let wait_duration = {
                let mut state = self.inner.lock().await;
                let now = Instant::now();
                let effective_window = state
                    .dynamic_window_secs
                    .map(Duration::from_secs)
                    .unwrap_or(self.window);
                let effective_max = state.dynamic_max_requests.unwrap_or(self.max_requests);
                while state
                    .window_timestamps
                    .front()
                    .is_some_and(|t| now.saturating_duration_since(*t) >= effective_window)
                {
                    state.window_timestamps.pop_front();
                }
                let window_wait =
                    if effective_max > 0 && state.window_timestamps.len() >= effective_max {
                        state.window_timestamps.front().and_then(|oldest| {
                            (*oldest + effective_window).checked_duration_since(now)
                        })
                    } else {
                        None
                    };

                let global_state = state.buckets.get("global");
                let global_wait = global_state
                    .and_then(|s| s.blocked_until)
                    .and_then(|until| until.checked_duration_since(now));
                let global_spacing = global_state
                    .and_then(|s| s.last_request_at)
                    .map(|last| last + self.min_spacing)
                    .and_then(|until| until.checked_duration_since(now));

                let bucket_wait = state
                    .buckets
                    .get(bucket)
                    .and_then(|s| s.blocked_until)
                    .and_then(|until| until.checked_duration_since(now));
                let spacing_wait = state
                    .buckets
                    .get(bucket)
                    .and_then(|s| s.last_request_at)
                    .map(|last| last + self.min_spacing)
                    .and_then(|until| until.checked_duration_since(now));

                let next_wait = [
                    global_wait,
                    global_spacing,
                    bucket_wait,
                    spacing_wait,
                    window_wait,
                ]
                .into_iter()
                .flatten()
                .max();

                if next_wait.is_none() {
                    state
                        .buckets
                        .entry(bucket.to_string())
                        .or_default()
                        .last_request_at = Some(now);
                    state
                        .buckets
                        .entry("global".to_string())
                        .or_default()
                        .last_request_at = Some(now);
                    state.window_timestamps.push_back(now);
                    None
                } else {
                    next_wait
                }
            };

            match wait_duration {
                Some(dur) if !dur.is_zero() => tokio::time::sleep(dur).await,
                _ => return,
            }
        }
    }

    /// Records a 429 backoff window for both the endpoint bucket and optional global limit.
    pub async fn record_rate_limit(&self, bucket: &str, retry_after_secs: u64, is_app_limit: bool) {
        let clamped = retry_after_secs.clamp(1, 120);
        let until = Instant::now() + Duration::from_secs(clamped);
        let mut state = self.inner.lock().await;
        let entry = state.buckets.entry(bucket.to_string()).or_default();
        entry.blocked_until = Some(until);
        if is_app_limit {
            let global = state.buckets.entry("global".to_string()).or_default();
            global.blocked_until = Some(until);
        }
    }

    /// Reads Riot `X-App-Rate-Limit` / `X-App-Rate-Limit-Count` headers to proactively pace near caps
    /// and adapt sliding-window bounds when running on a Production API key.
    pub async fn observe_headers(&self, bucket: &str, headers: &HeaderMap) {
        if let Some((win_secs, cap)) = parse_largest_app_limit(headers) {
            let mut state = self.inner.lock().await;
            state.dynamic_window_secs = Some(win_secs);
            // Leave a 5% safety margin under Riot's advertised cap
            state.dynamic_max_requests = Some(((cap as f64) * 0.95).floor().max(1.0) as usize);
        }
        if let Some(window_secs) =
            near_rate_cap_window(headers, "x-app-rate-limit", "x-app-rate-limit-count")
        {
            let cooldown = proportional_backoff_duration(window_secs, true);
            let until = Instant::now() + cooldown;
            let mut state = self.inner.lock().await;
            let global = state.buckets.entry("global".to_string()).or_default();
            if global.blocked_until.is_none_or(|prev| prev < until) {
                global.blocked_until = Some(until);
            }
        } else if let Some(window_secs) =
            near_rate_cap_window(headers, "x-method-rate-limit", "x-method-rate-limit-count")
        {
            let cooldown = proportional_backoff_duration(window_secs, false);
            let until = Instant::now() + cooldown;
            let mut state = self.inner.lock().await;
            let entry = state.buckets.entry(bucket.to_string()).or_default();
            if entry.blocked_until.is_none_or(|prev| prev < until) {
                entry.blocked_until = Some(until);
            }
        }
    }
}

fn parse_largest_app_limit(headers: &HeaderMap) -> Option<(u64, usize)> {
    let raw = headers
        .get("x-app-rate-limit")
        .and_then(|v| v.to_str().ok())?;
    let mut best: Option<(u64, usize)> = None;
    for pair in raw.split(',') {
        let mut parts = pair.split(':');
        let limit = parts.next().and_then(|s| s.trim().parse::<usize>().ok());
        let window_secs = parts.next().and_then(|s| s.trim().parse::<u64>().ok());
        if let (Some(l), Some(w)) = (limit, window_secs) {
            if l > 0 && w > 0 && best.is_none_or(|(bw, _)| w >= bw) {
                best = Some((w, l));
            }
        }
    }
    best
}

fn proportional_backoff_duration(window_secs: u64, is_app_limit: bool) -> Duration {
    let ms = if window_secs >= 120 {
        if is_app_limit {
            6_000
        } else {
            4_500
        }
    } else if window_secs >= 10 {
        if is_app_limit {
            1_200
        } else {
            900
        }
    } else if is_app_limit {
        900
    } else {
        600
    };
    Duration::from_millis(ms)
}

fn near_rate_cap_window(headers: &HeaderMap, limit_hdr: &str, count_hdr: &str) -> Option<u64> {
    let limits_raw = headers.get(limit_hdr).and_then(|v| v.to_str().ok())?;
    let counts_raw = headers.get(count_hdr).and_then(|v| v.to_str().ok())?;

    let mut max_triggered_window: Option<u64> = None;
    for (lim_pair, cnt_pair) in limits_raw.split(',').zip(counts_raw.split(',')) {
        let mut lim_parts = lim_pair.split(':');
        let lim = lim_parts.next().and_then(|s| s.trim().parse::<u64>().ok());
        let window_secs = lim_parts
            .next()
            .and_then(|s| s.trim().parse::<u64>().ok())
            .unwrap_or(1);
        let cnt = cnt_pair
            .split(':')
            .next()
            .and_then(|s| s.trim().parse::<u64>().ok());
        if let (Some(l), Some(c)) = (lim, cnt) {
            if l > 2 && c >= l.saturating_sub(1) {
                max_triggered_window =
                    Some(max_triggered_window.map_or(window_secs, |prev| prev.max(window_secs)));
            }
        }
    }
    max_triggered_window
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::header::HeaderValue;

    #[test]
    fn detects_near_rate_limit_header_thresholds() {
        let mut headers = HeaderMap::new();
        headers.insert("x-app-rate-limit", HeaderValue::from_static("20:1,100:120"));
        headers.insert(
            "x-app-rate-limit-count",
            HeaderValue::from_static("19:1,42:120"),
        );
        assert_eq!(
            near_rate_cap_window(&headers, "x-app-rate-limit", "x-app-rate-limit-count"),
            Some(1)
        );
        assert_eq!(
            proportional_backoff_duration(1, true),
            Duration::from_millis(900)
        );

        headers.insert(
            "x-app-rate-limit-count",
            HeaderValue::from_static("5:1,99:120"),
        );
        assert_eq!(
            near_rate_cap_window(&headers, "x-app-rate-limit", "x-app-rate-limit-count"),
            Some(120)
        );
        assert!(proportional_backoff_duration(120, true) > proportional_backoff_duration(1, true));

        headers.insert(
            "x-app-rate-limit-count",
            HeaderValue::from_static("5:1,42:120"),
        );
        assert_eq!(
            near_rate_cap_window(&headers, "x-app-rate-limit", "x-app-rate-limit-count"),
            None
        );
    }

    #[tokio::test]
    async fn rate_limiter_enforces_cooldown_window() {
        let limiter = RiotRateLimiter::new(Duration::from_millis(5));
        limiter.record_rate_limit("match-v5", 1, false).await;
        let start = Instant::now();
        limiter.acquire("match-v5").await;
        assert!(start.elapsed() >= Duration::from_millis(900));
    }

    #[tokio::test]
    async fn rate_limiter_enforces_sliding_window_cap() {
        let limiter = RiotRateLimiter::new_with_window(
            Duration::from_millis(1),
            Duration::from_millis(90),
            3,
        );
        let start = Instant::now();
        limiter.acquire("summoner-v4").await;
        limiter.acquire("summoner-v4").await;
        limiter.acquire("summoner-v4").await;
        limiter.acquire("summoner-v4").await;
        assert!(start.elapsed() >= Duration::from_millis(80));
    }
}
