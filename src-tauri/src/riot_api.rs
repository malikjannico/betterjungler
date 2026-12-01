use std::time::Duration;

use reqwest::header::HeaderMap;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::rate_limiter::RiotRateLimiter;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    Euw1,
    Eun1,
    Na1,
    Kr,
    Jp1,
    Br1,
    La1,
    La2,
    Oc1,
    Tr1,
    Ru,
    Ph2,
    Sg2,
    Th2,
    Tw2,
    Vn2,
    Me1,
}

impl Platform {
    pub fn as_host(self) -> &'static str {
        match self {
            Platform::Euw1 => "euw1",
            Platform::Eun1 => "eun1",
            Platform::Na1 => "na1",
            Platform::Kr => "kr",
            Platform::Jp1 => "jp1",
            Platform::Br1 => "br1",
            Platform::La1 => "la1",
            Platform::La2 => "la2",
            Platform::Oc1 => "oc1",
            Platform::Tr1 => "tr1",
            Platform::Ru => "ru",
            Platform::Ph2 => "ph2",
            Platform::Sg2 => "sg2",
            Platform::Th2 => "th2",
            Platform::Tw2 => "tw2",
            Platform::Vn2 => "vn2",
            Platform::Me1 => "me1",
        }
    }

    pub fn as_code(self) -> &'static str {
        match self {
            Platform::Euw1 => "EUW1",
            Platform::Eun1 => "EUN1",
            Platform::Na1 => "NA1",
            Platform::Kr => "KR",
            Platform::Jp1 => "JP1",
            Platform::Br1 => "BR1",
            Platform::La1 => "LA1",
            Platform::La2 => "LA2",
            Platform::Oc1 => "OC1",
            Platform::Tr1 => "TR1",
            Platform::Ru => "RU",
            Platform::Ph2 => "PH2",
            Platform::Sg2 => "SG2",
            Platform::Th2 => "TH2",
            Platform::Tw2 => "TW2",
            Platform::Vn2 => "VN2",
            Platform::Me1 => "ME1",
        }
    }

    /// Account-V1 ONLY exposes three regional clusters: americas, asia, europe.
    /// OC1 routes through americas; SEA shards (PH2/SG2/TH2/TW2/VN2) route through asia.
    pub fn account_regional_route(self) -> &'static str {
        match self {
            Platform::Na1 | Platform::Br1 | Platform::La1 | Platform::La2 | Platform::Oc1 => {
                "americas"
            }
            Platform::Kr
            | Platform::Jp1
            | Platform::Ph2
            | Platform::Sg2
            | Platform::Th2
            | Platform::Tw2
            | Platform::Vn2 => "asia",
            Platform::Euw1 | Platform::Eun1 | Platform::Tr1 | Platform::Ru | Platform::Me1 => {
                "europe"
            }
        }
    }

    /// Match-V5 supports americas, asia, europe, and sea.
    pub fn match_regional_route(self) -> &'static str {
        match self {
            Platform::Na1 | Platform::Br1 | Platform::La1 | Platform::La2 => "americas",
            Platform::Kr | Platform::Jp1 => "asia",
            Platform::Oc1
            | Platform::Ph2
            | Platform::Sg2
            | Platform::Th2
            | Platform::Tw2
            | Platform::Vn2 => "sea",
            Platform::Euw1 | Platform::Eun1 | Platform::Tr1 | Platform::Ru | Platform::Me1 => {
                "europe"
            }
        }
    }
}

pub fn parse_platform(region: &str) -> AppResult<Platform> {
    match region.trim().to_uppercase().as_str() {
        "EUW1" => Ok(Platform::Euw1),
        "EUN1" => Ok(Platform::Eun1),
        "NA1" => Ok(Platform::Na1),
        "KR" => Ok(Platform::Kr),
        "JP1" => Ok(Platform::Jp1),
        "BR1" => Ok(Platform::Br1),
        "LA1" => Ok(Platform::La1),
        "LA2" => Ok(Platform::La2),
        "OC1" => Ok(Platform::Oc1),
        "TR1" => Ok(Platform::Tr1),
        "RU" => Ok(Platform::Ru),
        "PH2" => Ok(Platform::Ph2),
        "SG2" => Ok(Platform::Sg2),
        "TH2" => Ok(Platform::Th2),
        "TW2" => Ok(Platform::Tw2),
        "VN2" => Ok(Platform::Vn2),
        "ME1" => Ok(Platform::Me1),
        other => Err(AppError::SecurityPolicy(format!(
            "Unsupported Riot platform region: {other}"
        ))),
    }
}

#[derive(Clone, PartialEq, Eq)]
pub enum RiotAuth {
    ApiKey(String),
    Proxy {
        base_url: String,
        bearer_token: Option<String>,
    },
}

impl std::fmt::Debug for RiotAuth {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RiotAuth::ApiKey(_) => f.debug_tuple("ApiKey").field(&"[REDACTED]").finish(),
            RiotAuth::Proxy {
                base_url,
                bearer_token,
            } => f
                .debug_struct("Proxy")
                .field("base_url", base_url)
                .field("has_bearer_token", &bearer_token.is_some())
                .finish(),
        }
    }
}

fn is_allowed_riot_host_prefix(prefix: &str) -> bool {
    matches!(
        prefix,
        "americas"
            | "europe"
            | "asia"
            | "sea"
            | "euw1"
            | "eun1"
            | "na1"
            | "kr"
            | "jp1"
            | "br1"
            | "la1"
            | "la2"
            | "oc1"
            | "tr1"
            | "ru"
            | "ph2"
            | "sg2"
            | "th2"
            | "tw2"
            | "vn2"
            | "me1"
    )
}

fn is_disallowed_proxy_host(raw_host: &str) -> bool {
    let lower = raw_host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if lower.is_empty()
        || lower == "localhost"
        || lower.ends_with(".localhost")
        || lower.ends_with(".local")
        || lower.ends_with(".internal")
    {
        return true;
    }
    fn is_disallowed_ip(ip: std::net::IpAddr) -> bool {
        fn is_disallowed_ipv4(v4: std::net::Ipv4Addr) -> bool {
            let octets = v4.octets();
            let is_cgnat = octets[0] == 100 && (octets[1] & 0b1100_0000) == 64;
            v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || is_cgnat
                || octets[0] == 0
        }

        match ip {
            std::net::IpAddr::V4(v4) => is_disallowed_ipv4(v4),
            std::net::IpAddr::V6(v6) => {
                if v6.to_ipv4_mapped().is_some_and(is_disallowed_ipv4)
                    || v6.to_ipv4().is_some_and(is_disallowed_ipv4)
                {
                    return true;
                }
                let seg0 = v6.segments()[0];
                let is_ula = (seg0 & 0xfe00) == 0xfc00;
                let is_link_local = (seg0 & 0xffc0) == 0xfe80;
                v6.is_loopback()
                    || v6.is_unspecified()
                    || v6.is_multicast()
                    || is_ula
                    || is_link_local
            }
        }
    }

    if let Ok(ip) = lower.parse::<std::net::IpAddr>() {
        return is_disallowed_ip(ip);
    }
    false
}

pub(crate) fn is_disallowed_resolved_ip(ip: std::net::IpAddr) -> bool {
    fn is_disallowed_ipv4(v4: std::net::Ipv4Addr) -> bool {
        let octets = v4.octets();
        let is_cgnat = octets[0] == 100 && (octets[1] & 0b1100_0000) == 64;
        v4.is_private()
            || v4.is_loopback()
            || v4.is_link_local()
            || v4.is_unspecified()
            || v4.is_broadcast()
            || v4.is_multicast()
            || is_cgnat
            || octets[0] == 0
    }
    match ip {
        std::net::IpAddr::V4(v4) => is_disallowed_ipv4(v4),
        std::net::IpAddr::V6(v6) => {
            if v6.to_ipv4_mapped().is_some_and(is_disallowed_ipv4)
                || v6.to_ipv4().is_some_and(is_disallowed_ipv4)
            {
                return true;
            }
            let seg0 = v6.segments()[0];
            let is_ula = (seg0 & 0xfe00) == 0xfc00;
            let is_link_local = (seg0 & 0xffc0) == 0xfe80;
            v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() || is_ula || is_link_local
        }
    }
}

struct SsrfGuardDnsResolver;

impl reqwest::dns::Resolve for SsrfGuardDnsResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        Box::pin(async move {
            let host = name.as_str().to_string();
            if is_disallowed_proxy_host(&host) {
                return Err(Box::new(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "SSRF protection blocked disallowed hostname",
                ))
                    as Box<dyn std::error::Error + Send + Sync>);
            }
            let addrs: Vec<std::net::SocketAddr> = tokio::net::lookup_host((host.as_str(), 443))
                .await?
                .filter(|sa| !is_disallowed_resolved_ip(sa.ip()))
                .collect();
            if addrs.is_empty() {
                return Err(Box::new(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "SSRF protection blocked private or loopback resolved address",
                ))
                    as Box<dyn std::error::Error + Send + Sync>);
            }
            let iter: reqwest::dns::Addrs = Box::new(addrs.into_iter());
            Ok(iter)
        })
    }
}

pub fn validate_proxy_url(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_whitespace) {
        return Err(AppError::SecurityPolicy(
            "Riot API proxy URL cannot be empty or contain whitespace".to_string(),
        ));
    }
    let parsed = url::Url::parse(trimmed)
        .map_err(|_| AppError::SecurityPolicy("Invalid Riot API proxy URL".to_string()))?;
    if parsed.scheme() != "https" {
        return Err(AppError::SecurityPolicy(
            "Riot API proxy URL must use HTTPS".to_string(),
        ));
    }
    let host = parsed.host_str().unwrap_or("");
    if host.is_empty() || !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(AppError::SecurityPolicy(
            "Riot API proxy URL must have a valid HTTPS host".to_string(),
        ));
    }
    if is_disallowed_proxy_host(host) {
        return Err(AppError::SecurityPolicy(
            "Riot API proxy URL cannot target localhost, loopback, private, or link-local hosts"
                .to_string(),
        ));
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err(AppError::SecurityPolicy(
            "Riot API proxy URL cannot include query strings or fragments".to_string(),
        ));
    }
    if !parsed.path().is_empty() && parsed.path() != "/" {
        return Err(AppError::SecurityPolicy(
            "Riot API proxy URL must be an origin-only HTTPS URL (no path)".to_string(),
        ));
    }
    Ok(parsed.as_str().trim_end_matches('/').to_string())
}

pub fn rewrite_riot_url_for_proxy(url: &str, proxy_base: &str) -> AppResult<String> {
    let clean_base = validate_proxy_url(proxy_base)?;
    let parsed = url::Url::parse(url)
        .map_err(|_| AppError::SecurityPolicy("Invalid Riot API request URL".to_string()))?;
    if parsed.scheme() != "https" {
        return Err(AppError::SecurityPolicy(
            "Riot API request must use HTTPS".to_string(),
        ));
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| AppError::SecurityPolicy("Missing Riot API host".to_string()))?;
    let routing = host.strip_suffix(".api.riotgames.com").ok_or_else(|| {
        AppError::SecurityPolicy("URL host is not an official Riot API host".to_string())
    })?;
    if !is_allowed_riot_host_prefix(routing) {
        return Err(AppError::SecurityPolicy(format!(
            "Unsupported Riot routing host: {routing}"
        )));
    }
    let path = parsed.path();
    let suffix = match parsed.query() {
        Some(q) => format!("{path}?{q}"),
        None => path.to_string(),
    };
    Ok(format!("{clean_base}/{routing}{suffix}"))
}

fn resolve_request_target(
    url: &str,
    auth: &RiotAuth,
) -> AppResult<(String, Vec<(&'static str, String)>)> {
    match auth {
        RiotAuth::ApiKey(key) => Ok((
            url.to_string(),
            vec![("X-Riot-Token", key.trim().to_string())],
        )),
        RiotAuth::Proxy {
            base_url,
            bearer_token,
        } => {
            let rewritten = rewrite_riot_url_for_proxy(url, base_url)?;
            let mut headers = vec![("X-App-Client", "betterjungler".to_string())];
            if let Some(tok) = bearer_token
                .as_deref()
                .map(str::trim)
                .filter(|t| !t.is_empty())
            {
                headers.push(("Authorization", format!("Bearer {tok}")));
            }
            Ok((rewritten, headers))
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SummonerProfileSummary {
    pub riot_id: String,
    pub puuid: String,
    pub region: String,
    pub summoner_level: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_icon_id: Option<i64>,
    pub tier: String,
    pub rank: String,
    pub league_points: i32,
    pub wins: i32,
    pub losses: i32,
    pub top_mastery_champion_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiKeyHealthStatus {
    pub status: String,
    pub message: String,
    pub checked_at: String,
}

pub fn extract_riot_status_message(body: &str) -> Option<String> {
    let val: Value = serde_json::from_str(body).ok()?;
    let msg = val.pointer("/status/message")?.as_str()?;
    let cleaned: String = msg
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let trimmed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if trimmed.is_empty() {
        None
    } else if trimmed.chars().count() > 180 {
        Some(trimmed.chars().take(180).collect())
    } else {
        Some(trimmed)
    }
}

pub fn is_valid_riot_id_format(raw: &str) -> bool {
    let Some((game_name, tag_line)) = raw.trim().split_once('#') else {
        return false;
    };
    !game_name.trim().is_empty() && !tag_line.trim().is_empty()
}

pub fn is_unencrypted_lcu_uuid(puuid: &str) -> bool {
    let trimmed = puuid.trim();
    trimmed.is_empty() || trimmed.len() < 48
}

/// Pure classification of Status-V4 probe HTTP responses for testability.
pub fn classify_probe_status(
    status_code: u16,
    retry_after: Option<u64>,
    platform_code: &str,
    checked_at: String,
    detail: Option<&str>,
) -> ApiKeyHealthStatus {
    let detail_suffix = detail
        .map(|d| format!(" Riot detail: {d}."))
        .unwrap_or_default();
    if (200..300).contains(&status_code) {
        ApiKeyHealthStatus {
            status: "valid".to_string(),
            message: format!("Riot API key verified on {platform_code}."),
            checked_at,
        }
    } else if status_code == 401 {
        ApiKeyHealthStatus {
            status: "expired".to_string(),
            message: format!(
                "Riot API key rejected (HTTP 401). Verify the RGAPI key copied from your Riot Developer Portal.{detail_suffix}"
            ),
            checked_at,
        }
    } else if status_code == 403 {
        ApiKeyHealthStatus {
            status: "expired".to_string(),
            message: format!(
                "Riot API key rejected (HTTP 403). Development keys expire every 24h; approved Personal keys do not expire unless regenerated or revoked in the Riot Developer Portal.{detail_suffix}"
            ),
            checked_at,
        }
    } else if status_code == 429 {
        let retry = retry_after.unwrap_or(5);
        ApiKeyHealthStatus {
            status: "rate_limited".to_string(),
            message: format!("Riot API rate limit active (429). Retry in {retry}s."),
            checked_at,
        }
    } else {
        ApiKeyHealthStatus {
            status: "offline".to_string(),
            message: format!("Riot Status-V4 returned HTTP {status_code}.{detail_suffix}"),
            checked_at,
        }
    }
}

/// Probes the stored Riot API key or proxy against Status-V4 (`/lol/status/v4/platform-data`)
/// and optionally verifies Account-V1 when Status-V4 returns 403 and a Riot ID is configured.
pub async fn probe_riot_api_key(
    client: &Client,
    limiter: &RiotRateLimiter,
    auth: &RiotAuth,
    region: &str,
    fallback_riot_id: Option<&str>,
) -> ApiKeyHealthStatus {
    let checked_at = chrono::Utc::now().to_rfc3339();
    if let RiotAuth::ApiKey(key) = auth {
        if key.trim().is_empty() {
            return ApiKeyHealthStatus {
                status: "missing".to_string(),
                message:
                    "No Riot API key saved. Paste your key in Settings to sync live Riot data."
                        .to_string(),
                checked_at,
            };
        }
    }

    let platform = match parse_platform(region) {
        Ok(p) => p,
        Err(err) => {
            return ApiKeyHealthStatus {
                status: "offline".to_string(),
                message: err.to_string(),
                checked_at,
            };
        }
    };

    let raw_url = format!(
        "https://{}.api.riotgames.com/lol/status/v4/platform-data",
        platform.as_host()
    );
    let (target_url, auth_headers) = match resolve_request_target(&raw_url, auth) {
        Ok(parts) => parts,
        Err(err) => {
            return ApiKeyHealthStatus {
                status: "offline".to_string(),
                message: err.to_string(),
                checked_at,
            };
        }
    };

    limiter.acquire("status-v4").await;
    let mut req = client.get(&target_url);
    for (k, v) in &auth_headers {
        req = req.header(*k, v);
    }
    match req.send().await {
        Ok(res) => {
            let status_code = res.status().as_u16();
            let headers = res.headers().clone();
            limiter.observe_headers("status-v4", &headers).await;
            let retry = parse_retry_after_seconds(&headers);
            let detail = if (200..300).contains(&status_code) {
                None
            } else {
                let body = res.text().await.unwrap_or_default();
                extract_riot_status_message(&body)
            };

            if status_code == 403 {
                if let Some(rid) = fallback_riot_id.filter(|s| is_valid_riot_id_format(s)) {
                    let puuid_probe =
                        resolve_encrypted_puuid_by_riot_id(client, limiter, auth, rid, region)
                            .await;
                    match puuid_probe {
                        Ok(_) => {
                            return ApiKeyHealthStatus {
                                status: "valid".to_string(),
                                message: format!(
                                    "Riot API key verified via Account-V1 on {}.",
                                    platform.as_code()
                                ),
                                checked_at,
                            };
                        }
                        Err(AppError::RateLimited { retry_after_secs }) => {
                            return ApiKeyHealthStatus {
                                status: "rate_limited".to_string(),
                                message: format!(
                                    "Riot API rate limit active (429). Retry in {retry_after_secs}s."
                                ),
                                checked_at,
                            };
                        }
                        Err(AppError::RiotHttp { status: 404, .. })
                            if matches!(auth, RiotAuth::ApiKey(_)) =>
                        {
                            return ApiKeyHealthStatus {
                                status: "valid".to_string(),
                                message: format!(
                                    "Riot API key accepted on Account-V1 (Riot ID \"{}\" not found).",
                                    rid.trim()
                                ),
                                checked_at,
                            };
                        }
                        Err(_) => {}
                    }
                }
            }

            classify_probe_status(
                status_code,
                retry,
                platform.as_code(),
                checked_at,
                detail.as_deref(),
            )
        }
        Err(err) => ApiKeyHealthStatus {
            status: "offline".to_string(),
            message: format!("Unable to reach Riot API: {err}"),
            checked_at,
        },
    }
}

/// Builds a strict standard-TLS HTTP client with redirects disabled and DNS SSRF guard.
pub fn build_riot_web_client() -> AppResult<Client> {
    Client::builder()
        .use_rustls_tls()
        .dns_resolver(std::sync::Arc::new(SsrfGuardDnsResolver))
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| AppError::RiotApi(e.to_string()))
}

pub fn parse_retry_after_seconds(headers: &HeaderMap) -> Option<u64> {
    headers
        .get("retry-after")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok())
}

pub async fn fetch_latest_ddragon_patch(client: &Client) -> AppResult<String> {
    let versions: Vec<String> = client
        .get("https://ddragon.leagueoflegends.com/api/versions.json")
        .send()
        .await
        .map_err(|e| AppError::RiotApi(e.to_string()))?
        .json()
        .await
        .map_err(|e| AppError::RiotApi(e.to_string()))?;

    versions
        .into_iter()
        .next()
        .ok_or_else(|| AppError::RiotApi("Empty Data Dragon versions list".to_string()))
}

pub async fn riot_get_json<T: for<'de> Deserialize<'de>>(
    client: &Client,
    limiter: &RiotRateLimiter,
    bucket: &str,
    url: &str,
    auth: &RiotAuth,
) -> AppResult<T> {
    const MAX_ATTEMPTS: usize = 3;
    let (target_url, auth_headers) = resolve_request_target(url, auth)?;

    for attempt in 0..MAX_ATTEMPTS {
        limiter.acquire(bucket).await;

        let mut req = client.get(&target_url);
        for (k, v) in &auth_headers {
            req = req.header(*k, v);
        }
        let res = match req.send().await {
            Ok(resp) => resp,
            Err(e) => {
                if attempt + 1 < MAX_ATTEMPTS {
                    tokio::time::sleep(std::time::Duration::from_millis(
                        200 * (attempt as u64 + 1),
                    ))
                    .await;
                    continue;
                }
                return Err(AppError::RiotApi(e.to_string()));
            }
        };

        let status = res.status().as_u16();
        let headers = res.headers().clone();
        limiter.observe_headers(bucket, &headers).await;

        if status == 429 {
            let retry_secs = parse_retry_after_seconds(&headers)
                .unwrap_or(5)
                .clamp(1, 120);
            let is_app_limit = headers
                .get("x-rate-limit-type")
                .and_then(|v| v.to_str().ok())
                .map(|t| t.eq_ignore_ascii_case("application"))
                .unwrap_or(true);
            limiter
                .record_rate_limit(bucket, retry_secs, is_app_limit)
                .await;

            if retry_secs <= 15 && attempt + 1 < MAX_ATTEMPTS {
                continue;
            }
            return Err(AppError::RateLimited {
                retry_after_secs: retry_secs,
            });
        }

        if status == 401 || status == 403 {
            let body = res.text().await.unwrap_or_default();
            let detail = extract_riot_status_message(&body);
            let empty_ts = String::new();
            let det = detail.as_deref();
            let classified = classify_probe_status(status, None, "Riot API", empty_ts, det);
            return Err(AppError::Unauthorized(classified.message));
        }

        if status >= 500 && attempt + 1 < MAX_ATTEMPTS {
            tokio::time::sleep(std::time::Duration::from_millis(250 * (attempt as u64 + 1))).await;
            continue;
        }

        if !res.status().is_success() {
            let body = res.text().await.unwrap_or_default();
            let detail = extract_riot_status_message(&body)
                .map(|m| format!(" — {m}"))
                .unwrap_or_default();
            return Err(AppError::RiotHttp { status, detail });
        }

        return res
            .json::<T>()
            .await
            .map_err(|e| AppError::RiotApi(e.to_string()));
    }

    Err(AppError::RiotApi(
        "Riot API retry budget exhausted".to_string(),
    ))
}

#[derive(Deserialize)]
struct AccountDto {
    puuid: String,
    #[serde(rename = "gameName")]
    game_name: String,
    #[serde(rename = "tagLine")]
    tag_line: String,
}

#[derive(Deserialize)]
struct SummonerDto {
    #[serde(rename = "summonerLevel")]
    summoner_level: u64,
    #[serde(rename = "profileIconId", default)]
    profile_icon_id: Option<i64>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct LeagueEntryDto {
    #[serde(rename = "queueType")]
    queue_type: String,
    tier: String,
    rank: String,
    #[serde(rename = "leaguePoints")]
    league_points: i32,
    wins: i32,
    losses: i32,
}

#[derive(Deserialize)]
struct MasteryDto {
    #[serde(rename = "championId")]
    champion_id: i64,
}

pub async fn resolve_encrypted_puuid_by_riot_id(
    client: &Client,
    limiter: &RiotRateLimiter,
    auth: &RiotAuth,
    riot_id: &str,
    region: &str,
) -> AppResult<String> {
    let platform = parse_platform(region)?;
    let (game_name, tag_line) = riot_id.split_once('#').ok_or_else(|| {
        AppError::RiotApi("Riot ID must be formatted as GameName#TagLine".to_string())
    })?;
    if game_name.trim().is_empty() || tag_line.trim().is_empty() {
        return Err(AppError::RiotApi(
            "Both GameName and TagLine must be non-empty (GameName#TagLine)".to_string(),
        ));
    }
    let account_route = platform.account_regional_route();
    let account_url = format!(
        "https://{account_route}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/{}/{}",
        urlencoding_segment(game_name),
        urlencoding_segment(tag_line)
    );
    let account: AccountDto =
        riot_get_json(client, limiter, "account-v1", &account_url, auth).await?;
    Ok(account.puuid)
}

pub async fn fetch_summoner_profile(
    client: &Client,
    limiter: &RiotRateLimiter,
    auth: &RiotAuth,
    riot_id: &str,
    region: &str,
) -> AppResult<SummonerProfileSummary> {
    let platform = parse_platform(region)?;
    let (game_name, tag_line) = riot_id.split_once('#').ok_or_else(|| {
        AppError::RiotApi("Riot ID must be formatted as GameName#TagLine".to_string())
    })?;
    if game_name.trim().is_empty() || tag_line.trim().is_empty() {
        return Err(AppError::RiotApi(
            "Both GameName and TagLine must be non-empty (GameName#TagLine)".to_string(),
        ));
    }

    let account_route = platform.account_regional_route();
    let host = platform.as_host();

    let account_url = format!(
        "https://{account_route}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/{}/{}",
        urlencoding_segment(game_name),
        urlencoding_segment(tag_line)
    );
    let account: AccountDto =
        riot_get_json(client, limiter, "account-v1", &account_url, auth).await?;

    let encoded_puuid = urlencoding_segment(&account.puuid);

    let summoner_url = format!(
        "https://{host}.api.riotgames.com/lol/summoner/v4/summoners/by-puuid/{encoded_puuid}"
    );
    let summoner: SummonerDto =
        riot_get_json(client, limiter, "summoner-v4", &summoner_url, auth).await?;

    let league_url =
        format!("https://{host}.api.riotgames.com/lol/league/v4/entries/by-puuid/{encoded_puuid}");
    let entries: Vec<LeagueEntryDto> =
        match riot_get_json(client, limiter, "league-v4", &league_url, auth).await {
            Ok(val) => val,
            Err(err @ (AppError::RateLimited { .. } | AppError::Unauthorized(_))) => {
                return Err(err)
            }
            Err(_) => vec![],
        };

    let solo = entries
        .into_iter()
        .find(|e| e.queue_type == "RANKED_SOLO_5x5");

    let mastery_url = format!(
        "https://{host}.api.riotgames.com/lol/champion-mastery/v4/champion-masteries/by-puuid/{encoded_puuid}/top?count=8"
    );
    let masteries: Vec<MasteryDto> =
        match riot_get_json(client, limiter, "mastery-v4", &mastery_url, auth).await {
            Ok(val) => val,
            Err(err @ (AppError::RateLimited { .. } | AppError::Unauthorized(_))) => {
                return Err(err)
            }
            Err(_) => vec![],
        };

    Ok(SummonerProfileSummary {
        riot_id: format!("{}#{}", account.game_name, account.tag_line),
        puuid: account.puuid,
        region: platform.as_code().to_string(),
        summoner_level: summoner.summoner_level,
        profile_icon_id: summoner.profile_icon_id.filter(|&id| id > 0),
        tier: solo
            .as_ref()
            .map(|s| s.tier.clone())
            .unwrap_or_else(|| "UNRANKED".to_string()),
        rank: solo.as_ref().map(|s| s.rank.clone()).unwrap_or_default(),
        league_points: solo.as_ref().map(|s| s.league_points).unwrap_or(0),
        wins: solo.as_ref().map(|s| s.wins).unwrap_or(0),
        losses: solo.as_ref().map(|s| s.losses).unwrap_or(0),
        top_mastery_champion_ids: masteries.into_iter().map(|m| m.champion_id).collect(),
    })
}

pub fn urlencoding_segment(input: &str) -> String {
    input
        .trim()
        .bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'~') {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

pub fn validate_match_id(match_id: &str) -> AppResult<&str> {
    let trimmed = match_id.trim();
    if trimmed.is_empty()
        || trimmed.len() > 48
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
    {
        return Err(AppError::SecurityPolicy(
            "Invalid Riot match identifier".to_string(),
        ));
    }
    Ok(trimmed)
}

pub async fn fetch_recent_ranked_match_ids(
    client: &Client,
    limiter: &RiotRateLimiter,
    auth: &RiotAuth,
    puuid: &str,
    region: &str,
    count: usize,
) -> AppResult<Vec<String>> {
    let platform = parse_platform(region)?;
    let regional = platform.match_regional_route();
    let encoded_puuid = urlencoding_segment(puuid);
    let url = format!(
        "https://{regional}.api.riotgames.com/lol/match/v5/matches/by-puuid/{encoded_puuid}/ids?queue=420&start=0&count={}",
        count.clamp(1, 20)
    );
    riot_get_json(client, limiter, "match-v5-ids", &url, auth).await
}

pub async fn fetch_match_detail_and_timeline(
    client: &Client,
    limiter: &RiotRateLimiter,
    auth: &RiotAuth,
    match_id: &str,
    puuid: &str,
    region: &str,
) -> AppResult<Value> {
    let platform = parse_platform(region)?;
    let safe_match_id = validate_match_id(match_id)?;
    let regional = platform.match_regional_route();
    let match_url =
        format!("https://{regional}.api.riotgames.com/lol/match/v5/matches/{safe_match_id}");
    let timeline_url = format!(
        "https://{regional}.api.riotgames.com/lol/match/v5/matches/{safe_match_id}/timeline"
    );

    let (match_json, timeline_json): (Value, Value) = tokio::try_join!(
        riot_get_json(client, limiter, "match-v5-detail", &match_url, auth),
        riot_get_json(client, limiter, "match-v5-timeline", &timeline_url, auth),
    )?;

    normalize_match_v5_detail(safe_match_id, puuid, &match_json, &timeline_json)
}

pub fn normalize_participant_role(raw: &str) -> &'static str {
    match raw.trim().to_ascii_uppercase().as_str() {
        "JUNGLE" => "JUNGLE",
        "TOP" => "TOP",
        "MIDDLE" | "MID" => "MIDDLE",
        "BOTTOM" | "BOT" | "ADC" => "BOTTOM",
        "UTILITY" | "SUPPORT" => "UTILITY",
        _ => "UNKNOWN",
    }
}

pub fn normalize_match_v5_detail(
    match_id: &str,
    puuid: &str,
    match_json: &Value,
    timeline_json: &Value,
) -> AppResult<Value> {
    let info = &match_json["info"];
    let empty_vec = vec![];
    let participants = info["participants"].as_array().unwrap_or(&empty_vec);

    let player = participants
        .iter()
        .find(|p| p["puuid"].as_str() == Some(puuid))
        .ok_or_else(|| {
            AppError::RiotApi(format!(
                "Target PUUID was not found in Match-V5 detail for {match_id}"
            ))
        })?;

    let player_pid = player["participantId"].as_i64().unwrap_or(1);
    let my_team_id = player["teamId"].as_i64().unwrap_or(100);
    let raw_role = player["teamPosition"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            player["individualPosition"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
        })
        .unwrap_or("");
    let role = normalize_participant_role(raw_role);

    let enemy_jg = participants.iter().find(|p| {
        p["teamId"].as_i64() != Some(my_team_id) && p["teamPosition"].as_str() == Some("JUNGLE")
    });
    let enemy_jg_pid: Option<i64> = enemy_jg.and_then(|p| p["participantId"].as_i64());
    let ally_pids: Vec<i64> = participants
        .iter()
        .filter(|p| {
            p["teamId"].as_i64() == Some(my_team_id)
                && p["participantId"].as_i64() != Some(player_pid)
        })
        .filter_map(|p| p["participantId"].as_i64())
        .collect();

    let lane_opponent = participants.iter().find(|p| {
        if p["teamId"].as_i64() == Some(my_team_id) {
            return false;
        }
        let opp_raw = p["teamPosition"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                p["individualPosition"]
                    .as_str()
                    .filter(|s| !s.trim().is_empty())
            })
            .unwrap_or("");
        role != "UNKNOWN" && normalize_participant_role(opp_raw) == role
    });
    let lane_opp_pid: Option<i64> = lane_opponent.and_then(|p| p["participantId"].as_i64());

    let team_kills: i64 = participants
        .iter()
        .filter(|p| p["teamId"].as_i64() == Some(my_team_id))
        .map(|p| p["kills"].as_i64().unwrap_or(0))
        .sum();
    let team_total_damage: i64 = participants
        .iter()
        .filter(|p| p["teamId"].as_i64() == Some(my_team_id))
        .map(|p| p["totalDamageDealtToChampions"].as_i64().unwrap_or(0))
        .sum();
    let damage_dealt = player["totalDamageDealtToChampions"].as_i64().unwrap_or(0);

    let count_team_objectives = |team_id: i64| -> i64 {
        let teams = info["teams"].as_array().unwrap_or(&empty_vec);
        let team = teams.iter().find(|t| t["teamId"].as_i64() == Some(team_id));
        if let Some(t) = team {
            let objs = &t["objectives"];
            let voidgrub_cluster = i64::from(objs["horde"]["kills"].as_i64().unwrap_or(0) > 0);
            objs["dragon"]["kills"].as_i64().unwrap_or(0)
                + objs["baron"]["kills"].as_i64().unwrap_or(0)
                + objs["riftHerald"]["kills"].as_i64().unwrap_or(0)
                + voidgrub_cluster
        } else {
            0
        }
    };

    let mut frames_out = Vec::new();
    let mut events_out = Vec::new();
    let mut turret_plates_event_count: i64 = 0;
    let mut level2_time_sec: Option<i64> = None;

    if let Some(frames) = timeline_json["info"]["frames"].as_array() {
        for (idx, frame) in frames.iter().enumerate() {
            let minute = frame["timestamp"]
                .as_i64()
                .map(|ms| (ms / 60_000).max(0))
                .unwrap_or(idx as i64);
            let pf = &frame["participantFrames"];
            let p_key = player_pid.to_string();
            let p_frame = &pf[&p_key];
            let e_frame = enemy_jg_pid.map(|eid| &pf[&eid.to_string()]);
            let lo_frame = lane_opp_pid.map(|lid| &pf[&lid.to_string()]);

            if p_frame.is_object() {
                let p_gold = p_frame["totalGold"].as_i64().unwrap_or(0);
                let p_curr_gold = p_frame["currentGold"].as_i64().unwrap_or(0);
                let p_xp = p_frame["xp"].as_i64().unwrap_or(0);
                let p_jg_cs = p_frame["jungleMinionsKilled"].as_i64().unwrap_or(0);
                let cs = p_frame["minionsKilled"].as_i64().unwrap_or(0) + p_jg_cs;

                let ally_positions: Vec<Value> = ally_pids
                    .iter()
                    .filter_map(|aid| {
                        let af = &pf[&aid.to_string()];
                        if af["position"].is_object() {
                            Some(json!({
                                "x": af["position"]["x"].as_i64().unwrap_or(7435),
                                "y": af["position"]["y"].as_i64().unwrap_or(7435)
                            }))
                        } else {
                            None
                        }
                    })
                    .collect();

                let extract_opp = |opt_frame: Option<&Value>| -> (i64, i64, i64, Value) {
                    match opt_frame.filter(|ef| ef.is_object()) {
                        Some(ef) => {
                            let eg = ef["totalGold"].as_i64().unwrap_or(p_gold);
                            let ex = ef["xp"].as_i64().unwrap_or(p_xp);
                            let ec = ef["minionsKilled"].as_i64().unwrap_or(0)
                                + ef["jungleMinionsKilled"].as_i64().unwrap_or(0);
                            let pos = if ef["position"].is_object() {
                                json!({
                                    "x": ef["position"]["x"].as_i64().unwrap_or(7435),
                                    "y": ef["position"]["y"].as_i64().unwrap_or(7435)
                                })
                            } else {
                                Value::Null
                            };
                            (eg, ex, ec, pos)
                        }
                        None => (p_gold, p_xp, cs, Value::Null),
                    }
                };

                let (e_gold, e_xp, e_cs, enemy_jg_pos) = extract_opp(e_frame);
                let (lo_gold, lo_xp, lo_cs, lane_opp_pos) = extract_opp(lo_frame);

                frames_out.push(json!({
                    "minute": minute,
                    "position": {
                        "x": p_frame["position"]["x"].as_i64().unwrap_or(7435),
                        "y": p_frame["position"]["y"].as_i64().unwrap_or(7435)
                    },
                    "enemyJunglerPosition": enemy_jg_pos,
                    "laneOpponentPosition": lane_opp_pos,
                    "allyPositions": ally_positions,
                    "totalGold": p_gold,
                    "currentGold": p_curr_gold,
                    "xp": p_xp,
                    "cs": cs,
                    "jungleMinionsKilled": p_jg_cs,
                    "enemyJunglerGold": e_gold,
                    "enemyJunglerXp": e_xp,
                    "enemyJunglerCs": e_cs,
                    "laneOpponentGold": lo_gold,
                    "laneOpponentXp": lo_xp,
                    "laneOpponentCs": lo_cs
                }));
            }

            if let Some(ev_arr) = frame["events"].as_array() {
                for ev in ev_arr {
                    let ev_type = ev["type"].as_str().unwrap_or("");
                    let ts_sec = ev["timestamp"].as_i64().unwrap_or(0) / 1000;
                    if ev_type == "TURRET_PLATE_DESTROYED"
                        && ev["killerId"].as_i64() == Some(player_pid)
                    {
                        turret_plates_event_count += 1;
                    }
                    if ev_type == "LEVEL_UP"
                        && ev["participantId"].as_i64() == Some(player_pid)
                        && ev["level"].as_i64() == Some(2)
                        && level2_time_sec.is_none()
                    {
                        level2_time_sec = Some(ts_sec);
                    }
                    if matches!(
                        ev_type,
                        "CHAMPION_KILL"
                            | "WARD_PLACED"
                            | "WARD_KILL"
                            | "ELITE_MONSTER_KILL"
                            | "ITEM_PURCHASED"
                            | "TURRET_PLATE_DESTROYED"
                            | "LEVEL_UP"
                    ) {
                        let mapped_killer = ev
                            .get("killerId")
                            .and_then(|v| v.as_i64())
                            .or_else(|| ev.get("participantId").and_then(|v| v.as_i64()));
                        events_out.push(json!({
                            "type": ev_type,
                            "timestampSec": ts_sec,
                            "position": ev.get("position").cloned(),
                            "killerId": mapped_killer,
                            "victimId": ev.get("victimId").and_then(|v| v.as_i64()),
                            "assistingParticipantIds": ev.get("assistingParticipantIds").cloned(),
                            "creatorId": ev.get("creatorId").and_then(|v| v.as_i64()),
                            "wardType": ev.get("wardType").and_then(|v| v.as_str()),
                            "monsterType": ev.get("monsterType").and_then(|v| v.as_str()),
                            "killerTeamId": ev.get("killerTeamId").and_then(|v| v.as_i64()),
                            "itemId": ev.get("itemId").and_then(|v| v.as_i64()),
                            "level": ev.get("level").and_then(|v| v.as_i64())
                        }));
                    }
                }
            }
        }
    }

    let ts_ms = info["gameCreation"].as_i64().unwrap_or(0);
    let played_at = chrono::DateTime::from_timestamp_millis(ts_ms)
        .map(|dt| dt.to_rfc3339())
        .unwrap_or_else(|| chrono::Utc::now().to_rfc3339());

    let items: Vec<i64> = (0..=6)
        .filter_map(|slot| player[format!("item{slot}")].as_i64())
        .filter(|&id| id > 0)
        .collect();

    let cs_total = player["totalMinionsKilled"].as_i64().unwrap_or(0)
        + player["neutralMinionsKilled"].as_i64().unwrap_or(0);
    let turret_plates = player["challenges"]["turretPlatesTaken"]
        .as_i64()
        .unwrap_or(turret_plates_event_count);

    Ok(json!({
        "matchId": match_id,
        "playedAt": played_at,
        "durationSeconds": info["gameDuration"].as_i64().unwrap_or(1800),
        "patch": info["gameVersion"].as_str().unwrap_or("16.1"),
        "queueId": info["queueId"].as_i64().unwrap_or(420),
        "role": role,
        "win": player["win"].as_bool().unwrap_or(false),
        "mapSide": if my_team_id == 200 { "red" } else { "blue" },
        "playerParticipantId": player_pid,
        "championId": player["championId"].as_i64().unwrap_or(0),
        "championName": player["championName"].as_str().unwrap_or("Jungler"),
        "enemyJunglerChampionId": enemy_jg.and_then(|p| p["championId"].as_i64()).unwrap_or(0),
        "enemyJunglerName": enemy_jg.and_then(|p| p["championName"].as_str()).unwrap_or("Unknown"),
        "laneOpponentChampionId": lane_opponent.and_then(|p| p["championId"].as_i64()).unwrap_or(0),
        "laneOpponentName": lane_opponent.and_then(|p| p["championName"].as_str()).unwrap_or("Unknown"),
        "kills": player["kills"].as_i64().unwrap_or(0),
        "deaths": player["deaths"].as_i64().unwrap_or(0),
        "assists": player["assists"].as_i64().unwrap_or(0),
        "cs": cs_total,
        "visionScore": player["visionScore"].as_i64().unwrap_or(0),
        "controlWardsBought": player["visionWardsBoughtInGame"].as_i64().unwrap_or(0),
        "damageDealtToChampions": damage_dealt,
        "teamTotalDamage": team_total_damage,
        "turretPlatesTaken": turret_plates,
        "level2TimeSec": level2_time_sec,
        "teamKills": team_kills,
        "teamObjectives": count_team_objectives(my_team_id),
        "enemyObjectives": count_team_objectives(if my_team_id == 100 { 200 } else { 100 }),
        "items": items,
        "frames": frames_out,
        "events": events_out
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::header::HeaderValue;

    #[test]
    fn validates_platform_allowlist_and_routes() {
        assert_eq!(
            parse_platform("EUW1").unwrap().account_regional_route(),
            "europe"
        );
        assert_eq!(
            parse_platform("OC1").unwrap().account_regional_route(),
            "americas"
        );
        assert_eq!(parse_platform("OC1").unwrap().match_regional_route(), "sea");
        assert_eq!(
            parse_platform("SG2").unwrap().account_regional_route(),
            "asia"
        );
        assert!(parse_platform("evil.com/#").is_err());
    }

    #[test]
    fn validates_match_id_rejects_traversal() {
        assert!(validate_match_id("EUW1_1234567890").is_ok());
        assert!(validate_match_id("../evil").is_err());
    }

    #[test]
    fn normalizes_match_detail_timestamps_voidgrubs_and_enemy_position() {
        let match_json = json!({
            "info": {
                "gameCreation": 1730000000000_i64,
                "gameDuration": 1800,
                "gameVersion": "16.23.1",
                "queueId": 420,
                "teams": [
                    { "teamId": 100, "objectives": { "dragon": { "kills": 2 }, "horde": { "kills": 3 }, "baron": { "kills": 1 } } },
                    { "teamId": 200, "objectives": { "dragon": { "kills": 1 }, "riftHerald": { "kills": 1 } } }
                ],
                "participants": [
                    { "participantId": 2, "puuid": "p-ally", "teamId": 100, "teamPosition": "JUNGLE", "championId": 234, "championName": "Viego", "win": true, "kills": 7, "deaths": 2, "assists": 8 },
                    { "participantId": 7, "puuid": "p-enemy", "teamId": 200, "teamPosition": "JUNGLE", "championId": 64, "championName": "LeeSin", "win": false, "kills": 3, "deaths": 5, "assists": 4 }
                ]
            }
        });
        let timeline_json = json!({
            "info": {
                "frames": [
                    {
                        "timestamp": 600000,
                        "participantFrames": {
                            "2": { "position": { "x": 4000, "y": 5000 }, "totalGold": 3500, "xp": 4100, "minionsKilled": 4, "jungleMinionsKilled": 56 },
                            "7": { "position": { "x": 10000, "y": 9000 }, "totalGold": 3100, "xp": 3800, "minionsKilled": 2, "jungleMinionsKilled": 50 }
                        },
                        "events": []
                    }
                ]
            }
        });

        let out = normalize_match_v5_detail("EUW1_999", "p-ally", &match_json, &timeline_json)
            .expect("target participant should normalize");
        assert_eq!(out["frames"][0]["minute"], 10);
        assert_eq!(out["frames"][0]["enemyJunglerPosition"]["x"], 10000);
        assert_eq!(out["teamObjectives"], 4); // 2 dragons + 1 baron + 1 voidgrub cluster
        assert_eq!(out["enemyObjectives"], 2); // 1 dragon + 1 herald
    }

    #[test]
    fn errors_when_target_puuid_is_missing_and_avoids_zero_enemy_gold_when_no_enemy_jg() {
        let match_json = json!({
            "info": {
                "gameCreation": 1730000000000_i64,
                "participants": [
                    { "participantId": 2, "puuid": "p-ally", "teamId": 100, "teamPosition": "JUNGLE", "championId": 234, "championName": "Viego", "win": true }
                ]
            }
        });
        let timeline_json = json!({
            "info": {
                "frames": [
                    {
                        "timestamp": 600000,
                        "participantFrames": {
                            "2": { "position": { "x": 4000, "y": 5000 }, "totalGold": 3500, "xp": 4100 }
                        }
                    }
                ]
            }
        });

        assert!(
            normalize_match_v5_detail("EUW1_999", "p-missing", &match_json, &timeline_json)
                .is_err()
        );
        let out = normalize_match_v5_detail("EUW1_999", "p-ally", &match_json, &timeline_json)
            .expect("missing enemy jg should still normalize");
        assert!(out["frames"][0]["enemyJunglerPosition"].is_null());
        assert_eq!(out["frames"][0]["enemyJunglerGold"], 3500);
        assert_eq!(out["enemyJunglerName"], "Unknown");
        assert_eq!(out["role"], "JUNGLE");

        let mut adc_match = match_json.clone();
        adc_match["info"]["participants"][0]["teamPosition"] = json!("BOTTOM");
        let adc_out = normalize_match_v5_detail("EUW1_998", "p-ally", &adc_match, &timeline_json)
            .expect("off-role ADC match normalizes with BOTTOM role");
        assert_eq!(adc_out["role"], "BOTTOM");
    }

    #[test]
    fn parses_retry_after_header() {
        let mut headers = HeaderMap::new();
        headers.insert("retry-after", HeaderValue::from_static("15"));
        assert_eq!(parse_retry_after_seconds(&headers), Some(15));
    }

    #[test]
    fn classifies_probe_status_codes() {
        let now = "2026-11-27T00:00:00Z".to_string();
        assert_eq!(
            classify_probe_status(200, None, "EUW1", now.clone(), None).status,
            "valid"
        );
        let err_401 = classify_probe_status(401, None, "EUW1", now.clone(), Some("Unauthorized"));
        assert_eq!(err_401.status, "expired");
        assert!(err_401.message.contains("HTTP 401"));
        let err_403 = classify_probe_status(403, None, "EUW1", now.clone(), Some("Forbidden"));
        assert_eq!(err_403.status, "expired");
        assert!(err_403.message.contains("Personal keys do not expire"));
        let rate = classify_probe_status(429, Some(12), "EUW1", now.clone(), None);
        assert_eq!(rate.status, "rate_limited");
        assert!(rate.message.contains("12s"));
        assert_eq!(
            classify_probe_status(503, None, "EUW1", now, None).status,
            "offline"
        );
        assert_eq!(
            extract_riot_status_message(r#"{"status":{"message":"Forbidden","status_code":403}}"#)
                .as_deref(),
            Some("Forbidden")
        );
        assert!(is_unencrypted_lcu_uuid(
            "123e4567-e89b-12d3-a456-426614174000"
        ));
        assert!(!is_unencrypted_lcu_uuid(
            "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef01234567"
        ));
    }

    #[test]
    fn validates_https_proxy_urls_and_rewrites_riot_targets() {
        assert_eq!(
            validate_proxy_url("https://bj-proxy.example.workers.dev/").unwrap(),
            "https://bj-proxy.example.workers.dev"
        );
        assert!(validate_proxy_url("http://insecure.example.com").is_err());
        assert!(validate_proxy_url("https://bad host.example.com").is_err());
        assert!(validate_proxy_url("https://proxy.example.com?token=1").is_err());
        assert!(validate_proxy_url("https://proxy.example.com#frag").is_err());
        assert!(validate_proxy_url("https://proxy.example.com/subpath").is_err());
        assert!(validate_proxy_url("https://localhost").is_err());
        assert!(validate_proxy_url("https://127.0.0.1").is_err());
        assert!(validate_proxy_url("https://[::1]").is_err());
        assert!(validate_proxy_url("https://10.0.0.1").is_err());
        assert!(validate_proxy_url("https://192.168.1.5").is_err());
        assert!(validate_proxy_url("https://169.254.169.254").is_err());
        assert!(validate_proxy_url("https://100.64.0.1").is_err());
        assert!(validate_proxy_url("https://[::ffff:127.0.0.1]").is_err());
        assert!(validate_proxy_url("https://[::ffff:169.254.169.254]").is_err());
        assert!(validate_proxy_url("https://router.local").is_err());
        assert_eq!(urlencoding_segment("../foo.bar"), "%2E%2E%2Ffoo%2Ebar");
        assert!(validate_proxy_url("").is_err());
        assert!(!format!("{:?}", RiotAuth::ApiKey("RGAPI-secret".to_string())).contains("RGAPI"));

        let proxy_dbg = format!(
            "{:?}",
            RiotAuth::Proxy {
                base_url: "https://bj-proxy.example.workers.dev".to_string(),
                bearer_token: Some("bj1.secret.token".to_string()),
            }
        );
        assert!(!proxy_dbg.contains("bj1.secret.token"));

        let rewritten = rewrite_riot_url_for_proxy(
            "https://europe.api.riotgames.com/lol/match/v5/matches/by-puuid/abc/ids?queue=420",
            "https://bj-proxy.example.workers.dev/",
        )
        .expect("valid rewrite");
        assert_eq!(
            rewritten,
            concat!(
                "https://bj-proxy.example.workers.dev",
                "/europe/lol/match/v5/matches/by-puuid/abc/ids?queue=420"
            )
        );
        assert!(rewrite_riot_url_for_proxy(
            "https://evil.com/lol/status/v4/platform-data",
            "https://bj-proxy.example.workers.dev",
        )
        .is_err());

        let (_, hdrs) = resolve_request_target(
            "https://euw1.api.riotgames.com/lol/status/v4/platform-data",
            &RiotAuth::Proxy {
                base_url: "https://bj-proxy.example.workers.dev".to_string(),
                bearer_token: Some("bj1.demo.1.0.abc".to_string()),
            },
        )
        .expect("proxy target");
        assert!(hdrs.contains(&("X-App-Client", "betterjungler".to_string())));
        assert!(hdrs.contains(&("Authorization", "Bearer bj1.demo.1.0.abc".to_string())));
    }
}
