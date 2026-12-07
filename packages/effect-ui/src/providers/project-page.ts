import type { ApiCallError } from '@amberite/shared/errors'
import { Context, type Effect } from 'effect'

export const PROJECT_DEP_MARKER_QUERY = { dep: '1' } as const

export type CdnDownloadReason = 'standalone' | 'dependency'

/**
 * Project page capability contract (`provideProjectPageContext` / `injectProjectPageContext`).
 * Data fields are typed structurally so `effect-ui` stays independent of `@modrinth/api-client`.
 */
export interface ProjectPageContext<
	TProjectV2 = Record<string, unknown>,
	TProjectV3 = Record<string, unknown>,
	TMember = Record<string, unknown>,
	TOrg = Record<string, unknown>,
	TValidation = Record<string, unknown>,
	TVersion = Record<string, unknown>,
	TDependencyInfo = Record<string, unknown>,
	TThread = Record<string, unknown>,
> {
	readonly projectV2: TProjectV2
	readonly projectV3: TProjectV3
	readonly currentMember: TMember | null
	readonly allMembers: ReadonlyArray<TMember>
	readonly organization: TOrg | null
	readonly projectValidation: TValidation | null
	readonly projectValidationLoading: boolean
	readonly projectLinksNetworkValidationLoading: boolean
	readonly versions: ReadonlyArray<TVersion> | null
	readonly versionsLoading: boolean
	readonly versionsLoaded: boolean
	readonly dependencies: TDependencyInfo | null
	readonly dependenciesLoading: boolean
	readonly thread: TThread | null | undefined
	readonly cdnDownloadReason: CdnDownloadReason

	readonly invalidate: Effect.Effect<void, ApiCallError>
	readonly refreshProjectValidation: Effect.Effect<TValidation | null, ApiCallError>
	readonly loadVersions: Effect.Effect<void>
	readonly loadDependencies: Effect.Effect<void>

	readonly patchProject: (
		data: Record<string, unknown>,
		quiet?: boolean,
		throwOnError?: boolean,
	) => Effect.Effect<boolean, ApiCallError>
	readonly patchProjectV3: (
		data: Record<string, unknown>,
		quiet?: boolean,
		throwOnError?: boolean,
	) => Effect.Effect<boolean, ApiCallError>
	readonly patchIcon: (icon: File) => Effect.Effect<boolean, ApiCallError>
	readonly setProcessing: Effect.Effect<boolean, ApiCallError>
	readonly createGalleryItem: (
		file: File,
		title?: string,
		description?: string,
		featured?: boolean,
		ordering?: number,
		throwOnError?: boolean,
	) => Effect.Effect<boolean, ApiCallError>
	readonly editGalleryItem: (
		imageUrl: string,
		title?: string,
		description?: string,
		featured?: boolean,
		ordering?: number,
		throwOnError?: boolean,
	) => Effect.Effect<boolean, ApiCallError>
	readonly deleteGalleryItem: (imageUrl: string) => Effect.Effect<boolean, ApiCallError>
}

export class ProjectPage extends Context.Service<ProjectPage, ProjectPageContext>()(
	'ui/ProjectPage',
) {}
