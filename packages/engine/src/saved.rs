//! Answers from the internet, saved in the engine's database, so people still have them offline.

use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, Utc};
use futures::FutureExt;
use futures::future::BoxFuture;
use rsfx::persistence::{
    Persistable, PersistableExit, Persistence, PersistenceStore,
};
use rsfx::request_resolver::{Persisted, persisted};
use rsfx::{Exit, Never, clock};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

/// Which saved answers will do.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Freshness {
    /// Any. An old one is asked for again behind it, and what cannot be asked for is left out.
    #[default]
    Any,
    /// Only one that is not old. Fails when another is needed and cannot be asked for.
    Fresh,
    /// Only one of the last minute, for when a saved one lacks something. Looking again for what
    /// does not exist then asks once a minute, not every time.
    New,
}

const NEW_FOR: Duration = Duration::from_secs(60);

/// An answer, and when it was given.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Dated<T> {
    at: DateTime<Utc>,
    answer: T,
}

impl<T> Dated<T> {
    fn now(answer: T) -> Self {
        let at = clock::now().into();
        Self { at, answer }
    }

    fn is_old(&self, fresh_for: Duration) -> bool {
        let age = DateTime::<Utc>::from(clock::now()) - self.at;
        // A clock that was set back leaves answers from the future.
        age.to_std().is_ok_and(|age| age > fresh_for)
    }
}

type Ask<K, T> =
    dyn Fn(Vec<K>) -> BoxFuture<'static, crate::Result<Vec<T>>> + Send + Sync;
type Resolve<K> =
    dyn Fn(Vec<K>) -> BoxFuture<'static, Vec<PersistableExit<K>>> + Send + Sync;

/// The answers to `K` in one store. Asks for many in one call, and only for those it lacks.
pub(crate) struct Saved<K: Persistable, T> {
    store: PersistenceStore<K>,
    any: Persisted<K, Box<Resolve<K>>>,
    ask: Arc<Ask<K, T>>,
    fresh_for: Duration,
}

impl<K, T> Saved<K, T>
where
    K: Persistable<Success = Dated<T>, Error = Never>
        + Clone
        + Send
        + Sync
        + 'static,
    T: Clone + Serialize + DeserializeOwned + Send + Sync + 'static,
{
    /// An answer is old after `fresh_for`, and deleted after what `keep_for` says of it: `None`
    /// keeps it forever.
    /// `ask` answers every key of its batch, in order.
    pub fn new<Fut>(
        persistence: &Persistence,
        store_id: &str,
        fresh_for: Duration,
        keep_for: impl Fn(&T) -> Option<Duration> + Clone + Send + Sync + 'static,
        ask: impl Fn(Vec<K>) -> Fut + Send + Sync + 'static,
    ) -> Self
    where
        Fut: Future<Output = crate::Result<Vec<T>>> + Send + 'static,
    {
        let ask: Arc<Ask<K, T>> = Arc::new(move |keys| ask(keys).boxed());
        // A failure is not kept, so the old answer stays.
        let time_to_live = move |exit: &PersistableExit<K>, _: &K| match exit {
            Exit::Success { value } => keep_for(&value.answer),
            Exit::Failure { .. } => Some(Duration::ZERO),
        };
        let resolve: Box<Resolve<K>> = Box::new({
            let ask = Arc::clone(&ask);
            let store_id = store_id.to_owned();
            move |keys| {
                let (store_id, asked) = (store_id.clone(), keys.len());
                let answers = ask(keys);
                async move {
                    match answers.await {
                        Ok(answers) => answers
                            .into_iter()
                            .map(|answer| Exit::succeed(Dated::now(answer)))
                            .collect(),
                        Err(error) => {
                            tracing::warn!(
                                "Could not ask for {asked} {store_id}: {error:#}"
                            );
                            let message = error.to_string();
                            (0..asked)
                                .map(|_| Exit::die(message.clone()))
                                .collect()
                        }
                    }
                }
                .boxed()
            }
        });
        Self {
            store: persistence.make(store_id, time_to_live.clone()),
            any: persisted(resolve, persistence, store_id, time_to_live)
                .stale_while_revalidate(move |exit, _| {
                    matches!(exit, Exit::Success { value } if value.is_old(fresh_for))
                }),
            ask,
            fresh_for,
        }
    }

    /// The answer to each of `keys`, in order. Only [`Freshness::Any`] leaves some out.
    pub async fn get(
        &self,
        keys: Vec<K>,
        freshness: Freshness,
    ) -> crate::Result<Vec<Option<T>>> {
        let within = match freshness {
            Freshness::Any => {
                return Ok(answers(
                    self.any.run_all(keys).await.into_iter().map(Some),
                    |_| true,
                ));
            }
            Freshness::Fresh => self.fresh_for,
            Freshness::New => self.fresh_for.min(NEW_FOR),
        };
        let mut answers =
            answers(self.store.get_many(&keys).await?, |answer| {
                !answer.is_old(within)
            });
        let missing: Vec<usize> =
            (0..keys.len()).filter(|&i| answers[i].is_none()).collect();
        if missing.is_empty() {
            return Ok(answers);
        }
        let asked: Vec<K> = missing.iter().map(|&i| keys[i].clone()).collect();
        let new = (self.ask)(asked.clone()).await?;
        for (&i, answer) in missing.iter().zip(&new) {
            answers[i] = Some(answer.clone());
        }
        let new = new
            .into_iter()
            .map(|answer| Exit::succeed(Dated::now(answer)));
        self.store
            .set_many(&asked.into_iter().zip(new).collect::<Vec<_>>())
            .await?;
        Ok(answers)
    }

    /// The saved answer to each of `keys`, in order, however old. Never asks.
    pub async fn stored(&self, keys: &[K]) -> crate::Result<Vec<Option<T>>> {
        Ok(answers(self.store.get_many(keys).await?, |_| true))
    }

    /// Saves `answer` as if it was just given.
    #[cfg(any(test, feature = "testing"))]
    pub async fn save(&self, key: K, answer: T) {
        let answer = Exit::succeed(Dated::now(answer));
        self.store.set_many(&[(key, answer)]).await.unwrap();
    }

    /// Forgets every answer.
    pub async fn clear(&self) -> crate::Result<()> {
        Ok(self.store.clear().await?)
    }
}

fn answers<T>(
    exits: impl IntoIterator<Item = Option<Exit<Dated<T>, Never>>>,
    will_do: impl Fn(&Dated<T>) -> bool,
) -> Vec<Option<T>> {
    exits
        .into_iter()
        .map(|exit| match exit? {
            Exit::Success { value } if will_do(&value) => Some(value.answer),
            _ => None,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use rsfx::persistence::{BackingPersistence, PrimaryKey};

    use super::*;

    const HOUR: Duration = Duration::from_secs(60 * 60);

    #[derive(Clone)]
    struct Name(&'static str);

    impl PrimaryKey for Name {
        fn primary_key(&self) -> String {
            self.0.to_owned()
        }
    }

    impl Persistable for Name {
        type Success = Dated<String>;
        type Error = Never;
    }

    /// A server that answers `<name> <reply>`, or not at all, and remembers what it was asked.
    #[derive(Clone)]
    struct Server {
        reply: Arc<Mutex<Option<&'static str>>>,
        asked: tokio::sync::mpsc::UnboundedSender<Vec<&'static str>>,
    }

    impl Server {
        /// Saved answers to it that are old after `fresh_for`.
        fn saved(
            &self,
            persistence: &Persistence,
            fresh_for: Duration,
        ) -> Saved<Name, String> {
            let server = self.clone();
            Saved::new(
                persistence,
                "names",
                fresh_for,
                |_| None,
                move |names| {
                    let server = server.clone();
                    async move {
                        let names: Vec<_> =
                            names.iter().map(|n: &Name| n.0).collect();
                        server.asked.send(names.clone()).unwrap();
                        let reply = *server.reply.lock().unwrap();
                        let reply =
                            reply.ok_or(crate::ErrorKind::InputError(
                                "no internet".to_owned(),
                            ))?;
                        Ok(names
                            .iter()
                            .map(|n| format!("{n} {reply}"))
                            .collect())
                    }
                },
            )
        }

        fn reply(&self, reply: impl Into<Option<&'static str>>) {
            *self.reply.lock().unwrap() = reply.into();
        }
    }

    type Asked = tokio::sync::mpsc::UnboundedReceiver<Vec<&'static str>>;

    async fn start(dir: &std::path::Path) -> (Server, Asked, Persistence) {
        let (asked, was_asked) = tokio::sync::mpsc::unbounded_channel();
        let reply = Arc::new(Mutex::new(Some("1")));
        let db = crate::state::db::open_in(dir).await;
        let backing = BackingPersistence::sql(db).await.unwrap();
        (
            Server { reply, asked },
            was_asked,
            Persistence::new(backing),
        )
    }

    async fn get(
        saved: &Saved<Name, String>,
        names: &[&'static str],
        freshness: Freshness,
    ) -> crate::Result<Vec<Option<String>>> {
        let names = names.iter().map(|&name| Name(name)).collect();
        saved.get(names, freshness).await
    }

    fn some<const N: usize>(answers: [&str; N]) -> Vec<Option<String>> {
        answers.map(|answer| Some(answer.to_owned())).into()
    }

    #[tokio::test]
    async fn asks_once_for_the_ones_it_lacks() {
        let dir = tempfile::tempdir().unwrap();
        let (server, mut asked, persistence) = start(dir.path()).await;
        let saved = server.saved(&persistence, HOUR);
        for freshness in [Freshness::Any, Freshness::Fresh] {
            saved.clear().await.unwrap();
            get(&saved, &["b"], freshness).await.unwrap();
            server.reply("2");
            assert_eq!(
                get(&saved, &["a", "b", "c"], freshness).await.unwrap(),
                some(["a 2", "b 1", "c 2"])
            );
            server.reply("1");
            assert_eq!(asked.recv().await.unwrap(), ["b"]);
            assert_eq!(asked.recv().await.unwrap(), ["a", "c"]);
        }
        get(&saved, &["a", "b", "c"], Freshness::Fresh)
            .await
            .unwrap();
        assert!(asked.is_empty());
    }

    #[tokio::test]
    async fn an_old_answer_does_at_once_and_is_asked_for_again() {
        let dir = tempfile::tempdir().unwrap();
        let (server, mut asked, persistence) = start(dir.path()).await;
        let old = server.saved(&persistence, Duration::ZERO);
        get(&old, &["a"], Freshness::New).await.unwrap();
        asked.recv().await.unwrap();

        server.reply(None);
        assert_eq!(
            get(&old, &["a"], Freshness::Any).await.unwrap(),
            some(["a 1"])
        );
        asked.recv().await.unwrap();
        // Without internet the old answer stays, a new one is missed, and `Fresh` fails.
        assert_eq!(
            get(&old, &["a", "b"], Freshness::Any).await.unwrap(),
            [Some("a 1".to_owned()), None]
        );
        for freshness in [Freshness::Fresh, Freshness::New] {
            assert!(get(&old, &["a"], freshness).await.is_err());
        }

        server.reply("2");
        assert_eq!(
            get(&old, &["a"], Freshness::Fresh).await.unwrap(),
            some(["a 2"])
        );
    }

    #[tokio::test]
    async fn new_asks_again_only_after_a_minute_and_saves_it() {
        let dir = tempfile::tempdir().unwrap();
        let (server, _asked, persistence) = start(dir.path()).await;
        let saved = server.saved(&persistence, HOUR);
        get(&saved, &["a"], Freshness::Any).await.unwrap();
        server.reply("2");
        assert_eq!(
            get(&saved, &["a"], Freshness::New).await.unwrap(),
            some(["a 1"])
        );

        let two_minutes_ago = Dated {
            at: DateTime::<Utc>::from(clock::now()) - 2 * NEW_FOR,
            answer: "a 1".to_owned(),
        };
        saved
            .store
            .set_many(&[(Name("a"), Exit::succeed(two_minutes_ago))])
            .await
            .unwrap();
        for freshness in [Freshness::New, Freshness::Any] {
            assert_eq!(
                get(&saved, &["a"], freshness).await.unwrap(),
                some(["a 2"])
            );
        }
    }
}
