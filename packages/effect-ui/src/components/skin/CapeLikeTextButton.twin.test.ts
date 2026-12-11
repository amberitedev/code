import XIcon from '@modrinth/assets/icons/x.svg?component'
import XIconView from '@modrinth/assets/icons/x.svg?view'
import OldCapeLikeTextButton from '@modrinth/ui/src/components/skin/CapeLikeTextButton.vue'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../testing/twin.ts'
import { CapeLikeTextButton } from './CapeLikeTextButton.ts'

for (const highlighted of [true, false]) {
	test(`a CapeLikeTextButton ${highlighted ? 'highlighted' : 'plain'} matches the original`, () =>
		twin({
			vue: {
				component: OldCapeLikeTextButton,
				props: { highlighted, tooltip: 'No cape' },
				slots: { icon: () => vh(XIcon), default: () => vh('span', 'None') },
			},
			effect: (h) =>
				CapeLikeTextButton(h, {
					highlighted,
					tooltip: 'No cape',
					icon: XIconView(h),
					label: h.span('None'),
					onClick: 'clicked',
				}),
			steps: [{ hover: 'button' }],
		}))
}
