import * as Effect from 'effect/Effect'
import { KeyValueStore } from 'effect/persistence'
import { Component } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { HtmlScene } from 'effect/ui/html/testing'
import { it } from '@effect/vitest'
import { expect } from 'vitest'

import { ApplyTheme, ColorTheme, ProvideTheme, storedTheme } from './theme.ts'

const DARK = '(prefers-color-scheme: dark)'

it.effect('a system theme follows the system', () =>
	Effect.map(
		HtmlScene.make(
			ProvideTheme,
			{ initial: 'system' as const },
			{ elements: Html, view: (_, h) => h.div() },
		),
		(s) => {
			const applied = (preferred: 'system', active: 'cocoa' | 'light') =>
				ApplyTheme.make({ preferred, active })
			s.expectExact(applied('system', 'cocoa'))
				.resolve(applied('system', 'cocoa'), Component.noop)
				.mediaQuery(DARK, false)
				.expectExact(applied('system', 'light'))
				.resolve(applied('system', 'light'), Component.noop)
		},
	),
)

it.effect('a system theme shows the dark theme last picked while the system is dark', () =>
	Effect.map(
		HtmlScene.make(
			ProvideTheme,
			{ initial: 'oled' as const },
			{ elements: Html, view: (_, h) => h.div() },
		),
		(s) => {
			s.resolve(ApplyTheme, Component.noop)
				.subscription('settings-theme:null', { _tag: 'PickedTheme', theme: 'system' })
				.expectExact(ApplyTheme.make({ preferred: 'system', active: 'oled' }))
				.resolve(ApplyTheme, Component.noop)
		},
	),
)

it.effect('the stored theme is the last one kept, else cocoa', () =>
	Effect.gen(function* () {
		expect(yield* storedTheme).toBe('cocoa')
		const store = KeyValueStore.toSchemaStore(yield* KeyValueStore.KeyValueStore, ColorTheme)
		yield* store.set('theme', 'retro')
		expect(yield* storedTheme).toBe('retro')
		yield* (yield* KeyValueStore.KeyValueStore).set('theme', 'not a theme')
		expect(yield* storedTheme).toBe('cocoa')
	}).pipe(Effect.provide(KeyValueStore.layerMemory)),
)
