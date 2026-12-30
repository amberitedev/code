use rsfx::import;
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};

use super::engine_rpcs::{
    FindJavaInstalls, FindJavaInstallsError, GetJavaVersions,
    GetJavaVersionsError, GetSystemMemory, GetSystemMemoryError,
    GetSystemMemorySuccess, InstallJava, InstallJavaError, SetJavaVersion,
    SetJavaVersionError,
};
use super::shared::{cause, die, fail};
use super::{EngineRpcs, Handlers, unary};
use crate::games::JavaProgress;
use crate::{jre, state};

import!({
    JavaDownloadFailed, JavaNotAvailable, JavaVersion
} from "@amberite/contracts/engine");

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    unary!(
        builder,
        rpc,
        [
            get_java_versions,
            set_java_version,
            find_java_installs,
            install_java,
            get_system_memory,
        ]
    )
}

impl Handlers {
    async fn get_java_versions(
        &self,
        _: GetJavaVersions,
        call: RpcContext,
    ) -> Result<Vec<JavaVersion>, Failure<GetJavaVersionsError>> {
        self.on_host(&call).await?;
        let versions = self
            .engine
            .games
            .java_versions()
            .await
            .map_err(|error| die(format!("{error:#}")))?;
        let mut versions: Vec<_> = versions
            .into_iter()
            .map(|(_, java)| java_version(java))
            .collect();
        versions.sort_by_key(|java| java.parsed_version);
        Ok(versions)
    }

    async fn set_java_version(
        &self,
        SetJavaVersion { java }: SetJavaVersion,
        call: RpcContext,
    ) -> Result<(), Failure<SetJavaVersionError>> {
        self.on_host(&call).await?;
        let java = state::JavaVersion {
            parsed_version: java.parsed_version,
            version: java.version,
            architecture: java.architecture,
            path: java.path,
        };
        self.engine
            .games
            .keep_java(&java)
            .await
            .map_err(|error| die(format!("{error:#}")))
    }

    async fn find_java_installs(
        &self,
        FindJavaInstalls { version }: FindJavaInstalls,
        call: RpcContext,
    ) -> Result<Vec<JavaVersion>, Failure<FindJavaInstallsError>> {
        self.on_host(&call).await?;
        let installs = self
            .engine
            .games
            .find_java(version)
            .await
            .map_err(|error| die(format!("{error:#}")))?;
        Ok(installs.into_iter().map(java_version).collect())
    }

    async fn install_java(
        &self,
        InstallJava { version }: InstallJava,
        call: RpcContext,
    ) -> Result<String, Failure<InstallJavaError>> {
        self.on_host(&call).await?;
        let java = self
            .engine
            .games
            .install_java(version, JavaProgress::LoadingBar)
            .await
            .map_err(|error| install_failure(version, error))?;
        Ok(java.path)
    }

    async fn get_system_memory(
        &self,
        _: GetSystemMemory,
        call: RpcContext,
    ) -> Result<GetSystemMemorySuccess, Failure<GetSystemMemoryError>> {
        self.on_host(&call).await?;
        jre::get_max_memory()
            .await
            .map(GetSystemMemorySuccess)
            .map_err(|error| die(format!("{error:#}")))
    }
}

fn java_version(java: state::JavaVersion) -> JavaVersion {
    JavaVersion {
        parsed_version: java.parsed_version,
        version: java.version,
        architecture: java.architecture,
        path: java.path,
    }
}

/// An install that failed: no package for this computer, the network, or something else.
fn install_failure<E>(version: u32, error: crate::Error) -> Failure<E>
where
    E: From<JavaNotAvailable> + From<JavaDownloadFailed>,
{
    if let Some(copal_run::JavaError::NoJava(_)) = error.downcast_ref() {
        fail(JavaNotAvailable { version })
    } else if crate::error_code(&error) == "network_error" {
        fail(JavaDownloadFailed {
            version,
            cause: cause(&error),
        })
    } else {
        die(format!("{error:#}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ErrorKind;

    // Azul's answer and the network cannot be made to fail on demand, so the mapping is tested
    // here, as the engine raises them.
    #[test]
    fn an_install_fails_as_the_call_declares() {
        use super::super::engine_rpcs::InstallJavaError as Error;

        let none = crate::Error::from(copal_run::JavaError::NoJava(99))
            .context("no package");
        assert!(matches!(
            install_failure::<Error>(99, none),
            Failure::Fail(Error::JavaNotAvailable(JavaNotAvailable {
                version: 99
            }))
        ));
        let down = crate::Error::from(copal_run::JavaError::Download(
            "cut off".into(),
        ));
        assert!(matches!(
            install_failure::<Error>(21, down),
            Failure::Fail(Error::JavaDownloadFailed(_))
        ));
        let broken = crate::Error::from(ErrorKind::InputError("x".into()));
        assert!(matches!(
            install_failure::<Error>(21, broken),
            Failure::Die(_)
        ));
    }
}
