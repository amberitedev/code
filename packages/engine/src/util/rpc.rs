use crate::Result;
use crate::prelude::tcp_listen_any_loopback;
use anyhow::{Context, anyhow, bail};
use futures::stream::FuturesUnordered;
use futures::{SinkExt, StreamExt};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot};
use tokio::task::AbortHandle;
use tokio_util::codec::{Decoder, LinesCodec, LinesCodecError};
use uuid::Uuid;

type HandlerFuture = Pin<Box<dyn Send + Future<Output = Result<Value>>>>;
type HandlerMethod = Box<dyn Send + Sync + Fn(Vec<Value>) -> HandlerFuture>;
type HandlerMap = HashMap<&'static str, HandlerMethod>;
type WaitingResponsesMap =
    Arc<Mutex<HashMap<Uuid, oneshot::Sender<Result<Value>>>>>;

const TOKEN_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_STRANGERS: usize = 16;

pub struct RpcServerBuilder {
    handlers: HandlerMap,
}

impl Default for RpcServerBuilder {
    fn default() -> Self {
        Self::new()
    }
}

impl RpcServerBuilder {
    pub fn new() -> Self {
        Self {
            handlers: HashMap::new(),
        }
    }

    // We'll use this function in the future. Please remove this #[allow] when we do.
    #[allow(dead_code)]
    pub fn handler(
        mut self,
        function_name: &'static str,
        handler: HandlerMethod,
    ) -> Self {
        self.handlers.insert(function_name, Box::new(handler));
        self
    }

    pub async fn launch(self) -> Result<RpcServer> {
        let socket = tcp_listen_any_loopback()
            .await
            .context("binding rpc server socket")?;
        let address = socket.local_addr()?;
        tracing::info!(%address, "Minecraft launcher RPC server listening");
        let token = Uuid::new_v4();
        let (message_sender, message_receiver) = mpsc::unbounded_channel();
        let waiting_responses = Arc::new(Mutex::new(HashMap::new()));

        let join_handle = {
            let waiting_responses = waiting_responses.clone();
            tokio::spawn(async move {
                let mut server = RunningRpcServer {
                    message_receiver,
                    handlers: self.handlers,
                    waiting_responses: waiting_responses.clone(),
                };
                if let Err(e) = server.run(socket, token).await {
                    tracing::error!("Failed to run RPC server: {e}");
                }
                waiting_responses.lock().unwrap().clear();
            })
        };
        Ok(RpcServer {
            address,
            token,
            message_sender,
            waiting_responses,
            abort_handle: join_handle.abort_handle(),
        })
    }
}

#[derive(Debug, Clone)]
pub struct RpcServer {
    address: SocketAddr,
    token: Uuid,
    message_sender: mpsc::UnboundedSender<RpcMessage>,
    waiting_responses: WaitingResponsesMap,
    abort_handle: AbortHandle,
}

impl RpcServer {
    pub fn address(&self) -> SocketAddr {
        self.address
    }

    /// What the game has to say first, and a line break.
    pub fn token(&self) -> Uuid {
        self.token
    }

    pub async fn call_method<R: DeserializeOwned>(
        &self,
        method: &str,
    ) -> Result<R> {
        self.call_method_any(method, vec![]).await
    }

    pub async fn call_method_2<R: DeserializeOwned>(
        &self,
        method: &str,
        arg1: impl Serialize,
        arg2: impl Serialize,
    ) -> Result<R> {
        self.call_method_any(
            method,
            vec![serde_json::to_value(arg1)?, serde_json::to_value(arg2)?],
        )
        .await
    }

    async fn call_method_any<R: DeserializeOwned>(
        &self,
        method: &str,
        args: Vec<Value>,
    ) -> Result<R> {
        if self.message_sender.is_closed() {
            bail!("rpc connection closed");
        }

        let id = Uuid::new_v4();
        let (send, recv) = oneshot::channel();
        self.waiting_responses.lock().unwrap().insert(id, send);

        let message = RpcMessage {
            id,
            body: RpcMessageBody::Call {
                method: method.to_owned(),
                args,
            },
        };
        if self.message_sender.send(message).is_err() {
            self.waiting_responses.lock().unwrap().remove(&id);
            bail!("rpc connection closed while sending");
        }

        tracing::debug!(%id, %method, "waiting for Minecraft launcher RPC response");
        let Ok(result) = recv.await else {
            self.waiting_responses.lock().unwrap().remove(&id);
            bail!("rpc connection closed while waiting for response");
        };
        let value = result.context(format!("calling rpc method {method}"))?;
        serde_json::from_value(value)
            .context(format!("parsing rpc method {method} response"))
    }
}

impl Drop for RpcServer {
    fn drop(&mut self) {
        self.abort_handle.abort();
    }
}

struct RunningRpcServer {
    message_receiver: mpsc::UnboundedReceiver<RpcMessage>,
    handlers: HandlerMap,
    waiting_responses: WaitingResponsesMap,
}

impl RunningRpcServer {
    async fn run(&mut self, listener: TcpListener, token: Uuid) -> Result<()> {
        // Any program on this computer can connect, and so can another game's sandbox. They are heard
        // beside each other, so that a silent one does not keep the game waiting.
        let expected = format!("{token}\n").into_bytes();
        let mut strangers = FuturesUnordered::new();
        let socket = loop {
            tokio::select! {
                accepted = listener.accept(), if strangers.len() < MAX_STRANGERS => {
                    let (mut socket, peer_address) = match accepted {
                        Ok(accepted) => accepted,
                        Err(error) => {
                            // Usually temporary, such as one that left again.
                            tracing::warn!("Could not accept a connection: {error}");
                            tokio::time::sleep(Duration::from_millis(50)).await;
                            continue;
                        }
                    };
                    let expected = &expected;
                    strangers.push(async move {
                        let mut said = vec![0; expected.len()];
                        let read = tokio::time::timeout(
                            TOKEN_TIMEOUT,
                            socket.read_exact(&mut said),
                        )
                        .await;
                        let knows = matches!(read, Ok(Ok(_))) && said == *expected;
                        (knows.then_some(socket), peer_address)
                    });
                }
                Some((socket, peer_address)) = strangers.next() => {
                    if let Some(socket) = socket {
                        tracing::info!(%peer_address, "Minecraft launcher RPC client connected");
                        break socket;
                    }
                    tracing::warn!(%peer_address, "Turned away a program that is not the game");
                }
            }
        };
        drop(strangers);

        let mut socket = LinesCodec::new().framed(socket);
        loop {
            let to_send = tokio::select! {
                message = self.message_receiver.recv() => {
                    if message.is_none() {
                        break;
                    }
                    message
                },
                // The sandbox of the game lets it connect here for as long as it runs, so no other
                // program may get this port.
                Ok(_) = listener.accept() => None,
                message = socket.next() => {
                    let message: RpcMessage = match message {
                        None => break,
                        Some(Ok(message)) => serde_json::from_str(&message)?,
                        Some(Err(LinesCodecError::Io(e))) => Err(e)?,
                        Some(Err(LinesCodecError::MaxLineLengthExceeded)) => unreachable!(),
                    };
                    self.handle_message(message).await?
                },
            };
            if let Some(message) = to_send {
                let json = serde_json::to_string(&message)?;
                match socket.send(json).await {
                    Ok(()) => {}
                    Err(LinesCodecError::Io(e)) => Err(e)?,
                    Err(LinesCodecError::MaxLineLengthExceeded) => {
                        unreachable!()
                    }
                };
            }
        }
        Ok(())
    }

    async fn handle_message(
        &self,
        message: RpcMessage,
    ) -> Result<Option<RpcMessage>> {
        if let RpcMessageBody::Call { method, args } = message.body {
            let response = match self.handlers.get(method.as_str()) {
                Some(handler) => match handler(args).await {
                    Ok(result) => RpcMessageBody::Respond { response: result },
                    Err(e) => RpcMessageBody::Error {
                        error: e.to_string(),
                    },
                },
                None => RpcMessageBody::Error {
                    error: format!("Unknown theseus RPC method {method}"),
                },
            };
            Ok(Some(RpcMessage {
                id: message.id,
                body: response,
            }))
        } else if let Some(sender) =
            self.waiting_responses.lock().unwrap().remove(&message.id)
        {
            let _ = sender.send(match message.body {
                RpcMessageBody::Respond { response } => Ok(response),
                RpcMessageBody::Error { error } => Err(anyhow!(error)),
                _ => unreachable!(),
            });
            Ok(None)
        } else {
            Ok(None)
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct RpcMessage {
    id: Uuid,
    #[serde(flatten)]
    body: RpcMessageBody,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(untagged)]
enum RpcMessageBody {
    Call {
        method: String,
        args: Vec<Value>,
    },
    Respond {
        #[serde(default, skip_serializing_if = "Value::is_null")]
        response: Value,
    },
    Error {
        error: String,
    },
}

#[cfg(test)]
mod tests {
    use tokio::io::AsyncWriteExt;
    use tokio::net::TcpStream;

    use super::*;

    #[tokio::test]
    async fn only_the_game_gets_the_launchers_messages() {
        let server = RpcServerBuilder::new().launch().await.unwrap();
        let mut stranger = TcpStream::connect(server.address()).await.unwrap();
        let guess = format!("{}\n", Uuid::new_v4());
        stranger.write_all(guess.as_bytes()).await.unwrap();
        let _silent = TcpStream::connect(server.address()).await.unwrap();

        let mut game = TcpStream::connect(server.address()).await.unwrap();
        let token = format!("{}\n", server.token());
        game.write_all(token.as_bytes()).await.unwrap();
        let answer = async {
            let mut game = LinesCodec::new().framed(game);
            let call = game.next().await.unwrap().unwrap();
            assert!(call.contains("launch"), "{call}");
            let RpcMessage { id, .. } = serde_json::from_str(&call).unwrap();
            let response = RpcMessageBody::Respond {
                response: Value::Null,
            };
            let done = RpcMessage { id, body: response };
            game.send(serde_json::to_string(&done).unwrap())
                .await
                .unwrap();
            game
        };
        let launch =
            async { tokio::join!(server.call_method::<()>("launch"), answer) };
        let (launched, _game) = tokio::time::timeout(TOKEN_TIMEOUT / 2, launch)
            .await
            .expect("a silent program does not keep the game waiting");
        launched.unwrap();

        let mut heard = String::new();
        stranger.read_to_string(&mut heard).await.unwrap();
        assert_eq!(heard, "");
    }
}
