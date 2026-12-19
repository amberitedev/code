import BlocksIcon from '@modrinth/assets/icons/blocks.svg?view'
import CompassIcon from '@modrinth/assets/icons/compass.svg?view'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import PickaxeIcon from '@modrinth/assets/icons/pickaxe.svg?view'
import UnknownIcon from '@modrinth/assets/icons/unknown.svg?view'

import { defineMessage } from '../composables/i18n.ts'

export const GAME_MODES = {
	survival: {
		icon: PickaxeIcon,
		message: defineMessage({
			id: 'instance.worlds.game_mode.survival',
			defaultMessage: 'Survival mode',
		}),
	},
	creative: {
		icon: BlocksIcon,
		message: defineMessage({
			id: 'instance.worlds.game_mode.creative',
			defaultMessage: 'Creative mode',
		}),
	},
	adventure: {
		icon: CompassIcon,
		message: defineMessage({
			id: 'instance.worlds.game_mode.adventure',
			defaultMessage: 'Adventure mode',
		}),
	},
	spectator: {
		icon: EyeIcon,
		message: defineMessage({
			id: 'instance.worlds.game_mode.spectator',
			defaultMessage: 'Spectator mode',
		}),
	},
	unknown: {
		icon: UnknownIcon,
		message: defineMessage({
			id: 'instance.worlds.game_mode.unknown',
			defaultMessage: 'Unknown game mode',
		}),
	},
}
