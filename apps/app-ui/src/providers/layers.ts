import { Layer } from 'effect'

import { ShowError } from '../composables/use-error.ts'
import { AppUpdateActions, AppUpdateLayers } from './app-update.ts'
import { ContentInstallLayers } from './content-install.ts'
import { CreateInstanceBackup } from './instance-backup.ts'
import { InitializeOnboardingChecklist, OnboardingChecklistLive } from './onboarding-checklist.ts'
import { ServerInstallLayers } from './server-install.ts'
import { ResyncAppQueries } from './setup/app-events.ts'
import { InitializeTags } from './setup/tags.ts'

/** The window's providers: its cross-page flows, their Commands and the root's error modals. */
export const ProvidersLayers = Layer.mergeAll(
	ContentInstallLayers,
	ServerInstallLayers,
	// PORT: ROOT provides the update prompt's real actions in place of `AppUpdateActions.none`.
	AppUpdateLayers.pipe(Layer.provide(AppUpdateActions.none)),
	CreateInstanceBackup.layer,
	InitializeOnboardingChecklist.layer,
	OnboardingChecklistLive,
	InitializeTags.layer,
	ResyncAppQueries.layer,
).pipe(Layer.provideMerge(ShowError.layer))
