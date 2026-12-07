import { metadata } from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'

/** A loader's versions from minecraft-meta. */
export const get_loader_versions = (loader: string) =>
	Local.use((local) => local.call(metadata.GetLoaderManifest, { params: { loader } }))
