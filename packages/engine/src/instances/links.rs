//! Which servers belong to a player's instance.

pub(crate) mod rows;

use rsfx::sql::SqlError;
use rsfx::sql_sqlite::SqliteClient;

use crate::changes;

/// Why an instance's servers keep it from a change, or a link is not made.
#[derive(Debug, thiserror::Error)]
pub enum LinkError {
    #[error("the instance has servers: delete or unlink them first")]
    HasServers,
    #[error("only a server links to an instance")]
    NotAServer,
    #[error("a server links only to a player's instance")]
    NotAClient,
    #[error("there is no instance {0}")]
    NoInstance(String),
    #[error(transparent)]
    Database(#[from] SqlError),
}

pub struct Links {
    pool: SqliteClient,
}

impl Links {
    pub(crate) fn new(pool: SqliteClient) -> Self {
        Self { pool }
    }

    /// Links the server to a player's instance, which cannot be deleted while it has servers.
    pub async fn link(
        &self,
        server_id: &str,
        instance_id: &str,
    ) -> Result<(), LinkError> {
        self.set_parent(server_id, Some(instance_id)).await
    }

    /// Lets the server stand alone, with everything in it as it is.
    pub async fn unlink(&self, server_id: &str) -> Result<(), LinkError> {
        self.set_parent(server_id, None).await
    }

    /// Fails with [`LinkError::HasServers`] while servers are linked to the instance.
    pub(crate) async fn ensure_no_servers(
        &self,
        instance_id: &str,
    ) -> Result<(), LinkError> {
        if rows::has_servers(instance_id, &self.pool).await? {
            return Err(LinkError::HasServers);
        }
        Ok(())
    }

    async fn set_parent(
        &self,
        server_id: &str,
        parent_id: Option<&str>,
    ) -> Result<(), LinkError> {
        if !self.is_server(server_id).await? {
            return Err(LinkError::NotAServer);
        }
        if let Some(parent) = parent_id
            && self.is_server(parent).await?
        {
            return Err(LinkError::NotAClient);
        }
        let before = rows::parent(server_id, &self.pool).await?;
        rows::set_parent(server_id, parent_id, &self.pool).await?;
        for id in [Some(server_id), before.as_deref(), parent_id]
            .into_iter()
            .flatten()
        {
            changes::instance(&self.pool, id);
        }
        Ok(())
    }

    async fn is_server(&self, id: &str) -> Result<bool, LinkError> {
        rows::is_server(id, &self.pool)
            .await?
            .ok_or_else(|| LinkError::NoInstance(id.to_owned()))
    }
}
