import { Accordion } from '@amberite/ui/components/base/Accordion'
import { Combobox } from '@amberite/ui/components/base/Combobox'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { Textarea } from '@amberite/ui/components/base/inputs/Textarea'
import { TabFrame } from '@amberite/ui/components/base/TabFrame'
import { Toggle } from '@amberite/ui/components/base/Toggle'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import SettingsIcon from '@modrinth/assets/icons/settings.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { GAMEMODES } from '../../properties.ts'
import {
	DIFFICULTIES,
	GENERATORS,
	type World,
	WORLD_TYPES,
	type WorldChanges,
} from '../../world.ts'

const messages = defineMessages({
	gamemode: { id: 'creation-flow.modal.final-config.gamemode.label', defaultMessage: 'Gamemode' },
	survival: {
		id: 'creation-flow.modal.final-config.gamemode.survival',
		defaultMessage: 'Survival',
	},
	creative: {
		id: 'creation-flow.modal.final-config.gamemode.creative',
		defaultMessage: 'Creative',
	},
	hardcore: {
		id: 'creation-flow.modal.final-config.gamemode.hardcore',
		defaultMessage: 'Hardcore',
	},
	difficulty: {
		id: 'creation-flow.modal.final-config.difficulty.label',
		defaultMessage: 'Difficulty',
	},
	peaceful: {
		id: 'creation-flow.modal.final-config.difficulty.peaceful',
		defaultMessage: 'Peaceful',
	},
	easy: { id: 'creation-flow.modal.final-config.difficulty.easy', defaultMessage: 'Easy' },
	normal: { id: 'creation-flow.modal.final-config.difficulty.normal', defaultMessage: 'Normal' },
	hard: { id: 'creation-flow.modal.final-config.difficulty.hard', defaultMessage: 'Hard' },
	worldType: {
		id: 'creation-flow.modal.final-config.world-type.label',
		defaultMessage: 'World type',
	},
	worldTypeDefault: {
		id: 'creation-flow.modal.final-config.world-type.default',
		defaultMessage: 'Default',
	},
	worldTypeSuperflat: {
		id: 'creation-flow.modal.final-config.world-type.superflat',
		defaultMessage: 'Superflat',
	},
	worldTypeLargeBiomes: {
		id: 'creation-flow.modal.final-config.world-type.large-biomes',
		defaultMessage: 'Large Biomes',
	},
	worldTypeAmplified: {
		id: 'creation-flow.modal.final-config.world-type.amplified',
		defaultMessage: 'Amplified',
	},
	worldTypeSingleBiome: {
		id: 'creation-flow.modal.final-config.world-type.single-biome',
		defaultMessage: 'Single Biome',
	},
	seed: { id: 'creation-flow.modal.final-config.world-seed.label', defaultMessage: 'World seed' },
	optional: {
		id: 'creation-flow.modal.final-config.world-seed.optional',
		defaultMessage: '(Optional)',
	},
	seedPlaceholder: {
		id: 'creation-flow.modal.final-config.world-seed.placeholder',
		defaultMessage: 'Enter world seed',
	},
	seedDescription: {
		id: 'creation-flow.modal.final-config.world-seed.description',
		defaultMessage: 'Leave blank for a random seed.',
	},
	additional: {
		id: 'creation-flow.modal.final-config.additional-settings.title',
		defaultMessage: 'Additional settings',
	},
	structures: {
		id: 'creation-flow.modal.final-config.generate-structures.label',
		defaultMessage: 'Generate structures',
	},
	structuresDescription: {
		id: 'creation-flow.modal.final-config.generate-structures.description',
		defaultMessage:
			'Controls whether villages, strongholds, and other structures generate in new chunks.',
	},
	generator: {
		id: 'creation-flow.modal.final-config.generator-settings.label',
		defaultMessage: 'Generator settings',
	},
	generatorDefault: {
		id: 'creation-flow.modal.final-config.generator-settings.default',
		defaultMessage: 'Default',
	},
	generatorFlat: {
		id: 'creation-flow.modal.final-config.generator-settings.flat',
		defaultMessage: 'Flat',
	},
	generatorCustom: {
		id: 'creation-flow.modal.final-config.generator-settings.custom',
		defaultMessage: 'Custom',
	},
	generatorJson: {
		id: 'creation-flow.modal.final-config.generator-settings-json.placeholder',
		defaultMessage: 'Enter generator settings JSON',
	},
	generatorDescription: {
		id: 'creation-flow.modal.final-config.generator-settings.description',
		defaultMessage: 'Used for advanced world customization such as custom Superflat layers.',
	},
})

/** The last step of a server's setup: the world it starts with, or how to play the one it keeps. */
export const WorldFields = <M>(
	h: Html.H<M>,
	{
		intl,
		world,
		fresh,
		onChange,
	}: {
		readonly intl: VIntl
		readonly world: World
		/** It has no world yet, so how one is made is asked too. */
		readonly fresh: boolean
		readonly onChange: (changes: WorldChanges) => M
	},
) => {
	const t = intl.formatMessage
	const gamemodeLabel = {
		survival: messages.survival,
		creative: messages.creative,
		hardcore: messages.hardcore,
	} as const
	const difficultyLabel = {
		peaceful: messages.peaceful,
		easy: messages.easy,
		normal: messages.normal,
		hard: messages.hard,
	} as const
	const worldTypeLabel = {
		'minecraft:normal': messages.worldTypeDefault,
		'minecraft:flat': messages.worldTypeSuperflat,
		'minecraft:large_biomes': messages.worldTypeLargeBiomes,
		'minecraft:amplified': messages.worldTypeAmplified,
		'minecraft:single_biome_surface': messages.worldTypeSingleBiome,
	} as const
	const generatorLabel = {
		default: messages.generatorDefault,
		flat: messages.generatorFlat,
		custom: messages.generatorCustom,
	} as const
	const field = (label: string, ...content: ReadonlyArray<View.Content<M, never> | false>) =>
		h.div
			.class('flex flex-col gap-2')
			.children(h.span.class('font-semibold text-contrast').children(label), ...content)

	const play = [
		field(
			t(messages.gamemode),
			TabFrame(h, {
				label: t(messages.gamemode),
				layout: 'full',
				tabs: GAMEMODES.map((mode) => ({
					value: mode,
					label: t(gamemodeLabel[mode]),
				})),
				value: world.gamemode,
				onSelect: (gamemode) => onChange({ gamemode }),
			}),
		),
		world.gamemode !== 'hardcore' &&
			field(
				t(messages.difficulty),
				TabFrame(h, {
					label: t(messages.difficulty),
					layout: 'full',
					tabs: DIFFICULTIES.map((value) => ({
						value,
						label: t(difficultyLabel[value]),
					})),
					value: world.difficulty,
					onSelect: (difficulty) => onChange({ difficulty }),
				}),
			),
	]
	if (!fresh) return play

	return [
		...play,
		field(
			t(messages.worldType),
			Combobox(h, {
				key: 'world-type',
				class: 'w-full max-w-72',
				label: t(messages.worldType),
				value: world.worldType,
				options: WORLD_TYPES.map((type) => ({
					value: type,
					label: t(worldTypeLabel[type]),
				})),
				onSelect: (worldType) => onChange({ worldType }),
			}),
		),
		h.div.class('flex flex-col gap-2').children(
			h.span
				.class('font-semibold text-contrast')
				.children(
					t(messages.seed),
					' ',
					h.span.class('font-normal text-secondary').children(t(messages.optional)),
				),
			Input(h, {
				key: 'seed',
				value: world.seed,
				placeholder: t(messages.seedPlaceholder),
				onInput: (value) => onChange({ seed: String(value ?? '') }),
			}),
			h.span.class('text-sm text-secondary').children(t(messages.seedDescription)),
		),
		h.div.class('h-px w-full bg-surface-5'),
		Accordion(h, {
			key: 'additional',
			props: {
				overflowVisible: true,
				buttonClass: 'w-full bg-transparent m-0 p-0 border-none',
				hasTitle: true,
			},
			slots: {
				title: [
					SettingsIcon(h).class('size-4 shrink-0 text-primary'),
					h.span.class('text-lg font-semibold text-contrast').children(t(messages.additional)),
				],
				body: h.div.class('flex flex-col gap-4 pt-4').children(
					h.div.class('flex w-full flex-row items-center justify-between gap-4').children(
						h.div
							.class('flex flex-col gap-1')
							.children(
								h.span.class('font-semibold text-contrast').children(t(messages.structures)),
								h.span.class('text-sm text-secondary').children(t(messages.structuresDescription)),
							),
						Toggle(h, {
							key: 'structures',
							value: world.structures,
							label: t(messages.structures),
							onInput: (structures) => onChange({ structures }),
						}).class('shrink-0'),
					),
					field(
						t(messages.generator),
						Combobox(h, {
							key: 'generator',
							class: 'w-full max-w-72',
							label: t(messages.generator),
							value: world.generator,
							options: GENERATORS.map((mode) => ({
								value: mode,
								label: t(generatorLabel[mode]),
							})),
							onSelect: (generator) => onChange({ generator }),
						}),
						world.generator === 'custom' &&
							Textarea(h, {
								value: world.generatorCustom,
								rows: 4,
								placeholder: t(messages.generatorJson),
								inputClass: 'font-mono',
								onInput: (generatorCustom) => onChange({ generatorCustom }),
							}),
						h.span.class('text-sm text-secondary').children(t(messages.generatorDescription)),
					),
				),
			},
		}),
	]
}
