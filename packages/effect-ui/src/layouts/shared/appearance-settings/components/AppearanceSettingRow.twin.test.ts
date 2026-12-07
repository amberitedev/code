import OldAppearanceSettingRow from '@modrinth/ui/src/layouts/shared/appearance-settings/components/AppearanceSettingRow.vue'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../../../testing/twin.ts'
import { AppearanceSettingRow } from './AppearanceSettingRow.ts'

for (const headingLevel of [2, 3] as const) {
	test(`an AppearanceSettingRow with an h${headingLevel} matches the original`, () =>
		twin({
			vue: {
				component: OldAppearanceSettingRow,
				props: {
					controlId: 'theme',
					title: 'Theme',
					description: 'How the App looks.',
					headingLevel,
				},
				slots: { default: () => vh('button', { 'aria-labelledby': 'theme-label' }, 'Dark') },
			},
			effect: (h) =>
				AppearanceSettingRow(h, {
					controlId: 'theme',
					title: 'Theme',
					description: 'How the App looks.',
					headingLevel,
					control: (labelledBy) => h.button.attr('aria-labelledby', labelledBy).children('Dark'),
				}),
		}))
}
