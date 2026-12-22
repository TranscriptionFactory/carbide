use std::sync::{Arc, PoisonError, RwLock};

use reqwest::{Client, Response, StatusCode};
use serde::de::DeserializeOwned;
use serde::Serialize;

use crate::auth;

const BASE_URL: &str = "http://127.0.0.1:3457";
const MCP_ENDPOINT: &str = "/mcp";

type TokenSource = Arc<dyn Fn() -> Result<String, String> + Send + Sync>;

fn error_field(body: &str) -> Option<String> {
    let body: serde_json::Value = serde_json::from_str(body).ok()?;
    Some(body.get("error")?.as_str()?.to_string())
}

#[derive(Clone)]
pub struct CarbideClient {
    http: Client,
    base_url: String,
    token: Arc<RwLock<String>>,
    token_source: TokenSource,
}

impl CarbideClient {
    pub fn new() -> Result<Self, String> {
        Self::with_token_source(BASE_URL.to_string(), Arc::new(auth::read_token))
    }

    pub(crate) fn with_token_source(
        base_url: String,
        token_source: TokenSource,
    ) -> Result<Self, String> {
        Ok(Self {
            http: Client::new(),
            base_url,
            token: Arc::new(RwLock::new(token_source()?)),
            token_source,
        })
    }

    fn token(&self) -> String {
        self.token
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    pub async fn health(&self) -> Result<(), String> {
        let resp = self
            .http
            .get(format!("{}/health", self.base_url))
            .send()
            .await
            .map_err(|e| format!("cannot reach Carbide app: {e}"))?;
        if resp.status().is_success() {
            Ok(())
        } else {
            Err(format!("health check failed: HTTP {}", resp.status()))
        }
    }

    pub async fn post_json<P: Serialize, R: DeserializeOwned>(
        &self,
        path: &str,
        params: &P,
    ) -> Result<R, String> {
        let resp = self
            .http
            .post(format!("{}{}", self.base_url, path))
            .bearer_auth(self.token())
            .json(params)
            .send()
            .await
            .map_err(|e| format!("request failed: {e}"))?;

        let status = resp.status();
        let body = resp
            .text()
            .await
            .map_err(|e| format!("failed to read response: {e}"))?;

        if status.is_success() {
            serde_json::from_str(&body).map_err(|e| format!("invalid JSON response: {e}"))
        } else {
            let err: Result<serde_json::Value, _> = serde_json::from_str(&body);
            match err {
                Ok(v) if v.get("error").is_some() => {
                    Err(v["error"].as_str().unwrap_or(&body).to_string())
                }
                _ => Err(format!("HTTP {}: {}", status, body)),
            }
        }
    }

    /// The app replaces its token at Regenerate while a proxy runs, so a refused
    /// request reads the token file and tries one time more.
    pub async fn post_mcp_raw(&self, body: &str) -> Result<Option<String>, String> {
        let mut resp = self.send_mcp(body).await?;
        if resp.status() == StatusCode::UNAUTHORIZED {
            self.reload_token()?;
            resp = self.send_mcp(body).await?;
        }

        let status = resp.status();
        let body = resp
            .text()
            .await
            .map_err(|e| format!("Carbide closed the connection before it answered: {e}"))?;

        if !status.is_success() {
            return Err(error_field(&body).unwrap_or(format!("MCP HTTP {status}: {body}")));
        }
        Ok(Some(body).filter(|body| !body.is_empty()))
    }

    async fn send_mcp(&self, body: &str) -> Result<Response, String> {
        self.http
            .post(format!("{}{}", self.base_url, MCP_ENDPOINT))
            .bearer_auth(self.token())
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .body(body.to_string())
            .send()
            .await
            .map_err(|e| {
                if e.is_connect() {
                    "Carbide is not running. Start Carbide and try again.".to_string()
                } else {
                    format!("Carbide closed the connection before it answered: {e}")
                }
            })
    }

    fn reload_token(&self) -> Result<(), String> {
        let token = (self.token_source)()?;
        *self.token.write().unwrap_or_else(PoisonError::into_inner) = token;
        Ok(())
    }

    pub async fn post_raw<P: Serialize>(&self, path: &str, params: &P) -> Result<String, String> {
        let resp = self
            .http
            .post(format!("{}{}", self.base_url, path))
            .bearer_auth(self.token())
            .json(params)
            .send()
            .await
            .map_err(|e| format!("request failed: {e}"))?;

        let status = resp.status();
        let body = resp
            .text()
            .await
            .map_err(|e| format!("failed to read response: {e}"))?;

        if status.is_success() {
            Ok(body)
        } else {
            let err: Result<serde_json::Value, _> = serde_json::from_str(&body);
            match err {
                Ok(v) if v.get("error").is_some() => {
                    Err(v["error"].as_str().unwrap_or(&body).to_string())
                }
                _ => Err(format!("HTTP {}: {}", status, body)),
            }
        }
    }
}
