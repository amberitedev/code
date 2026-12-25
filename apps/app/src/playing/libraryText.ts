import type { AccessibleShare } from '@amberite/client-runtime/queries/sharing'
import { defineMessages } from '@amberite/ui/composables/i18n'

/** The library's words. */
export const messages = defineMessages({
	library: { id: 'app.library.title', defaultMessage: 'Library' },
	tabsLabel: { id: 'app.library.tabs.label', defaultMessage: 'Library sections' },
	cloudTab: { id: 'app.library.tabs.cloud', defaultMessage: 'Cloud' },
	searchLabel: { id: 'app.library.search.label', defaultMessage: 'Search instances' },
	searchPlaceholder: {
		id: 'app.library.search.instances-placeholder',
		defaultMessage: 'Search {count, plural, one {# instance} other {# instances}}...',
	},
	noSearchResults: {
		id: 'app.library.search.no-results.title',
		defaultMessage: 'No instances match your search.',
	},
	emptyHeading: { id: 'app.library.empty.heading', defaultMessage: 'No instances yet' },
	emptyDescription: {
		id: 'app.library.empty.description',
		defaultMessage: 'Create an instance to start playing.',
	},
	emptyCloudHeading: {
		id: 'app.library.empty.available.heading',
		defaultMessage: 'No shared instances available',
	},
	emptyCloudDescription: {
		id: 'app.library.empty.available.description',
		defaultMessage: "Any shared instances that aren't installed on this device will appear here.",
	},
	newInstance: { id: 'app.library.context-menu.create-instance', defaultMessage: 'New instance' },
	sharing: { id: 'app.library.filter.sharing', defaultMessage: 'Sharing' },
	shared: { id: 'app.library.filter.sharing.shared', defaultMessage: 'Shared' },
	notShared: { id: 'app.library.filter.sharing.not-shared', defaultMessage: 'Not shared' },
	owner: { id: 'app.library.filter.owner', defaultMessage: 'Owner' },
	ownerMe: { id: 'app.library.filter.owner.me', defaultMessage: 'You' },
	ownerOthers: { id: 'app.library.filter.owner.others', defaultMessage: 'Others' },
	name: { id: 'app.library.sort.name', defaultMessage: 'Name' },
	lastPlayed: { id: 'app.library.sort.last-played', defaultMessage: 'Last played' },
	hoursPlayed: { id: 'app.library.sort.hours-played', defaultMessage: 'Hours played' },
	created: { id: 'app.library.sort.date-created', defaultMessage: 'Date created' },
	modified: { id: 'app.library.sort.date-modified', defaultMessage: 'Date modified' },
	loader: { id: 'app.library.sort.loader', defaultMessage: 'Loader' },
	gameVersion: { id: 'app.library.sort.game-version', defaultMessage: 'Game version' },
	customGroup: { id: 'app.library.group-by.custom-group', defaultMessage: 'Custom group' },
	instanceType: { id: 'app.library.group-by.instance-type', defaultMessage: 'Instance type' },
	custom: { id: 'app.library.filter.instance-type.custom', defaultMessage: 'Custom' },
	modpack: { id: 'app.library.filter.instance-type.modpack', defaultMessage: 'Modpack' },
	server: { id: 'app.library.filter.instance-type.server', defaultMessage: 'Server' },
	libraryActions: { id: 'app.library.actions.label', defaultMessage: 'Library actions' },
	groupActions: { id: 'app.library.group.actions.label', defaultMessage: 'Group actions' },
	createGroup: { id: 'app.library.group.create', defaultMessage: 'Create group' },
	groupName: { id: 'app.library.group.name', defaultMessage: 'Group name' },
	groupNamePlaceholder: {
		id: 'app.library.group.name-placeholder',
		defaultMessage: 'Enter group name',
	},
	editGroupName: { id: 'app.library.group.edit-name', defaultMessage: 'Edit group name' },
	renameGroupFailed: {
		id: 'app.library.group.rename-failed',
		defaultMessage: 'Unable to rename group',
	},
	groupNameEmpty: {
		id: 'app.library.group.name-empty',
		defaultMessage: 'Group names cannot be empty.',
	},
	groupNameTooLong: {
		id: 'app.library.group.name-too-long',
		defaultMessage: 'Group names cannot be longer than {maxLength} characters.',
	},
	unknownGroup: { id: 'app.library.group.unknown', defaultMessage: 'Unknown group' },
	groupNameReserved: {
		id: 'app.library.group.name-reserved',
		defaultMessage: '"None" is reserved and cannot be used as a group name.',
	},
	alreadyInGroup: {
		id: 'app.library.drag.already-in-group',
		defaultMessage: 'Already in this group',
	},
	duplicateIntoGroup: {
		id: 'app.library.drag.duplicate-into-group',
		defaultMessage:
			'{count, plural, one {Duplicate into group} other {Duplicate # instances to group}}',
	},
	duplicateToGroup: {
		id: 'app.library.drag.duplicate-to-group',
		defaultMessage: 'Duplicate to group',
	},
	addToGroup: {
		id: 'app.library.group.context-menu.add-to-group',
		defaultMessage: 'Add to group',
	},
	groupMembers: {
		id: 'app.library.group.instances-modal.title',
		defaultMessage: 'Add instances to "{groupName}"',
	},
	searchMembers: {
		id: 'app.library.group.search-instance',
		defaultMessage: 'Search instance',
	},
	noMembersFound: {
		id: 'app.library.group.no-instances-found',
		defaultMessage: 'No instances found',
	},
	add: { id: 'app.library.group.instance.add', defaultMessage: 'Add' },
	added: { id: 'app.library.group.instance.added', defaultMessage: 'Added' },
	addWithName: { id: 'app.library.group.instance.add-with-name', defaultMessage: 'Add {name}' },
	emptyGroup: {
		id: 'app.library.group.empty',
		defaultMessage: 'Drag and drop to add instances.',
	},
	deleteGroupDescription: {
		id: 'app.library.group.delete-description',
		defaultMessage: 'Instances in this group will be ungrouped.',
	},
	instanceActions: {
		id: 'app.library.instance.actions.label',
		defaultMessage: 'Instance actions',
	},
	sharedByYou: { id: 'app.library.instance.shared-by-you', defaultMessage: 'Shared by you' },
	sharedBy: { id: 'app.library.instance.shared-by', defaultMessage: 'Shared by {name}' },
	sharedByOwner: {
		id: 'app.library.instance.shared-by-owner',
		defaultMessage: 'Shared by <owner>{name}</owner>',
	},
	openWithName: { id: 'app.library.instance.open-with-name', defaultMessage: 'Open {name}' },
	select: { id: 'app.library.instance.select', defaultMessage: 'Select instance' },
	deselect: { id: 'app.library.instance.deselect', defaultMessage: 'Deselect instance' },
	selectWithName: {
		id: 'app.library.instance.select-with-name',
		defaultMessage: 'Select {name}',
	},
	deselectWithName: {
		id: 'app.library.instance.deselect-with-name',
		defaultMessage: 'Deselect {name}',
	},
	loading: { id: 'app.library.instance.loading', defaultMessage: 'Instance is loading...' },
	installing: { id: 'app.library.instance.installing', defaultMessage: 'Installing...' },
	pendingInstall: {
		id: 'app.library.instance.pending-install',
		defaultMessage: 'Pending install',
	},
	installWithName: {
		id: 'app.library.instance.install-with-name',
		defaultMessage: 'Install {name}',
	},
	addToFavorites: {
		id: 'app.library.instance.action.add-to-favorites',
		defaultMessage: 'Add to favorites',
	},
	removeFromFavorites: {
		id: 'app.library.instance.action.remove-from-favorites',
		defaultMessage: 'Remove from favorites',
	},
	duplicate: { id: 'app.library.instance.action.duplicate', defaultMessage: 'Duplicate' },
	copyPath: { id: 'app.library.instance.action.copy-path', defaultMessage: 'Copy path' },
	deleteAction: { id: 'app.library.instance.action.delete', defaultMessage: 'Delete' },
	createShortcut: { id: 'instance.action.create-shortcut', defaultMessage: 'Create shortcut' },
	shortcutCreated: {
		id: 'app.instance.shortcut.created',
		defaultMessage: 'Shortcut created',
	},
	shortcutFailed: {
		id: 'app.instance.shortcut.creation-error',
		defaultMessage: 'Error creating shortcut',
	},
	repair: { id: 'app.library.instance.repair', defaultMessage: 'Repair' },
	editIcon: { id: 'instance.settings.tabs.general.edit-icon', defaultMessage: 'Edit icon' },
	selectIcon: {
		id: 'instance.settings.tabs.general.edit-icon.select',
		defaultMessage: 'Select icon',
	},
	replaceIcon: {
		id: 'instance.settings.tabs.general.edit-icon.replace',
		defaultMessage: 'Replace icon',
	},
	createIcon: {
		id: 'instance.settings.tabs.general.edit-icon.create',
		defaultMessage: 'Create an icon',
	},
	editCreatedIcon: {
		id: 'instance.settings.tabs.general.edit-icon.edit-created',
		defaultMessage: 'Edit icon',
	},
	removeIcon: {
		id: 'instance.settings.tabs.general.edit-icon.remove',
		defaultMessage: 'Remove icon',
	},
	removeFromGroup: {
		id: 'app.library.instance.action.remove-from-group',
		defaultMessage: 'Remove from group',
	},
	showInLibrary: {
		id: 'app.library.instance.action.show-in-library',
		defaultMessage: 'Show in library',
	},
	hideFromLibrary: {
		id: 'app.library.instance.action.hide-from-library',
		defaultMessage: 'Hide from library',
	},
	deleteInstance: {
		id: 'instance.settings.tabs.general.delete',
		defaultMessage: 'Delete instance',
	},
	coreOffline: { id: 'app.library.server.core-offline', defaultMessage: 'Offline · {name}' },
	notSetUp: { id: 'app.library.server.not-set-up', defaultMessage: 'Not set up' },
	unpublish: { id: 'app.library.instance.action.unpublish', defaultMessage: 'Unpublish' },
	leave: { id: 'app.library.instance.action.leave', defaultMessage: 'Leave' },
	unpublishAndLeave: {
		id: 'app.library.instance.action.unpublish-and-leave',
		defaultMessage: 'Unpublish and leave',
	},
	unpublishHeader: {
		id: 'app.library.unpublish-shared-instance.modal.header',
		defaultMessage:
			'{count, plural, one {Unpublish shared instance} other {Unpublish # shared instances}}',
	},
	unpublishAdmonitionHeader: {
		id: 'app.library.unpublish-shared-instance.modal.admonition-header',
		defaultMessage:
			'{count, plural, one {Unpublishing shared instance} other {Unpublishing # shared instances}}',
	},
	unpublishBody: {
		id: 'app.library.unpublish-shared-instance.modal.admonition-body',
		defaultMessage:
			'{count, plural, one {This stops sharing the instance. People using it will stop receiving updates, and it will be removed from your library.} other {This stops sharing these instances. People using them will stop receiving updates, and they will be removed from your library.}}',
	},
	leaveHeader: {
		id: 'app.library.leave-shared-instance.modal.header',
		defaultMessage: '{count, plural, one {Leave shared instance} other {Leave # shared instances}}',
	},
	leaveAdmonitionHeader: {
		id: 'app.library.leave-shared-instance.modal.admonition-header',
		defaultMessage:
			'{count, plural, one {Leaving shared instance} other {Leaving # shared instances}}',
	},
	leaveBody: {
		id: 'app.library.leave-shared-instance.modal.admonition-body',
		defaultMessage:
			"{count, plural, one {You'll lose access to this shared instance and it will be removed from your library. You'll need a new invite to join it again.} other {You'll lose access to these shared instances and they will be removed from your library. You'll need a new invite to join them again.}}",
	},
	unpublishAndLeaveHeader: {
		id: 'app.library.unpublish-and-leave-shared-instances.modal.header',
		defaultMessage:
			'{count, plural, one {Unpublish and leave # shared instance} other {Unpublish and leave # shared instances}}',
	},
	unpublishAndLeaveAdmonitionHeader: {
		id: 'app.library.unpublish-and-leave-shared-instances.modal.admonition-header',
		defaultMessage: 'Unpublishing and leaving shared instances',
	},
	unpublishAndLeaveBody: {
		id: 'app.library.unpublish-and-leave-shared-instances.modal.admonition-body',
		defaultMessage:
			"{unpublishCount, plural, one {The # shared instance you own will stop being shared, and people using it} other {The # shared instances you own will stop being shared, and people using them}} will stop receiving updates. {leaveCount, plural, one {You'll lose access to the other shared instance and need a new invite to rejoin it.} other {You'll lose access to the other # shared instances and need a new invite to rejoin them.}} All of them will be removed from your library.",
	},
	selectionLabel: {
		id: 'app.library.selection.aria-label',
		defaultMessage: 'Selected instances',
	},
	deletingSelection: {
		id: 'app.library.selection.deleting',
		defaultMessage: 'Deleting selected instances',
	},
	removingSelectedShares: {
		id: 'app.library.selection.removing-shared-instances',
		defaultMessage: 'Removing selected shared instances',
	},
	hiddenTitle: {
		id: 'app.library.instance-hidden.title',
		defaultMessage: 'Hidden from library',
	},
	hiddenText: {
		id: 'app.library.instance-hidden.text',
		defaultMessage: 'You can show it again in Settings > Behavior.',
	},
	welcomeTitle: { id: 'app.welcome-screen.title', defaultMessage: 'Welcome to Amberite' },
	welcomeDescription: {
		id: 'app.welcome-screen.description',
		defaultMessage: 'Ready to start playing?',
	},
	createInstance: {
		id: 'app.welcome-screen.create-instance',
		defaultMessage: 'Create an instance',
	},
	welcomeOptions: { id: 'app.welcome-screen.more-options', defaultMessage: 'More options' },
	skipWelcome: { id: 'app.welcome-screen.skip', defaultMessage: 'Skip' },
	quickCreateHint: {
		id: 'app.welcome-screen.quick-create-hint',
		defaultMessage: 'Press <shortcut>N</shortcut> to quick create an instance',
	},
	importPrompt: {
		id: 'app.welcome-screen.import-prompt',
		defaultMessage: 'Escaping another launcher?',
	},
	importFromLauncher: {
		id: 'app.welcome-screen.import-from-launcher',
		defaultMessage: 'Import from launcher',
	},
})

const giveUps = {
	unpublish: {
		label: messages.unpublish,
		header: messages.unpublishHeader,
		admonition: messages.unpublishAdmonitionHeader,
		body: messages.unpublishBody,
	},
	leave: {
		label: messages.leave,
		header: messages.leaveHeader,
		admonition: messages.leaveAdmonitionHeader,
		body: messages.leaveBody,
	},
	both: {
		label: messages.unpublishAndLeave,
		header: messages.unpublishAndLeaveHeader,
		admonition: messages.unpublishAndLeaveAdmonitionHeader,
		body: messages.unpublishAndLeaveBody,
	},
}

/** The words for giving up `shares`: the owner unpublishes for everyone, the others are left. */
export const giveUpTexts = (shares: ReadonlyArray<Pick<AccessibleShare, 'owned'>>) => {
	if (!shares.some(({ owned }) => owned)) return giveUps.leave
	return shares.every(({ owned }) => owned) ? giveUps.unpublish : giveUps.both
}

export const giveUpLabel = (shares: ReadonlyArray<Pick<AccessibleShare, 'owned'>>) =>
	giveUpTexts(shares).label
