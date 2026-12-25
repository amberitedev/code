import { BigOptionButton } from '@amberite/ui/components/base/BigOptionButton'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import BoxesIcon from '@modrinth/assets/icons/boxes.svg?view'
import BoxImportIcon from '@modrinth/assets/icons/box-import.svg?view'
import BoxIcon from '@modrinth/assets/icons/box.svg?view'
import CompassIcon from '@modrinth/assets/icons/compass.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

const messages = defineMessages({
	instanceTitle: {
		id: 'creation-flow.modal.setup-type.title.instance',
		defaultMessage: 'Choose instance type',
	},
	serverTitle: {
		id: 'creation-flow.modal.setup-type.title.installation',
		defaultMessage: 'Select installation type',
	},
	fromInstance: {
		id: 'creation-flow.modal.setup-type.option.from-instance.title',
		defaultMessage: 'From instance',
	},
	fromInstanceDescription: {
		id: 'creation-flow.modal.setup-type.option.from-instance.description',
		defaultMessage: 'Use one of your instances. The server keeps following it.',
	},
	custom: {
		id: 'creation-flow.modal.setup-type.option.custom-setup.title',
		defaultMessage: 'Custom setup',
	},
	customDescription: {
		id: 'creation-flow.modal.setup-type.option.custom-setup.description',
		defaultMessage: 'Start from scratch by picking a loader and game version.',
	},
	browse: {
		id: 'creation-flow.modal.setup-type.option.modpack-base.title',
		defaultMessage: 'Start from a mod or modpack',
	},
	browseDescription: {
		id: 'creation-flow.modal.setup-type.option.modpack-base.description',
		defaultMessage: 'Choose a project and we’ll use its latest version.',
	},
	upload: {
		id: 'creation-flow.modal.setup-type.option.upload-modpack.title',
		defaultMessage: 'Upload a modpack',
	},
	uploadDescription: {
		id: 'creation-flow.modal.setup-type.option.upload-modpack.description',
		defaultMessage: 'Install a modpack from an .mrpack file on your device.',
	},
	import: {
		id: 'creation-flow.modal.setup-type.option.import-instance.title',
		defaultMessage: 'Import instance',
	},
	importDescription: {
		id: 'creation-flow.modal.setup-type.option.import-instance.description',
		defaultMessage: 'Import an instance from Prism, CurseForge, or similar.',
	},
	vanilla: {
		id: 'creation-flow.modal.setup-type.option.vanilla-minecraft.title',
		defaultMessage: 'Vanilla Minecraft',
	},
	vanillaDescription: {
		id: 'creation-flow.modal.setup-type.option.vanilla-minecraft.description',
		defaultMessage: 'Classic Minecraft with no mods or plugins.',
	},
})

const OPTIONS = {
	fromInstance: { icon: BoxesIcon, description: messages.fromInstanceDescription },
	custom: { icon: BoxesIcon, description: messages.customDescription },
	browse: { icon: CompassIcon, description: messages.browseDescription },
	upload: { icon: UploadIcon, description: messages.uploadDescription },
	import: { icon: BoxImportIcon, description: messages.importDescription },
	vanilla: { icon: BoxIcon, description: messages.vanillaDescription },
} as const

/**
 * The first step of a new instance and of a server: `search` for a project, or one of `options`,
 * in their order.
 */
export const TypeStep = <M, R = never>(
	h: Html.H<M>,
	{
		intl,
		title,
		search,
		options,
		picking = false,
		disabled = false,
	}: {
		readonly intl: VIntl
		readonly title: 'instanceTitle' | 'serverTitle'
		readonly search: View.Content<M, R>
		readonly options: ReadonlyArray<readonly [keyof typeof OPTIONS, M]>
		/** The file picker is open. */
		readonly picking?: boolean
		readonly disabled?: boolean
	},
) => {
	const t = intl.formatMessage
	const line = () => h.div.class('h-px w-full flex-1 bg-surface-5')
	return h.div
		.key('setup-type')
		.class('flex flex-col gap-4')
		.children(
			search,
			h.div
				.class('flex items-center gap-3')
				.children(
					line(),
					h.span.class('text-sm text-secondary').children(t(commonMessages.orLabel)),
					line(),
				),
			h.span.class('font-semibold text-contrast').children(t(messages[title])),
			h.div.class('flex flex-col gap-3').children(
				options.map(([option, message]) =>
					BigOptionButton(h, {
						icon: OPTIONS[option].icon,
						title: t(messages[option]),
						description: t(OPTIONS[option].description),
						disabled: disabled || (option === 'upload' && picking),
					})
						.key(option)
						.on('click', message),
				),
			),
		)
}
