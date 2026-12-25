import type { Server } from '@amberite/contracts/core'
import type { WorkflowRun } from '@amberite/contracts/engine'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const messages = defineMessages({
	errorHeader: {
		id: 'servers.installing-banner.error.header',
		defaultMessage: 'Installation failed',
	},
	platformErrorHeader: {
		id: 'servers.installing-banner.error.header.platform',
		defaultMessage: 'Failed to install {loader} {loaderVersion} for Minecraft {gameVersion}',
	},
	platformWithoutVersionErrorHeader: {
		id: 'servers.installing-banner.error.header.platform-without-version',
		defaultMessage: 'Failed to install {loader} for Minecraft {gameVersion}',
	},
	minecraftErrorHeader: {
		id: 'servers.installing-banner.error.header.minecraft',
		defaultMessage: 'Failed to install Minecraft {version}',
	},
	modpackErrorHeader: {
		id: 'servers.installing-banner.error.header.modpack',
		defaultMessage: 'Failed to install modpack',
	},
	preparingHeader: {
		id: 'servers.installing-banner.preparing.header',
		defaultMessage: 'Preparing your server',
	},
	installingPlatform: {
		id: 'servers.installing-banner.installing-platform',
		defaultMessage: 'Installing {loader} for Minecraft {version}',
	},
	installingMinecraft: {
		id: 'servers.installing-banner.installing-minecraft',
		defaultMessage: 'Installing Minecraft {version}',
	},
	installingModpack: {
		id: 'servers.installing-banner.installing-modpack',
		defaultMessage: 'Installing modpack',
	},
	preparing: {
		id: 'servers.installing-banner.description.preparing',
		defaultMessage: 'Preparing your server...',
	},
	applying: {
		id: 'servers.installing-banner.description.applying',
		defaultMessage: 'Applying your installation changes...',
	},
	duration: {
		id: 'servers.installing-banner.description.duration',
		defaultMessage: 'This installation may take several minutes...',
	},
	controls: {
		id: 'servers.installing-banner.description.controls',
		defaultMessage: 'Server controls will unlock when installation finishes.',
	},
	stillWorking: {
		id: 'servers.installing-banner.still-working',
		defaultMessage: 'Still working, your installation is in progress...',
	},
})

/** What an install puts on the server, or that it failed to. */
export const installHeader = (
	{ formatMessage }: VIntl,
	run: Pick<WorkflowRun, 'workflow' | 'details' | 'status'>,
	server: Pick<Server, 'loader' | 'loaderVersion' | 'gameVersion'>,
) => {
	const failed = run.status._tag === 'Failed'
	if (run.workflow === 'InstallPackToExistingInstance')
		return formatMessage(failed ? messages.modpackErrorHeader : messages.installingModpack)
	if (run.workflow === 'InstallExistingInstance') {
		const { loader, version } =
			run.details.type === 'minecraft'
				? { loader: run.details.loader, version: run.details.game_version }
				: { loader: server.loader ?? 'vanilla', version: server.gameVersion }
		const loaderVersion = loader === server.loader ? server.loaderVersion : null
		if (version !== null)
			return loader === 'vanilla'
				? formatMessage(failed ? messages.minecraftErrorHeader : messages.installingMinecraft, {
						version,
					})
				: formatMessage(
						!failed
							? messages.installingPlatform
							: loaderVersion === null
								? messages.platformWithoutVersionErrorHeader
								: messages.platformErrorHeader,
						{ loader: formatLoaderLabel(loader), loaderVersion, version, gameVersion: version },
					)
	}
	return formatMessage(failed ? messages.errorHeader : messages.preparingHeader)
}

const OPENING = [messages.preparing, messages.applying, messages.duration]

/** Says what an install is up to, and another thing every 15 seconds so it never looks stuck. */
export const InstallingText = Html.component({
	name: 'InstallingText',
	model: Schema.Number,
	message: UiSchema.TaggedEnum({ Ticked: {} }),
	reads: { intl: I18n },
}).make({
	init: () => 0,
	update: ($) => $.model + 1,
	subscriptions: () => [
		Subscription.make(
			'next',
			Stream.tick('15 seconds').pipe(Stream.drop(1), Stream.as({ _tag: 'Ticked' as const })),
		),
	],
	view: (h, step) =>
		h.span.children(
			h.reads.intl.formatMessage(
				OPENING[step] ?? (step % 2 === 1 ? messages.controls : messages.stillWorking),
			),
		),
})
