// The landing page is being chosen: `/` is the first of these and `/1` to `/5` are all of them.
// When one is picked, it becomes `pages/index.astro` and the rest of this folder goes.
import Evening from './evening.astro'
import Poster from './poster.astro'
import Receipt from './receipt.astro'
import Switches from './switches.astro'
import Terminal from './terminal.astro'

export const variants = [
	{ name: 'Receipt', Page: Receipt },
	{ name: 'Terminal', Page: Terminal },
	{ name: 'Three switches', Page: Switches },
	{ name: 'Poster', Page: Poster },
	{ name: 'One evening', Page: Evening },
]
