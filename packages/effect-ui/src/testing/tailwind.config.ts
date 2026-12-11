import preset from '@modrinth/tooling-config/tailwind/tailwind-preset.ts'
import type { Config } from 'tailwindcss'

// Twin tests' Tailwind: the old App's preset, over the Vue originals and the ports.
export default {
	content: {
		relative: true,
		files: ['../**/*.ts', '../../../ui/src/**/*.{vue,ts}', '../../../../apps/app-ui/src/**/*.ts'],
	},
	presets: [preset],
} satisfies Config
