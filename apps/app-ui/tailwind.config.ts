import preset from '@modrinth/tooling-config/tailwind/tailwind-preset.ts'
import type { Config } from 'tailwindcss'

export default {
	// To this file, not to where the command runs.
	content: {
		relative: true,
		files: ['./src/**/*.ts', '../../packages/effect-ui/src/**/*.ts'],
	},
	presets: [preset],
} satisfies Config
