// The landing page is being chosen: `/` is the first of these and `/1` to `/5` are all of them.
// When one is picked, `app.ts` draws it at `/` and the rest of this folder goes.
import { EveningLanding } from './evening.ts'
import { PosterLanding } from './poster.ts'
import { ReceiptLanding } from './receipt.ts'
import { SwitchesLanding } from './switches.ts'
import { TerminalLanding } from './terminal.ts'

export const variants = [
	{ id: '1', name: 'Receipt', view: ReceiptLanding },
	{ id: '2', name: 'Terminal', view: TerminalLanding },
	{ id: '3', name: 'Three switches', view: SwitchesLanding },
	{ id: '4', name: 'Poster', view: PosterLanding },
	{ id: '5', name: 'One evening', view: EveningLanding },
] as const
