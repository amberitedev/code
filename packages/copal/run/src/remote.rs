//! The connection to a server: questions with answers, and events. `Connection.java` is the other
//! end.

#[cfg(windows)]
use std::net::{Ipv4Addr, SocketAddrV4};
use std::{
    collections::HashMap,
    io,
    sync::{Mutex, MutexGuard},
    time::Duration,
};

use rsfx::clock;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    sync::{mpsc, oneshot, watch},
};

/// The kinds of questions.
const STATE: u8 = 1;
const STATS: u8 = 2;
const STACK_TRACE: u8 = 3;
const STOP: u8 = 4;
const RUN: u8 = 5;
const PAUSE_SAVING: u8 = 6;
const RESUME_SAVING: u8 = 7;
#[cfg(windows)]
const OPEN_TCP: u8 = 8;
#[cfg(windows)]
const OPEN_UDP: u8 = 9;

/// The kinds of answers.
const ANSWER: u8 = 1;
const REFUSED: u8 = 2;

/// The kinds of events.
const STATE_IS: u8 = 10;
const PLAYERS_ARE: u8 = 11;
const STATS_ARE: u8 = 12;
const SAVING_IS: u8 = 13;
const PRINTED: u8 = 14;

/// The number and the kind before the content of a message.
const HEAD_BYTES: usize = 5;
const MOST_BYTES: usize = 16 * 1024 * 1024;
/// The server hangs up on a question that is longer.
const MOST_ASKED_BYTES: usize = 1024 * 1024;

/// For what is answered at once, no matter how busy Minecraft is.
const SOON: Option<Duration> = Some(Duration::from_secs(5));

/// Why a running server did not answer.
#[derive(Debug, thiserror::Error)]
pub enum RemoteError {
    /// Minecraft is loading, or this version of it does not fit and never will take commands.
    #[error("{0}")]
    Refused(String),
    /// It is still starting Java, has ended, or is not one of ours.
    #[error("the server is not reachable")]
    Unreachable,
    /// It may still do what you asked, once it is no longer frozen.
    #[error("the server did not answer in time")]
    TimedOut,
    /// The connection broke before the answer, as it does when the server ends.
    #[error("the server is gone")]
    Disconnected,
    /// Everybody is in who can be, or that one address has too many connections.
    #[error("there are too many players")]
    Full,
    /// We could not ask it to connect to us.
    #[error(transparent)]
    Io(#[from] io::Error),
}

type Result<T, E = RemoteError> = std::result::Result<T, E>;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum State {
    Starting,
    Ready,
    /// Somebody stopped it, and it saves its world.
    Stopping,
    /// This is a game, or a Minecraft version that cannot take commands from us. It runs normally
    /// otherwise.
    Misfit(String),
}

/// How a server is doing right now.
#[derive(Clone, Debug, PartialEq)]
pub struct Stats {
    /// The names of everyone online.
    pub players: Vec<String>,
    /// Over the last 5 seconds, and at most 100. 20 when the server keeps up. 0 when it is frozen,
    /// when it has only just started, and when it pauses because nobody is online.
    pub ticks_per_second: f64,
    /// How long the last 100 ticks took on average. More than 50 ms is too slow for 20 a second.
    pub tick_time: Duration,
    /// The longest of the last 100 ticks.
    pub longest_tick: Duration,
    /// Bytes Java uses for the game, including what it will clean up.
    pub memory_used: u64,
    /// Bytes Java may use for the game, as set with `-Xmx`.
    pub memory_limit: u64,
    /// How long Minecraft's main thread has not reacted. A few milliseconds are normal. Minecraft
    /// itself gives up and crashes after 60 seconds, unless `max-tick-time` says otherwise.
    pub frozen_for: Duration,
}

impl State {
    fn from_text(text: &str) -> Self {
        match text {
            "starting" => Self::Starting,
            "ready" => Self::Ready,
            "stopping" => Self::Stopping,
            _ => Self::Misfit(text.trim_start_matches("misfit: ").to_owned()),
        }
    }
}

impl Stats {
    fn from_text(text: &str) -> Option<Self> {
        let mut lines = text.split('\n');
        let mut numbers = lines.next()?.split(' ');
        let ticks_per_second = numbers.next()?.parse().ok()?;
        let mut number = || numbers.next()?.parse().ok();
        Some(Self {
            ticks_per_second,
            tick_time: Duration::from_nanos(number()?),
            longest_tick: Duration::from_nanos(number()?),
            memory_used: number()?,
            memory_limit: number()?,
            frozen_for: Duration::from_nanos(number()?),
            players: lines.map(str::to_owned).collect(),
        })
    }
}

/// Something about a server that is new. It says how that is now, so when you are slow, you only get
/// the latest of each kind.
#[derive(Clone, Debug, PartialEq)]
pub enum Event {
    State(State),
    /// The names of everyone online. Somebody joined or left.
    Players(Vec<String>),
    /// Once a second.
    Stats(Stats),
    SavingPaused,
    SavingResumed,
    /// [`Output`](crate::Output) has something new to read.
    Printed,
}

impl Event {
    /// `None` for one that we do not know.
    fn from_message(kind: u8, content: &str) -> Option<Self> {
        Some(match kind {
            STATE_IS => Self::State(State::from_text(content)),
            PLAYERS_ARE if content.is_empty() => Self::Players(Vec::new()),
            PLAYERS_ARE => {
                Self::Players(content.split('\n').map(str::to_owned).collect())
            }
            STATS_ARE => Self::Stats(Stats::from_text(content)?),
            SAVING_IS if content == "paused" => Self::SavingPaused,
            SAVING_IS => Self::SavingResumed,
            PRINTED => Self::Printed,
            _ => return None,
        })
    }
}

/// The last event of each kind, with its place in the order of all events.
#[derive(Default)]
struct Latest {
    count: u64,
    events: HashMap<u8, (u64, Event)>,
}

/// What a server tells by itself, from [`Server::events`](crate::Server::events). Starts with how
/// everything is now.
pub struct Events {
    latest: watch::Receiver<Latest>,
    seen: u64,
}

impl Events {
    /// Waits for the next one. `None` once the connection is gone: the server ended, or you dropped
    /// your [`Server`](crate::Server). You can drop this halfway without losing one.
    pub async fn next(&mut self) -> Option<Event> {
        loop {
            {
                let latest = self.latest.borrow_and_update();
                let next = latest
                    .events
                    .values()
                    .filter(|(place, _)| *place > self.seen)
                    .min_by_key(|(place, _)| *place);
                if let Some((place, event)) = next {
                    self.seen = *place;
                    return Some(event.clone());
                }
            }
            self.latest.changed().await.ok()?;
        }
    }
}

struct Question {
    kind: u8,
    content: String,
    answer: Answer,
}

/// `Err` with the reason when the server refused.
type Answer = oneshot::Sender<Result<String, String>>;

#[cfg(windows)]
#[derive(Clone, Copy)]
pub enum Through {
    Tcp,
    Udp,
}

/// Any number of questions at once. One that was dropped, or took too long, is still answered, and
/// that answer is thrown away. Dropping this closes the connection.
pub struct Remote {
    questions: mpsc::UnboundedSender<Question>,
    latest: watch::Receiver<Latest>,
}

impl Remote {
    pub fn over(stream: impl AsyncRead + AsyncWrite + Send + 'static) -> Self {
        let (questions, asked) = mpsc::unbounded_channel();
        let (tell, latest) = watch::channel(Latest::default());
        tokio::spawn(serve(stream, asked, tell));
        Self { questions, latest }
    }

    pub fn is_open(&self) -> bool {
        !self.questions.is_closed()
    }

    pub fn events(&self) -> Events {
        Events {
            latest: self.latest.clone(),
            seen: 0,
        }
    }

    /// Runs `command` as the console and returns what Minecraft answers. Waits as long as the
    /// server takes, unless `limit` is given.
    pub async fn run(
        &self,
        command: &str,
        limit: Option<Duration>,
    ) -> Result<String> {
        self.ask(RUN, command, limit).await
    }

    /// `owner` is who may end the pause with `resume_saving`.
    pub async fn pause_saving(
        &self,
        at_most: Duration,
        owner: &str,
    ) -> Result<()> {
        let pause = format!("{} {owner}", most(at_most.as_millis()));
        self.ask(PAUSE_SAVING, &pause, None).await?;
        Ok(())
    }

    /// Ends the pause of `owner`, or anybody's when that is empty.
    pub async fn resume_saving(&self, owner: &str) -> Result<()> {
        self.ask(RESUME_SAVING, owner, None).await?;
        Ok(())
    }

    pub async fn stack_trace(&self) -> Result<String> {
        self.ask(STACK_TRACE, "", SOON).await
    }

    pub async fn stats(&self) -> Result<Stats> {
        let text = self.ask(STATS, "", SOON).await?;
        Stats::from_text(&text).ok_or_else(|| {
            io::Error::other(format!("not the stats of a server: {text}"))
                .into()
        })
    }

    pub async fn state(&self) -> Result<State> {
        Ok(State::from_text(&self.ask(STATE, "", SOON).await?))
    }

    pub async fn stop(&self) -> Result<()> {
        self.ask(STOP, "", SOON).await?;
        Ok(())
    }

    /// Has the server connect one of its own addresses to our pipe, as if somebody came from there.
    #[cfg(windows)]
    pub async fn open(
        &self,
        through: Through,
        pipe: &str,
        from: Ipv4Addr,
        to: SocketAddrV4,
    ) -> Result<()> {
        let kind = match through {
            Through::Tcp => OPEN_TCP,
            Through::Udp => OPEN_UDP,
        };
        self.ask(
            kind,
            &format!("{pipe} {from} {} {}", to.ip(), to.port()),
            SOON,
        )
        .await?;
        Ok(())
    }

    #[cfg(windows)]
    pub async fn gone(&self) {
        self.questions.closed().await;
    }

    async fn ask(
        &self,
        kind: u8,
        content: &str,
        limit: Option<Duration>,
    ) -> Result<String> {
        if content.len() > MOST_ASKED_BYTES {
            return Err(io::Error::from(io::ErrorKind::InvalidInput).into());
        }
        let (answer, answered) = oneshot::channel();
        let question = Question {
            kind,
            content: content.to_owned(),
            answer,
        };
        // Without a connection, this drops the question and with it `answer`.
        let _ = self.questions.send(question);
        let answered = match limit {
            Some(limit) => clock::timeout(limit, answered)
                .await
                .map_err(|_| RemoteError::TimedOut)?,
            None => answered.await,
        };
        answered
            .map_err(|_| RemoteError::Disconnected)?
            .map_err(RemoteError::Refused)
    }
}

/// Runs the connection until either side ends it.
async fn serve(
    stream: impl AsyncRead + AsyncWrite,
    mut asked: mpsc::UnboundedReceiver<Question>,
    tell: watch::Sender<Latest>,
) {
    let (mut reader, mut writer) = tokio::io::split(stream);
    let waiting = Mutex::new(HashMap::new());
    let ask = async {
        let mut number = 0_u32;
        while let Some(question) = asked.recv().await {
            // Events have number 0.
            number = number.checked_add(1).unwrap_or(1);
            waiting_for(&waiting).insert(number, question.answer);
            let message = message(number, question.kind, &question.content)?;
            writer.write_all(&message).await?;
        }
        io::Result::Ok(())
    };
    let hear = async {
        loop {
            let (number, kind, content) = receive(&mut reader).await?;
            match kind {
                ANSWER | REFUSED => {
                    let answer = waiting_for(&waiting).remove(&number);
                    if let Some(answer) = answer {
                        let refused = kind == REFUSED;
                        // Nobody may wait for it any more.
                        let _ = answer.send(if refused {
                            Err(content)
                        } else {
                            Ok(content)
                        });
                    }
                }
                _ => {
                    if let Some(event) = Event::from_message(kind, &content) {
                        tell.send_modify(|latest| {
                            latest.count += 1;
                            latest.events.insert(kind, (latest.count, event));
                        });
                    }
                }
            }
        }
    };
    // Why it ended does not matter: every question without an answer gets to know that it did.
    let _: io::Result<()> = tokio::select! {
        ended = ask => ended,
        ended = hear => ended,
    };
}

fn waiting_for(
    waiting: &Mutex<HashMap<u32, Answer>>,
) -> MutexGuard<'_, HashMap<u32, Answer>> {
    waiting.lock().unwrap_or_else(|error| error.into_inner())
}

/// A length, then what that is the length of: a number, a kind and the content.
fn message(number: u32, kind: u8, content: &str) -> io::Result<Vec<u8>> {
    let length =
        u32::try_from(HEAD_BYTES + content.len()).map_err(io::Error::other)?;
    let mut message = Vec::with_capacity(4 + HEAD_BYTES + content.len());
    message.extend(length.to_be_bytes());
    message.extend(number.to_be_bytes());
    message.push(kind);
    message.extend(content.as_bytes());
    Ok(message)
}

async fn receive(
    reader: &mut (impl AsyncRead + Unpin),
) -> io::Result<(u32, u8, String)> {
    let length = usize::try_from(reader.read_u32().await?)
        .ok()
        .and_then(|length| length.checked_sub(HEAD_BYTES))
        .filter(|length| *length <= MOST_BYTES)
        .ok_or_else(|| io::Error::other("not a message of ours"))?;
    let number = reader.read_u32().await?;
    let kind = reader.read_u8().await?;
    let mut content = vec![0; length];
    reader.read_exact(&mut content).await?;
    Ok((number, kind, String::from_utf8_lossy(&content).into_owned()))
}

/// The most that Java can count to, for when somebody means "no limit".
pub fn most(number: u128) -> i64 {
    number.try_into().unwrap_or(i64::MAX)
}

#[cfg(test)]
pub mod tests {
    use tokio::io::{DuplexStream, duplex};

    use super::*;

    const HOUR: Duration = Duration::from_hours(1);

    /// A connection, and the server's end of it.
    pub fn connected() -> (Remote, DuplexStream) {
        let (ours, theirs) = duplex(1024);
        (Remote::over(ours), theirs)
    }

    /// The next question that the server gets, and its number.
    pub async fn asked(server: &mut DuplexStream) -> (u32, String) {
        let (number, _, content) = receive(server).await.unwrap();
        (number, content)
    }

    pub async fn answer(server: &mut DuplexStream, number: u32, text: &str) {
        tell(server, number, ANSWER, text).await;
    }

    pub async fn refuse(server: &mut DuplexStream, number: u32) {
        tell(server, number, REFUSED, "not now").await;
    }

    async fn tell(
        server: &mut DuplexStream,
        number: u32,
        kind: u8,
        text: &str,
    ) {
        let message = message(number, kind, text).unwrap();
        server.write_all(&message).await.unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn a_server_that_never_answers_is_given_up_on() {
        let (remote, _server) = connected();
        let answer = remote.stats().await;
        assert!(matches!(answer, Err(RemoteError::TimedOut)));
        let answer = remote.state().await;
        assert!(matches!(answer, Err(RemoteError::TimedOut)));
        let answer = remote.run("list", Some(HOUR)).await;
        assert!(matches!(answer, Err(RemoteError::TimedOut)));
    }

    #[tokio::test(start_paused = true)]
    async fn a_command_may_take_as_long_as_it_needs_and_holds_up_nothing() {
        let (remote, mut server) = connected();
        let answers = async {
            let (save, command) = asked(&mut server).await;
            assert_eq!(command, "save-all");
            let (state, _) = asked(&mut server).await;
            answer(&mut server, state, "ready").await;
            clock::sleep(HOUR).await;
            answer(&mut server, save, "all saved").await;
        };
        let (saved, state, ()) =
            tokio::join!(remote.run("save-all", None), remote.state(), answers);
        assert_eq!(saved.unwrap(), "all saved");
        assert_eq!(state.unwrap(), State::Ready);
    }

    #[tokio::test]
    async fn a_dropped_question_does_not_mix_up_the_next_answer() {
        let (remote, mut server) = connected();
        let dropped = tokio::select! {
            answer = remote.run("dropped", None) => panic!("{answer:?}"),
            (number, _) = asked(&mut server) => number,
        };
        let answers = async {
            let (next, _) = asked(&mut server).await;
            answer(&mut server, dropped, "late").await;
            refuse(&mut server, next).await;
        };
        let (next, ()) = tokio::join!(remote.run("next", None), answers);
        let refused = next.unwrap_err();
        assert!(
            matches!(refused, RemoteError::Refused(why) if why == "not now")
        );
    }

    #[tokio::test]
    async fn everyone_hears_how_it_is_now_and_when_the_server_is_gone() {
        let (remote, mut server) = connected();
        let mut early = remote.events();
        tell(&mut server, 0, STATE_IS, "starting").await;
        let starting = Event::State(State::Starting);
        assert_eq!(early.next().await, Some(starting));
        tell(&mut server, 0, PLAYERS_ARE, "Alex").await;
        tell(&mut server, 0, STATE_IS, "ready").await;
        tell(&mut server, 0, PLAYERS_ARE, "Alex\nSteve").await;
        let both = Event::Players(vec!["Alex".into(), "Steve".into()]);
        let mut last = None;
        while last.as_ref() != Some(&both) {
            last = early.next().await;
        }

        // Only the latest of each kind, in the order that they came.
        let mut late = remote.events();
        assert_eq!(late.next().await, Some(Event::State(State::Ready)));
        assert_eq!(late.next().await, Some(both));

        let gone = async {
            asked(&mut server).await;
            drop(server);
        };
        let (answer, ()) = tokio::join!(remote.run("stop", None), gone);
        assert!(matches!(answer, Err(RemoteError::Disconnected)));
        assert_eq!(late.next().await, None);
        assert!(!remote.is_open());
    }
}
