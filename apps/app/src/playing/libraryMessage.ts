import { AccessibleShare, ShareJoinPreview } from '@amberite/client-runtime/queries/sharing'
import { IconConfig } from '@amberite/contracts/engine'
import { MinecraftAccountRequired, RecentWorld } from '@amberite/contracts/playing'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'

import { SettingsTab } from '../settings/message.ts'
import { ShareFailed } from '../sharing/share-errors.ts'
import { ActionFailed } from './commands.ts'
import {
	LibraryDisplay,
	LibraryFilter,
	LibraryGroupBy,
	LibraryHoldings,
	LibraryPick,
	LibraryTab,
} from './library.ts'

const InstanceNamed = Schema.Struct({ id: Schema.String, name: Schema.String })

export const LibraryMessage = UiSchema.TaggedEnum({
	ChangedHoldings: { holdings: LibraryHoldings },
	PickedTab: { tab: LibraryTab },
	ChangedSearch: { search: Schema.String },
	PickedSort: { sort: LibraryDisplay.fields.sort },
	PickedGroupBy: { groupBy: LibraryGroupBy },
	ChangedFilter: { filter: LibraryFilter, values: Schema.Array(Schema.String) },
	ToggledGroup: { id: Schema.String },
	/** The groups that show, but Favorites, in their new order. */
	MovedGroup: { shown: Schema.Array(Schema.String) },
	ToggledMenu: { id: Schema.String, open: Schema.Boolean },
	/** The menu inside the open one. */
	ToggledSubmenu: { id: Schema.String, open: Schema.Boolean },
	ToggledPick: { pick: LibraryPick, range: Schema.Boolean },
	ClearedSelection: {},
	HeldShift: { held: Schema.Boolean },
	ClickedPlay: { instanceId: Schema.String },
	/** Joins the server of the server project the instance plays. */
	ClickedJoin: { instanceId: Schema.String, projectId: Schema.String },
	/** Play on a world or server in Jump in. */
	ClickedPlayWorld: { recent: RecentWorld },
	HidFromHome: { recent: RecentWorld },
	ClickedWorldShortcut: { recent: RecentWorld },
	OpenedWorldFolder: { instanceId: Schema.String, world: Schema.String },
	CopiedAddress: { address: Schema.String },
	RefreshedJumpServer: { instanceId: Schema.String, address: Schema.String },
	MeasuredJumpIn: { columns: Schema.Number },
	ResizedJumpIn: { count: Schema.Number },
	ClickedStop: { instanceId: Schema.String, force: Schema.Boolean },
	UsedFolder: { instanceId: Schema.String, use: Schema.Literals(['open', 'copy']) },
	ClickedDuplicate: { instanceId: Schema.String },
	ClosedDuplicate: {},
	ClickedCreateShortcut: { instance: InstanceNamed },
	CreatedShortcut: { path: Schema.NullOr(Schema.String) },
	FailedShortcut: { reason: Schema.String },
	ClickedIcon: { instanceId: Schema.String, change: Schema.Literals(['pick', 'remove']) },
	ClickedEditIcon: { instanceId: Schema.String },
	SavedIcon: { config: IconConfig, symbolAsset: Schema.String },
	ClosedIconEditor: {},
	ClickedSettings: { instanceId: Schema.String },
	ClosedSettings: {},
	OpenedAppSettings: { tab: SettingsTab },
	ClickedRepair: { instanceId: Schema.String },
	ClickedHide: { instanceId: Schema.String },
	HidInstance: {},
	SetGroups: { instanceId: Schema.String, groupIds: Schema.Array(Schema.String) },
	ClickedDelete: { instanceIds: Schema.Array(Schema.String) },
	ConfirmedDelete: {},
	CancelledDelete: {},
	ClickedNewInstance: {},
	ClickedSkipWelcome: {},
	ChangedOffline: { offline: Schema.Boolean },
	ClickedImport: {},
	/** Cards were dropped on the group `to`. */
	/** With `copy` they stay in their own groups too. */
	MovedCards: { cards: Schema.Array(LibraryPick), to: Schema.String, copy: Schema.Boolean },
	/** The picked cards are where they were sent. */
	PlacedCards: {},
	ClickedNewGroup: { instanceIds: Schema.Array(Schema.String) },
	ClickedGroupMembers: { id: Schema.String },
	ClickedGroupName: {},
	ChangedGroupName: { name: Schema.String },
	SearchedMembers: { search: Schema.String },
	ToggledMember: { instanceId: Schema.String },
	SavedGroupEditor: {},
	FinishedGroupEditor: {},
	ClosedGroupEditor: {},
	HidGroupEditor: {},
	ClickedGroupPicks: {},
	GroupedPicks: { id: Schema.String },
	ClickedUngroupPicks: {},
	UngroupedPicks: { picks: Schema.Array(LibraryPick) },
	ClickedRename: { id: Schema.String },
	ChangedRenaming: { renaming: Schema.Boolean },
	RenamedGroup: { id: Schema.String, name: Schema.String },
	/** The group can't have the name typed for it. */
	RefusedGroupName: { name: Schema.String },
	ClickedDeleteGroup: { id: Schema.String, ask: Schema.Boolean },
	ConfirmedDeleteGroup: {},
	CancelledDeleteGroup: {},
	/** `index` is where it was among the user's groups. */
	DeletedGroup: { index: Schema.Number },
	ClickedInstall: { shares: Schema.Array(AccessibleShare) },
	AcceptedInstall: { preview: ShareJoinPreview.success, sandbox: Schema.Boolean },
	SkippedInstall: {},
	ClosedInstall: {},
	StartedInstall: { shareId: Schema.String, instanceId: Schema.String },
	FailedInstall: { shareId: Schema.String, failed: ShareFailed },
	ChangedRuns: {},
	ChangedProcesses: {},
	ClickedGiveUp: { shares: Schema.Array(AccessibleShare) },
	ConfirmedGiveUp: {},
	CancelledGiveUp: {},
	/** The join of a server project's server started the game, updated the instance or failed. */
	EndedJoin: {
		instanceId: Schema.String,
		failure: Schema.NullOr(Schema.Union([MinecraftAccountRequired, ActionFailed])),
	},
	NeededMinecraftAccount: {},
	ClosedMinecraftRequired: {},
	FailedPlay: { failure: ActionFailed },
	ClosedLaunchError: {},
	FailedAction: { reason: Schema.String },
	FinishedAction: {},
})
export type LibraryMessage = typeof LibraryMessage.Type
