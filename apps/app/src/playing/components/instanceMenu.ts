import type { Instance } from '@amberite/contracts/engine'
import type { ActionMenuOption } from '@amberite/ui/components/floating/ActionMenu'
import type { VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import PaletteIcon from '@modrinth/assets/icons/palette.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'

import { messages } from '../libraryText.ts'

/** Opens the instance's folder, or copies its path while Shift is held. */
export const folderOption = <M>(
	intl: VIntl,
	shift: boolean,
	onPick: (use: 'open' | 'copy') => M,
): ActionMenuOption<M> => ({
	id: 'folder',
	label: intl.formatMessage(shift ? messages.copyPath : commonMessages.openFolderButton),
	icon: shift ? ClipboardCopyIcon : FolderOpenIcon,
	onPick: onPick(shift ? 'copy' : 'open'),
})

/** The ways to change the instance's icon, for the menu beside "Edit icon". */
export const iconOptions = <M>(
	intl: VIntl,
	{ iconPath, iconConfig }: Instance,
	{ onChange, onEdit }: { readonly onChange: (change: 'pick' | 'remove') => M; readonly onEdit: M },
): ReadonlyArray<ActionMenuOption<M>> => [
	{
		id: 'pick',
		label: intl.formatMessage(iconPath === null ? messages.selectIcon : messages.replaceIcon),
		icon: UploadIcon,
		onPick: onChange('pick'),
	},
	{
		id: 'create',
		label: intl.formatMessage(iconConfig === null ? messages.createIcon : messages.editCreatedIcon),
		icon: PaletteIcon,
		onPick: onEdit,
	},
	...(iconPath === null
		? []
		: [
				{
					id: 'remove',
					label: intl.formatMessage(messages.removeIcon),
					icon: TrashIcon,
					onPick: onChange('remove'),
				},
			]),
]
