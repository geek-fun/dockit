//! SSH forwarding primitives shared by the suite's tunnel managers and terminal sessions.
//! Keep this file, socks5.rs and http_proxy.rs synchronized across the three apps.

use std::{
    collections::HashMap,
    io,
    net::SocketAddr,
    pin::Pin,
    sync::{Arc, Mutex},
    task::{Context, Poll},
    time::Duration,
};

use russh::{
    client::{Handle, Handler, Msg},
    Channel, ChannelStream,
};
use serde::{Deserialize, Serialize};
use tokio::{
    io::{AsyncRead, AsyncWrite, ReadBuf},
    net::{TcpListener, TcpStream},
    sync::mpsc,
    task::{JoinHandle, JoinSet},
    time::timeout,
};

use super::{
    http_proxy::handle_http_connect_conn,
    socks5::{handle_socks5_conn, DuplexStream, OutboundFn},
};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

pub async fn direct_channel<H: Handler>(
    ssh: &Handle<H>,
    host: &str,
    port: u16,
    origin: SocketAddr,
) -> Result<Channel<Msg>, russh::Error> {
    ssh.channel_open_direct_tcpip(
        host,
        u32::from(port),
        origin.ip().to_string(),
        u32::from(origin.port()),
    )
    .await
}

pub fn local_origin() -> SocketAddr {
    SocketAddr::from(([127, 0, 0, 1], 0))
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Local,
    Remote,
    Socks5,
    HttpConnect,
}

pub struct Rule {
    pub mode: Mode,
    pub listen: SocketAddr,
    pub target: Option<(String, u16)>,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Traffic {
    pub bytes: u64,
    pub error: Option<String>,
}

type Counters = Arc<Mutex<Traffic>>;

struct Metered(Box<dyn DuplexStream>, Counters);

impl AsyncRead for Metered {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buffer: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let before = buffer.filled().len();
        let result = Pin::new(&mut *self.0).poll_read(cx, buffer);
        self.1.lock().unwrap().bytes += (buffer.filled().len() - before) as u64;
        result
    }
}

impl AsyncWrite for Metered {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        data: &[u8],
    ) -> Poll<io::Result<usize>> {
        let result = Pin::new(&mut *self.0).poll_write(cx, data);
        if let Poll::Ready(Ok(written)) = result {
            self.1.lock().unwrap().bytes += written as u64;
        }
        result
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut *self.0).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut *self.0).poll_shutdown(cx)
    }
}

type Incoming = mpsc::Sender<ChannelStream<Msg>>;

/// A connection's handler only accepts forwarded-tcpip channels for its own active listeners.
#[derive(Clone, Default)]
pub struct RemoteRoutes(Arc<Mutex<HashMap<SocketAddr, Incoming>>>);

impl RemoteRoutes {
    pub fn dispatch(&self, address: &str, port: u32, channel: Channel<Msg>) -> bool {
        let Ok(port) = u16::try_from(port) else {
            return false;
        };
        let Ok(ip) = address.parse() else {
            return false;
        };
        let routes = self.0.lock().unwrap();
        let Some(slot) = routes
            .get(&SocketAddr::new(ip, port))
            .and_then(|route| route.try_reserve().ok())
        else {
            return false;
        };
        slot.send(channel.into_stream());
        true
    }
}

pub struct RunningTunnel {
    pub listen: SocketAddr,
    counters: Counters,
    task: JoinHandle<()>,
    remote: Option<RemoteRoutes>,
}

impl RunningTunnel {
    pub fn traffic(&self) -> Traffic {
        self.counters.lock().unwrap().clone()
    }

    pub fn is_running(&self) -> bool {
        !self.task.is_finished()
    }

    pub async fn stop<H: Handler>(&mut self, ssh: &Handle<H>) -> Result<(), String> {
        if self.remote.is_some() {
            let result = timeout(
                REQUEST_TIMEOUT,
                ssh.cancel_tcpip_forward(
                    self.listen.ip().to_string(),
                    u32::from(self.listen.port()),
                ),
            )
            .await;
            if !matches!(result, Ok(Ok(()))) && !ssh.is_closed() {
                return Err("FORWARD_REMOTE_CANCEL_FAILED".into());
            }
            if let Some(routes) = self.remote.take() {
                routes.0.lock().unwrap().remove(&self.listen);
            }
        }
        self.task.abort();
        let _ = (&mut self.task).await;
        Ok(())
    }
}

impl Drop for RunningTunnel {
    fn drop(&mut self) {
        if let Some(routes) = &self.remote {
            routes.0.lock().unwrap().remove(&self.listen);
        }
        self.task.abort();
    }
}

pub async fn start<H: Handler + 'static>(
    ssh: Arc<Handle<H>>,
    routes: RemoteRoutes,
    rule: Rule,
) -> Result<RunningTunnel, String> {
    let counters = Counters::default();
    let (listen, task, remote) = if rule.mode == Mode::Remote {
        let (host, port) = rule.target.ok_or("FORWARD_INVALID")?;
        let address = rule.listen.ip().to_string();
        let requested = u32::from(rule.listen.port());
        let allocated = match timeout(REQUEST_TIMEOUT, ssh.tcpip_forward(address, requested)).await
        {
            Ok(Ok(allocated)) => allocated,
            Ok(Err(error)) => return Err(format!("FORWARD_REMOTE_BIND: {error}")),
            Err(_) => {
                // After an unanswered request only ending the SSH connection guarantees
                // that a listener the server may have opened is released.
                let _ = ssh
                    .disconnect(russh::Disconnect::ByApplication, "", "en")
                    .await;
                return Err("FORWARD_REMOTE_TIMEOUT".into());
            }
        };
        let actual = if requested == 0 { allocated } else { requested };
        let actual = u16::try_from(actual)
            .ok()
            .filter(|port| *port != 0)
            .ok_or("FORWARD_REMOTE_BIND")?;
        let listen = SocketAddr::new(rule.listen.ip(), actual);
        let (send, receive) = mpsc::channel(32);
        routes.0.lock().unwrap().insert(listen, send);
        let task = tokio::spawn(remote_loop(receive, (host, port), counters.clone()));
        (listen, task, Some(routes))
    } else {
        let listener = TcpListener::bind(rule.listen).await.map_err(|error| {
            if error.kind() == io::ErrorKind::AddrInUse {
                format!("FORWARD_PORT_IN_USE: {}", rule.listen)
            } else {
                format!("FORWARD_LOCAL_BIND: {error}")
            }
        })?;
        let listen = listener
            .local_addr()
            .map_err(|error| format!("FORWARD_LOCAL_BIND: {error}"))?;
        let task = tokio::spawn(local_loop(listener, ssh, rule, counters.clone()));
        (listen, task, None)
    };
    Ok(RunningTunnel {
        listen,
        counters,
        task,
        remote,
    })
}

async fn local_loop<H: Handler + 'static>(
    listener: TcpListener,
    ssh: Arc<Handle<H>>,
    rule: Rule,
    counters: Counters,
) {
    let mut clients = JoinSet::new();
    loop {
        tokio::select! {
            _ = clients.join_next(), if !clients.is_empty() => {}
            accepted = listener.accept() => match accepted {
                Ok((socket, origin)) => {
                    let ssh = ssh.clone();
                    let target = rule.target.clone();
                    let counters = counters.clone();
                    clients.spawn(async move {
                        let meter = counters.clone();
                        let outbound: OutboundFn = Arc::new(move |host, port| {
                            let (ssh, counters, host) = (ssh.clone(), meter.clone(), host.to_owned());
                            Box::pin(async move {
                                let channel = direct_channel(&ssh, &host, port, origin).await
                                    .map_err(|error| error.to_string())?;
                                Ok(Box::new(Metered(Box::new(channel.into_stream()), counters)) as Box<dyn DuplexStream>)
                            })
                        });
                        let result = match rule.mode {
                            Mode::Local => match target {
                                Some((host, port)) => relay_local(socket, outbound, &host, port).await,
                                None => Err("FORWARD_INVALID".into()),
                            },
                            Mode::Socks5 => handle_socks5_conn(socket, &outbound).await,
                            Mode::HttpConnect => handle_http_connect_conn(socket, &outbound).await,
                            Mode::Remote => unreachable!(),
                        };
                        report(&counters, result);
                    });
                }
                Err(error) => {
                    report(&counters, Err(error.to_string()));
                    return;
                }
            },
        }
    }
}

async fn relay_local(
    mut socket: TcpStream,
    outbound: OutboundFn,
    host: &str,
    port: u16,
) -> Result<(), String> {
    let mut upstream = outbound(host, port).await?;
    tokio::io::copy_bidirectional(&mut socket, &mut upstream)
        .await
        .map(|_| ())
        .map_err(|error| error.to_string())
}

async fn remote_loop(
    mut incoming: mpsc::Receiver<ChannelStream<Msg>>,
    target: (String, u16),
    counters: Counters,
) {
    let mut clients = JoinSet::new();
    loop {
        tokio::select! {
            _ = clients.join_next(), if !clients.is_empty() => {}
            incoming = incoming.recv() => {
                let Some(mut stream) = incoming else { return };
                let (target, counters) = (target.clone(), counters.clone());
                clients.spawn(async move {
                    let result = match TcpStream::connect((target.0.as_str(), target.1)).await {
                        Ok(socket) => {
                            let mut socket = Metered(Box::new(socket), counters.clone());
                            tokio::io::copy_bidirectional(&mut stream, &mut socket).await
                                .map(|_| ()).map_err(|error| error.to_string())
                        }
                        Err(error) => Err(error.to_string()),
                    };
                    report(&counters, result);
                });
            }
        }
    }
}

fn report(counters: &Counters, result: Result<(), String>) {
    counters.lock().unwrap().error = result.err();
}
