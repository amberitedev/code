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
	moveGroup: { id: 'app.library.group.move', defaultMessage: 'Move {name}' },
	groupPickedUp: {
		id: 'app.library.group.picked-up',
		defaultMessage:
			'{name} picked up, position {position} of {count}. Use the arrow keys to move it, then press Enter to drop it.',
	},
	groupMoved: {
		id: 'app.library.group.moved',
		defaultMessage: '{name}, position {position} of {count}.',
	},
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
		id: 'app.library.group.delete.description',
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
	installWithName: { id: 'app.library.share.install-with-name', defaultMessage: 'Install {name}' },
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
	createShortcut: { id: 'app.instance.action.create-shortcut', defaultMessage: 'Create shortcut' },
	shortcutCreated: {
		id: 'app.instance.action.shortcut-created',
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
	hideFromLibrary: {
		id: 'app.library.instance.hide-from-library',
		defaultMessage: 'Hide from library',
	},
	deleteInstance: {
		id: 'instance.settings.tabs.general.delete',
		defaultMessage: 'Delete instance',
	},
	deleteInstances: {
		id: 'app.instance.confirm-delete.bulk-header',
		defaultMessage: 'Delete {count} instances',
	},
	deleteInstanceDescription: {
		id: 'app.instance.delete.description',
		defaultMessage:
			'This permanently deletes {name} from your device, including its worlds, configs and content. It cannot be undone.',
	},
	deleteInstancesDescription: {
		id: 'app.instance.delete.many-description',
		defaultMessage:
			'This permanently deletes {names} from your device, including their worlds, configs and content. It cannot be undone.',
	},
	coreOffline: { id: 'app.library.server.core-offline', defaultMessage: 'Offline · {name}' },
	notSetUp: { id: 'app.library.server.not-set-up', defaultMessage: 'Not set up' },
	leaveShare: {
		id: 'app.library.share.leave',
		defaultMessage: '{count, plural, one {Leave shared instance} other {Leave # shared instances}}',
	},
	leavingShare: {
		id: 'app.library.share.leave.heading',
		defaultMessage:
			'{count, plural, one {Leaving shared instance} other {Leaving # shared instances}}',
	},
	stoppingSharing: { id: 'app.library.share.stop.heading', defaultMessage: 'Stopping sharing' },
	leaveShareDescription: {
		id: 'app.library.share.leave.description',
		defaultMessage:
			'This also removes you from servers that use {names}. You need a new invite to install {count, plural, one {it} other {them}} again.',
	},
	stopSharing: { id: 'app.library.share.stop', defaultMessage: 'Stop sharing' },
	stopSharingDescription: {
		id: 'app.library.share.stop.description',
		defaultMessage:
			'This deletes the shared {names} for everyone. Friends who installed {count, plural, one {it} other {them}} keep their copy but get no more updates.',
	},
	stopSharingAndLeave: {
		id: 'app.library.share.stop-and-leave',
		defaultMessage: 'Stop sharing and leave',
	},
	couldNotStart: { id: 'app.instance.launch.failed', defaultMessage: 'Could not start the game' },
	welcomeTitle: { id: 'app.welcome-screen.title', defaultMessage: 'Welcome to Amberite' },
	welcomeDescription: {
		id: 'app.welcome-screen.description',
		defaultMessage: 'Ready to start playing?',
	},
	createInstance: {
		id: 'app.welcome-screen.create-instance',
		defaultMessage: 'Create an instance',
	},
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

/** What giving up `shares` does: the owner's stop for everyone, the others are left. */
export const giveUpLabel = (shares: ReadonlyArray<Pick<AccessibleShare, 'owned'>>) => {
	if (!shares.some(({ owned }) => owned)) return messages.leaveShare
	return shares.every(({ owned }) => owned) ? messages.stopSharing : messages.stopSharingAndLeave
}
