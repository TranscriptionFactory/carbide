use futures_util::future::join_all;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::Mutex;

use super::client::ExternalMcpClient;
use super::types::{ExternalMcpConfig, ExternalMcpError, ExternalMcpStatus};

pub struct ExternalMcpState {
    clients: Arc<Mutex<HashMap<String, Arc<ExternalMcpClient>>>>,
}

impl Default for ExternalMcpState {
    fn default() -> Self {
        Self {
            clients: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

impl ExternalMcpState {
    pub async fn start(
        &self,
        server_id: String,
        config: ExternalMcpConfig,
    ) -> Result<(), ExternalMcpError> {
        let (client, startup) = {
            let mut clients = self.clients.lock().await;
            if clients.get(&server_id).is_some_and(|c| c.is_alive()) {
                return Err(ExternalMcpError::AlreadyRunning(server_id));
            }
            let (client, startup) = ExternalMcpClient::spawn(config);
            let client = Arc::new(client);
            clients.insert(server_id.clone(), client.clone());
            (client, startup)
        };

        let result = client.finish_startup(startup).await;
        if result.is_err() {
            self.remove_client(&server_id, &client).await;
        }
        result
    }

    /// Another start can own the id by now, so only this client is removed.
    async fn remove_client(&self, server_id: &str, client: &Arc<ExternalMcpClient>) {
        let mut clients = self.clients.lock().await;
        if clients.get(server_id).is_some_and(|c| Arc::ptr_eq(c, client)) {
            clients.remove(server_id);
        }
    }

    pub async fn stop(&self, server_id: &str) -> Result<(), ExternalMcpError> {
        let client = self
            .clients
            .lock()
            .await
            .remove(server_id)
            .ok_or_else(|| ExternalMcpError::ServerNotFound(server_id.to_string()))?;
        client.stop().await;
        Ok(())
    }

    pub async fn call_tool(
        &self,
        server_id: &str,
        tool_name: &str,
        arguments: serde_json::Value,
    ) -> Result<serde_json::Value, ExternalMcpError> {
        let client = self
            .clients
            .lock()
            .await
            .get(server_id)
            .cloned()
            .ok_or_else(|| ExternalMcpError::ServerNotFound(server_id.to_string()))?;
        client.call_tool(tool_name, arguments).await
    }

    pub async fn status(&self, server_id: &str) -> ExternalMcpStatus {
        let clients = self.clients.lock().await;
        match clients.get(server_id) {
            Some(client) if client.is_alive() => match client.tool_count() {
                Some(tool_count) => ExternalMcpStatus::Running { tool_count },
                None => ExternalMcpStatus::Starting,
            },
            Some(_) => ExternalMcpStatus::Error {
                message: "Process exited".to_string(),
            },
            None => ExternalMcpStatus::Stopped,
        }
    }

    pub async fn shutdown(&self) {
        let clients: Vec<_> = self.clients.lock().await.drain().collect();
        join_all(clients.into_iter().map(|(id, client)| async move {
            log::info!("Shutting down external MCP server: {}", id);
            client.stop().await;
        }))
        .await;
    }
}
