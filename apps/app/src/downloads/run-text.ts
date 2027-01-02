import type {
	EngineFailureKind,
	InstallPhaseId,
	WorkflowName,
	WorkflowRun,
} from '@amberite/contracts/engine'
import { useFormatNumber } from '@amberite/ui/composables/format-number'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import * as Formatter from 'effect/Formatter'

import { countedProgress, fractionOf, type TrackedRun } from './tracked-runs.ts'

/** What a run makes. */
const kinds = defineMessages({
	CreateInstance: { id: 'button.new-instance', defaultMessage: 'New instance' },
	CreateModpackInstance: { id: 'app.download-manager.modpack', defaultMessage: 'Modpack' },
	CreateSharedInstance: {
		id: 'app.download-manager.shared-instance',
		defaultMessage: 'Shared instance',
	},
	ImportInstance: {
		id: 'app.download-manager.imported-instance',
		defaultMessage: 'Imported instance',
	},
	CopyInstance: {
		id: 'app.download-manager.duplicated-instance',
		defaultMessage: 'Duplicated instance',
	},
	InstallExistingInstance: {
		id: 'app.download-manager.instance-installation',
		defaultMessage: 'Instance installation',
	},
	InstallPackToExistingInstance: {
		id: 'app.download-manager.modpack-installation',
		defaultMessage: 'Modpack installation',
	},
	ApplyShare: {
		id: 'app.download-manager.shared-instance-update',
		defaultMessage: 'Shared instance update',
	},
	BulkUpdateContent: {
		id: 'app.download-manager.bulk-update-content',
		defaultMessage: 'Updating {count, plural, one {# item} other {# items}}',
	},
} satisfies Record<WorkflowName, unknown>)

const phases = defineMessages({
	preparing_instance: {
		id: 'app.install.phase.preparing_instance',
		defaultMessage: 'Queued to install',
	},
	resolving_pack: { id: 'app.install.phase.resolving_pack', defaultMessage: 'Resolving content' },
	downloading_pack_file: {
		id: 'app.install.phase.downloading_pack_file',
		defaultMessage: 'Downloading pack file',
	},
	reading_pack_manifest: {
		id: 'app.install.phase.reading_pack_manifest',
		defaultMessage: 'Reading pack manifest',
	},
	downloading_content: {
		id: 'app.install.phase.downloading_content',
		defaultMessage: 'Downloading content',
	},
	extracting_overrides: {
		id: 'app.install.phase.extracting_overrides',
		defaultMessage: 'Extracting overrides',
	},
	resolving_minecraft: {
		id: 'app.install.phase.resolving_minecraft',
		defaultMessage: 'Resolving Minecraft',
	},
	resolving_loader: {
		id: 'app.install.phase.resolving_loader',
		defaultMessage: 'Resolving loader',
	},
	preparing_java: { id: 'app.install.phase.preparing_java', defaultMessage: 'Preparing Java' },
	downloading_minecraft: {
		id: 'app.install.phase.downloading_minecraft',
		defaultMessage: 'Downloading Minecraft',
	},
	running_loader_processors: {
		id: 'app.install.phase.running_loader_processors',
		defaultMessage: 'Running loader processors',
	},
	finalizing: { id: 'app.install.phase.finalizing', defaultMessage: 'Finalizing' },
	rolling_back: { id: 'app.install.phase.rolling_back', defaultMessage: 'Rolling back' },
} satisfies Record<InstallPhaseId, unknown>)

const javaSteps = defineMessages({
	resolving: {
		id: 'app.install.phase.preparing_java.resolving',
		defaultMessage: 'Preparing Java {version}',
	},
	fetching_metadata: {
		id: 'app.install.phase.preparing_java.fetching-metadata',
		defaultMessage: 'Fetching Java {version}',
	},
	downloading: {
		id: 'app.install.phase.preparing_java.downloading',
		defaultMessage: 'Downloading Java {version}',
	},
	extracting: {
		id: 'app.install.phase.preparing_java.extracting',
		defaultMessage: 'Extracting Java {version}',
	},
	validating: {
		id: 'app.install.phase.preparing_java.validating',
		defaultMessage: 'Validating Java {version}',
	},
})

const messages = defineMessages({
	canceled: { id: 'app.action-bar.install.summary.canceled', defaultMessage: 'Canceled' },
	unknownInstance: {
		id: 'app.action-bar.install.unknown-instance',
		defaultMessage: 'Unknown instance',
	},
	canceling: {
		id: 'app.download-manager.canceling',
		defaultMessage: 'Canceling installation…',
	},
	updatingSharedContent: {
		id: 'app.action-bar.install.updating-shared-content',
		defaultMessage: 'Updating shared content',
	},
})

const failures = defineMessages({
	downloadFailed: {
		id: 'app.action-bar.install.summary.download-failed',
		defaultMessage: "Download couldn't finish",
	},
	modrinthUnreachable: {
		id: 'app.action-bar.install.summary.modrinth-unreachable',
		defaultMessage: "Couldn't reach Modrinth",
	},
	packDownloadFailed: {
		id: 'app.action-bar.install.summary.pack-download-failed',
		defaultMessage: "Couldn't download pack",
	},
	badModpackFile: {
		id: 'app.action-bar.install.summary.bad-modpack-file',
		defaultMessage: "Couldn't read modpack",
	},
	invalidModpack: {
		id: 'app.action-bar.install.summary.invalid-modpack',
		defaultMessage: 'Modpack data invalid',
	},
	contentDownloadFailed: {
		id: 'app.action-bar.install.summary.content-download-failed',
		defaultMessage: "Couldn't download files",
	},
	corruptDownload: {
		id: 'app.action-bar.install.summary.corrupt-download',
		defaultMessage: 'Downloaded file is corrupt',
	},
	noWritePermission: {
		id: 'app.action-bar.install.summary.no-write-permission',
		defaultMessage: 'No permission to write',
	},
	couldNotSaveFiles: {
		id: 'app.action-bar.install.summary.could-not-save-files',
		defaultMessage: "Couldn't save files",
	},
	fileInUse: {
		id: 'app.action-bar.install.summary.file-in-use',
		defaultMessage: 'Close running games and servers, then try again',
	},
	invalidFilePath: {
		id: 'app.action-bar.install.summary.invalid-file-path',
		defaultMessage: 'File path is invalid',
	},
	instanceError: {
		id: 'app.action-bar.install.summary.instance-error',
		defaultMessage: "Couldn't prepare instance",
	},
	cleanupIncomplete: {
		id: 'app.action-bar.install.summary.cleanup-incomplete',
		defaultMessage: "Cleanup didn't finish",
	},
	javaSetupFailed: {
		id: 'app.action-bar.install.summary.java-setup-failed',
		defaultMessage: "Java setup couldn't finish",
	},
	minecraftSetupFailed: {
		id: 'app.action-bar.install.summary.minecraft-setup-failed',
		defaultMessage: 'Minecraft setup failed',
	},
	loaderSetupFailed: {
		id: 'app.action-bar.install.summary.loader-setup-failed',
		defaultMessage: 'Loader setup failed',
	},
	localDataError: {
		id: 'app.action-bar.install.summary.local-data-error',
		defaultMessage: "Couldn't update local data",
	},
	unexpectedError: {
		id: 'app.action-bar.install.summary.unexpected-error',
		defaultMessage: 'Something went wrong',
	},
})

const failureByKind: Partial<Record<EngineFailureKind, (typeof failures)[keyof typeof failures]>> =
	{
		modrinthApi: failures.modrinthUnreachable,
		archive: failures.badModpackFile,
		parse: failures.invalidModpack,
		hash: failures.corruptDownload,
		filesystem: failures.couldNotSaveFiles,
		fileInUse: failures.fileInUse,
		diskFull: failures.couldNotSaveFiles,
		permissionDenied: failures.noWritePermission,
		path: failures.invalidFilePath,
		java: failures.javaSetupFailed,
		noLoaderVersion: failures.loaderSetupFailed,
		database: failures.localDataError,
	}

const failureByPhase: Partial<Record<InstallPhaseId, (typeof failures)[keyof typeof failures]>> = {
	downloading_pack_file: failures.packDownloadFailed,
	resolving_pack: failures.invalidModpack,
	reading_pack_manifest: failures.invalidModpack,
	downloading_content: failures.contentDownloadFailed,
	extracting_overrides: failures.couldNotSaveFiles,
	resolving_minecraft: failures.minecraftSetupFailed,
	downloading_minecraft: failures.minecraftSetupFailed,
	resolving_loader: failures.loaderSetupFailed,
	running_loader_processors: failures.loaderSetupFailed,
	preparing_java: failures.javaSetupFailed,
	preparing_instance: failures.instanceError,
	rolling_back: failures.cleanupIncomplete,
}

/** What kind of run it is, such as "Modpack". */
export const kindOf = ({ formatMessage }: VIntl, { run, items }: TrackedRun) =>
	formatMessage(kinds[run.workflow], { count: items ?? 0 })

export const titleOf = (
	{ formatMessage }: VIntl,
	{ title, details }: WorkflowRun,
	instanceName: string | undefined,
) =>
	title ||
	(details.type === 'instance' && details.name) ||
	(details.type === 'modpack' && details.title) ||
	(instanceName ?? formatMessage(messages.unknownInstance))

/** What a run is doing, why it stopped, or once it is done what it was. */
export const textOf = (intl: VIntl, tracked: TrackedRun, canceling: boolean) => {
	const { formatMessage } = intl
	const { run, finishedAt } = tracked
	if (finishedAt !== null)
		return canceling ? formatMessage(messages.canceled) : kindOf(intl, tracked)
	if (run.status._tag === 'Failed') {
		const { kind, phase } = run.status.error
		if (kind === 'network')
			return formatMessage(
				phase === 'downloading_pack_file' ? failures.packDownloadFailed : failures.downloadFailed,
			)
		return formatMessage(failureByKind[kind] ?? failureByPhase[phase] ?? failures.unexpectedError)
	}
	if (canceling) return formatMessage(messages.canceling)
	if (run.phase === 'preparing_java' && run.details.type === 'java')
		return formatMessage(javaSteps[run.details.step], { version: run.details.major_version })
	if (run.workflow === 'ApplyShare' && run.phase === 'downloading_content')
		return formatMessage(messages.updatingSharedContent)
	return formatMessage(phases[run.phase])
}

const BYTE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte']
const byteUnit = (bytes: number) => {
	const at = Math.min(BYTE_UNITS.length - 1, Math.floor(Math.log10(Math.max(1, bytes)) / 3))
	return { unit: BYTE_UNITS[at] ?? 'byte', size: 1000 ** at }
}

const countsBytes = (run: WorkflowRun) => {
	switch (run.phase) {
		case 'downloading_pack_file':
		case 'extracting_overrides':
		case 'downloading_minecraft':
			return true
		case 'downloading_content':
			return run.progress?.secondary !== undefined
		case 'preparing_java':
			return run.details.type === 'java' && run.details.step === 'downloading'
		default:
			return false
	}
}

/** How far a run's phase is: "12.4 / 80 MB", "3 / 7" or "40%". */
export const progressLabelOf = (intl: VIntl, run: WorkflowRun) => {
	const progress = countedProgress(run)
	if (progress === null || progress.total <= 0) return ''
	const current = Math.max(0, Math.min(progress.current, progress.total))
	if (countsBytes(run)) {
		const { unit, size } = byteUnit(progress.total)
		const plain = new Intl.NumberFormat(intl.locale, { maximumFractionDigits: 1 })
		const withUnit = new Intl.NumberFormat(intl.locale, {
			style: 'unit',
			unit,
			unitDisplay: 'short',
			maximumFractionDigits: 1,
		})
		return `${plain.format(current / size)} / ${withUnit.format(progress.total / size)}`
	}
	if (run.phase === 'downloading_content' || run.phase === 'running_loader_processors') {
		const number = useFormatNumber(intl)
		return `${number(current)} / ${number(progress.total)}`
	}
	return new Intl.NumberFormat(intl.locale, { style: 'percent' }).format(fractionOf(run) ?? 0)
}

/** "4.21 MB/s", or nothing while no rate is known. */
export const rateLabel = (intl: VIntl, bytesPerSecond: number | null) => {
	if (bytesPerSecond === null || bytesPerSecond <= 0) return ''
	const rounded = Number(bytesPerSecond.toPrecision(3))
	const { unit, size } = byteUnit(rounded)
	return new Intl.NumberFormat(intl.locale, {
		style: 'unit',
		unit: `${unit}-per-second`,
		unitDisplay: 'short',
		minimumSignificantDigits: 3,
		maximumSignificantDigits: 3,
	}).format(rounded / size)
}

/** "40s", "3m" or "1h". */
export const etaLabel = (intl: VIntl, seconds: number | null) => {
	if (seconds === null || seconds <= 0) return ''
	const [unit, size] =
		seconds < 60
			? (['second', 1] as const)
			: seconds < 3600
				? (['minute', 60] as const)
				: (['hour', 3600] as const)
	return new Intl.NumberFormat(intl.locale, {
		style: 'unit',
		unit,
		unitDisplay: 'narrow',
		maximumFractionDigits: 0,
	}).format(Math.ceil(seconds / size))
}

/** A run whole, and why it stopped if it has, to hand to whoever helps. */
export const detailsOf = (run: WorkflowRun, title: string) => {
	const about = [
		title,
		`Workflow: ${run.workflow}`,
		`Phase: ${run.phase}`,
		`Details: ${JSON.stringify(run.details)}`,
	]
	if (run.status._tag !== 'Failed') return about.join('\n')
	const { message, kind, cause } = run.status.error
	return [
		...about,
		`Kind: ${kind}`,
		'',
		message,
		cause instanceof Error ? (cause.stack ?? cause.message) : Formatter.format(cause),
	].join('\n')
}
