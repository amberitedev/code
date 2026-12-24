import * as Schema from 'effect/Schema'

export interface InstallationInfoRow {
	label: string
	value: string | null
}

export interface InstallationModpackOwner {
	id: string
	name: string
	iconUrl?: string | null
	type: 'user' | 'organization'
}

export interface InstallationModpackData {
	iconUrl?: string | null
	title: string
	/** An href. */
	link?: string
	versionNumber?: string | null
	filename?: string
	owner?: InstallationModpackOwner
}

export interface GameVersionOption {
	value: string
	label: string
}

export interface LoaderVersionEntry {
	id: string
	stable?: boolean
	/** Shown in the loader-version combobox when set; defaults to `id` */
	label?: string
	/** Paper build channel for optional UI (e.g. combobox pill); not used by Combobox itself */
	channelTag?: 'ALPHA' | 'BETA'
}

export const ContentDiffItem = Schema.Struct({
	type: Schema.Literals([
		'added',
		'removed',
		'updated',
		'modpack_linked',
		'modpack_updated',
		'modpack_unlinked',
		'game_version_updated',
		'loader_updated',
		'config_files_updated',
	]),
	projectName: Schema.optional(Schema.String),
	fileName: Schema.optional(Schema.String),
	currentVersionName: Schema.optional(Schema.String),
	newVersionName: Schema.optional(Schema.String),
	fileCount: Schema.optional(Schema.Number),
	fileNames: Schema.optional(Schema.Array(Schema.String)),
	/** A removal of something that was turned off already. */
	disabled: Schema.optional(Schema.Boolean),
	/** Not published on Modrinth. */
	external: Schema.optional(Schema.Boolean),
})
export type ContentDiffItem = typeof ContentDiffItem.Type

export interface ContentDiffPreview {
	diffs: ContentDiffItem[]
	newGameVersion: string
	newLoaderVersion: string
	hasUnknownContent: boolean
}
