import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import type { App } from '../app.ts'
import { type Commands, Exact } from '../backend.ts'

const DEFAULT_SKINS = 'packages/app-lib/src/api/minecraft_skins/assets/default/default_skins.rs'

/** Settings, skins and the few facts the app asks about the computer it runs on. */
export function desktopHandlers(app: App) {
	let settings: object = {
		theme: 'dark',
		locale: 'en-US',
		default_page: 'Home',
		app_zoom: 100,
		advanced_rendering: true,
		telemetry: false,
		show_jump_in: true,
		show_play_time: true,
		show_files_tab_in_instances: true,
		show_worlds_tab_in_instances: true,
		show_screenshots_tab_in_instances: true,
		max_concurrent_downloads: 10,
		max_concurrent_writes: 10,
		extra_launch_args: [],
		custom_env_vars: [],
		memory: { maximum: 2048 },
		game_resolution: [854, 480],
		hooks: {},
		sandbox: {},
		migrated: true,
		// The app fills the gaps with its own defaults, which `false` would override.
		feature_flags: {},
		version: 1,
	}
	const skins = readDefaultSkins(NodePath.join(app.checkout, DEFAULT_SKINS))
	let equipped = skins[0]?.texture_key

	const { version } = JSON.parse(
		NodeFS.readFileSync(NodePath.join(app.checkout, 'apps/app-frontend/package.json'), 'utf8'),
	) as { version: string }

	return {
		'plugin:app|version': () => version,
		'plugin:settings|settings_get': () => new Exact(settings),
		'plugin:settings|settings_set': (args: { settings: object }) => {
			settings = args.settings
		},
		'plugin:onboarding-checklist|get_onboarding_checklist': () => ({
			has_created_instance: true,
			has_logged_into_minecraft: true,
			has_logged_into_modrinth: true,
		}),
		'plugin:minecraft-skins|get_available_skins': () =>
			skins.map((skin) => ({ ...skin, is_equipped: skin.texture_key === equipped })),
		'plugin:minecraft-skins|equip_skin': (args: { skin: { texture_key: string } }) => {
			equipped = args.skin.texture_key
		},
		'plugin:minecraft-skins|render_skin_preview': (args: { skin: { texture: string } }) =>
			args.skin.texture,
		'plugin:minecraft-skins|render_skin_head': (args: { skin: { texture: string } }) =>
			args.skin.texture,
		'plugin:minecraft-skins|normalize_skin_texture': (args: {
			texture: string | ReadonlyArray<number>
		}) =>
			typeof args.texture === 'string'
				? [...Buffer.from(args.texture.split('base64,')[1] ?? '', 'base64')]
				: args.texture,
		'plugin:jre|jre_get_max_memory': () => 16 * 1024 * 1024,
		'plugin:utils|get_os': () => 'Windows',
		'plugin:utils|get_image_thumbnail': ({ path }: { path: string }) =>
			`${app.origin}/__dev/file?path=${encodeURIComponent(path)}`,
		'plugin:utils|cache_remote_icon': ({ source }: { source: string }) => source,
		is_dev: () => true,
		are_updates_enabled: () => false,
	} satisfies Commands
}

/** Minecraft's default skins, which Modrinth keeps in its Rust source as data URLs. */
function readDefaultSkins(file: string) {
	const source = NodeFS.readFileSync(file, 'utf8')
	const text = (block: string, pattern: RegExp) => pattern.exec(block)?.[1]
	const sections = new Map(
		[...source.matchAll(/const (\w+): &str = "([^"]*)"/g)].map(([, name, value]) => [name, value]),
	)
	return source
		.split(/\bSkin \{/)
		.slice(1)
		.flatMap((block) => {
			const texture = text(block, /"(data:image\/png;base64,[^"]+)"/)
			const key = text(block, /texture_key: Arc::from\(\s*"([^"]+)"/)
			if (!texture || !key) return []
			return {
				texture_key: key,
				texture,
				name: text(block, /name: Some\(Arc::from\(\s*"([^"]+)"/) ?? null,
				section: sections.get(text(block, /section: Some\(Arc::from\(\s*(\w+)/)) ?? null,
				variant: text(block, /MinecraftSkinVariant::(\w+)/)?.toUpperCase() ?? 'CLASSIC',
				source: 'default',
			}
		})
}
