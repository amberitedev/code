use rsfx::import;
use rsfx::rpc::{RpcContext, RpcServerBuilder};

use super::engine_rpcs::{
    FindJavaInstalls, GetJavaVersions, GetSystemMemory, GetSystemMemorySuccess,
    InstallJava, SetJavaVersion,
};
use super::{EngineError, EngineRpcs, Handlers, failed, unary};
use crate::{jre, state};

import!({ JavaVersion } from "@amberite/contracts/engine");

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
    ) -> Result<Vec<JavaVersion>, EngineError> {
        self.host(&call).await?;
        let versions =
            jre::get_java_versions(&self.engine).await.map_err(failed)?;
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
    ) -> Result<(), EngineError> {
        self.host(&call).await?;
        let java = state::JavaVersion {
            parsed_version: java.parsed_version,
            version: java.version,
            architecture: java.architecture,
            path: java.path,
        };
        jre::set_java_version(&self.engine, java)
            .await
            .map_err(failed)
    }

    async fn find_java_installs(
        &self,
        FindJavaInstalls { version }: FindJavaInstalls,
        call: RpcContext,
    ) -> Result<Vec<JavaVersion>, EngineError> {
        self.host(&call).await?;
        let installs = jre::find_filtered_jres(&self.engine, version)
            .await
            .map_err(failed)?;
        Ok(installs.into_iter().map(java_version).collect())
    }

    async fn install_java(
        &self,
        InstallJava { version }: InstallJava,
        call: RpcContext,
    ) -> Result<String, EngineError> {
        self.host(&call).await?;
        let path = jre::auto_install_java(&self.engine, version)
            .await
            .map_err(failed)?;
        Ok(path.to_string_lossy().into_owned())
    }

    async fn get_system_memory(
        &self,
        _: GetSystemMemory,
        call: RpcContext,
    ) -> Result<GetSystemMemorySuccess, EngineError> {
        self.host(&call).await?;
        jre::get_max_memory()
            .await
            .map(GetSystemMemorySuccess)
            .map_err(failed)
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
