import { ContentGroup, ContentSide } from '@amberite/contracts/engine'
import { UiSchema } from 'effect/ui'
import * as Schema from 'effect/Schema'

import { SwitchTarget } from './components/SwitchVersionModal.ts'
import { UpdateItem } from './components/UpdateAllModal.ts'
import { GroupChange } from './content-groups.ts'
import { GroupBy } from './content-view.ts'
import { ContentSort, ContentType } from './content.ts'

/** A change the list makes to some of its files. */
export const ContentChange = Schema.Literals(['enable', 'disable', 'remove', 'freeze', 'unfreeze'])
export type ContentChange = typeof ContentChange.Type

/** A side about to change that is asked about first, and what may go wrong. */
export const SideQuestion = Schema.Struct({
	path: Schema.String,
	side: ContentSide,
	enabled: Schema.Boolean,
	warning: Schema.Literals(['performance', 'incompatible', 'required']),
	title: Schema.String,
})
export type SideQuestion = typeof SideQuestion.Type

const Paths = Schema.Array(Schema.String)
const Files = Schema.Array(Schema.instanceOf(File))

export const ContentMessage = UiSchema.TaggedEnum({
	SelectedType: { type: ContentType },
	UpdatedSearch: { search: Schema.String },
	ChangedFilter: { key: Schema.String, values: Schema.Array(Schema.String) },
	PickedSort: { sort: ContentSort },
	PickedGroupBy: { groupBy: GroupBy },
	ToggledAddMenu: { open: Schema.Boolean },
	StuckHeader: { stuck: Schema.Boolean },

	ClickedChange: { paths: Paths, change: ContentChange },
	/** Turns a server's file on or off for the server or for its players. */
	ClickedSide: { path: Schema.String, side: ContentSide, enabled: Schema.Boolean },
	ConfirmedSide: {},
	ClosedSide: {},
	FailedSides: { path: Schema.String, reason: Schema.String },
	/** Turns every selected file on or off. */
	ClickedBulkChange: { paths: Paths, change: ContentChange.pick(['enable', 'disable']) },
	/** `immediately` deletes without asking. */
	ClickedRemove: { paths: Paths, immediately: Schema.Boolean },
	ConfirmedRemove: {},
	ClosedRemove: {},
	ToggledDisableDependents: { value: Schema.Boolean },
	/** The files other files need were confirmed for removal anyway. */
	ConfirmedRemoveNeeded: {},
	ClosedRemoveNeeded: {},
	ChangedNeededBackup: { running: Schema.Boolean },
	/** `range` selects everything from the row picked before to this one. */
	SelectedRow: { path: Schema.String, range: Schema.Boolean },
	SelectedAll: { paths: Paths },
	ClearedSelection: {},
	ClickedCopyLink: { url: Schema.String },
	ClickedShowFile: { path: Schema.String },
	ToggledRowMenu: { path: Schema.String, open: Schema.Boolean },
	ClickedRefresh: {},
	ClickedRetry: {},
	ChangedBackup: { running: Schema.Boolean },
	ClickedInstallation: {},
	ClickedUpdateAll: { items: Schema.Array(UpdateItem) },
	ClosedUpdateAll: {},
	ClickedSwitchVersion: { target: SwitchTarget },
	ClosedSwitchVersion: {},
	/** A change of version started replacing `paths`. */
	StartedInstall: { paths: Paths },
	/** The change of version on `paths` ended, whether it worked or not. */
	SettledInstall: { paths: Paths },

	ToggledSection: { id: Schema.String },
	/** Makes a group of the selection. */
	ClickedNewGroup: {},
	ClickedUngroup: {},
	RenamedGroup: { groupId: Schema.String, name: Schema.String },
	/** The new group's name took the focus. */
	StartedRename: { groupId: Schema.String },
	ShiftedGroup: { groupId: Schema.String, by: Schema.Literals([-1, 1]) },
	/** Rows were dropped on another section. */
	MovedRows: { paths: Paths, section: Schema.String },
	ClickedDeleteGroup: { groupId: Schema.String, name: Schema.String },
	ConfirmedDeleteGroup: {},
	ClosedDeleteGroup: {},
	FinishedGroupChange: { change: GroupChange, created: Schema.NullOr(ContentGroup) },
	FailedGroupChange: { reason: Schema.String },

	ClickedUpload: { type: ContentType },
	ChoseFiles: { files: Files },
	FinishedChange: { paths: Paths },
	/** A change on `paths` ended, but not for `failed`. */
	FailedChange: {
		paths: Paths,
		failed: Paths,
		change: Schema.NullOr(ContentChange),
		reason: Schema.String,
	},
	FileInUse: { paths: Paths, failed: Paths, change: ContentChange, path: Schema.String },
	/** `unknown` are the files Modrinth doesn't know, which are asked about one by one. */
	CheckedFiles: { files: Files, unknown: Files, offerSandbox: Schema.Boolean },
	ConfirmedUnknownFile: { dontShowAgain: Schema.Boolean },
	ClickedSandbox: {},
	/** The question about one unknown file closed, whatever was answered. */
	ClosedUnknownFile: {},
	FinishedUpload: { names: Schema.Array(Schema.String) },
	FailedUpload: { reason: Schema.String },
	Ignored: {},
})
export type ContentMessage = typeof ContentMessage.Type
