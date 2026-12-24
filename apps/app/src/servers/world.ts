import * as Schema from 'effect/Schema'
import * as Struct from 'effect/Struct'

import {
	GAMEMODES,
	gamemodeOf,
	gamemodeProperties,
	knownProperties,
	type PropertyChanges,
} from './properties.ts'

export const DIFFICULTIES = ['peaceful', 'easy', 'normal', 'hard'] as const
export const WORLD_TYPES = [
	'minecraft:normal',
	'minecraft:flat',
	'minecraft:large_biomes',
	'minecraft:amplified',
	'minecraft:single_biome_surface',
] as const
export const GENERATORS = ['default', 'flat', 'custom'] as const

/** The world a server starts with, as the last step of its setup asks for it. */
export const World = Schema.Struct({
	gamemode: Schema.Literals(GAMEMODES),
	difficulty: Schema.Literals(DIFFICULTIES),
	worldType: Schema.Literals(WORLD_TYPES),
	seed: Schema.String,
	structures: Schema.Boolean,
	generator: Schema.Literals(GENERATORS),
	generatorCustom: Schema.String,
})
export type World = typeof World.Type

export const WorldChanges = World.mapFields(Struct.map(Schema.optionalKey))
export type WorldChanges = typeof WorldChanges.Type

export const initialWorld: World = {
	gamemode: 'survival',
	difficulty: 'normal',
	worldType: 'minecraft:normal',
	seed: '',
	structures: true,
	generator: 'default',
	generatorCustom: '',
}

/** How a server that has a world plays it now. */
export const savedWorld = (saved: PropertyChanges): World => ({
	...initialWorld,
	gamemode: gamemodeOf(saved),
	difficulty: DIFFICULTIES.find((each) => each === saved['difficulty']) ?? 'easy',
})

/**
 * The world as `SetProperties` takes it. Minecraft only reads the seed, type and generation while it
 * makes a world, so they are left alone unless the server is `fresh`.
 */
export const worldProperties = (world: WorldChanges, fresh: boolean) =>
	knownProperties({
		...(world.difficulty !== undefined && { difficulty: world.difficulty }),
		...(world.gamemode !== undefined && gamemodeProperties(world.gamemode)),
		...(fresh && {
			levelSeed: world.seed || null,
			levelType: world.worldType ?? null,
			generateStructures: world.structures === undefined ? null : String(world.structures),
			generatorSettings:
				world.generator === 'flat'
					? ''
					: world.generator === 'custom' && world.generatorCustom
						? // A property is one line of the file.
							world.generatorCustom.replace(/\s*[\r\n]+\s*/g, ' ')
						: null,
		}),
	})
