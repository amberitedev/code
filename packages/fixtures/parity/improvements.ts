// Where the check skips a difference: the old App's mistakes, which copying would carry over, and
// one look the check reads two ways. Only the harness owner adds one, after looking at both Apps,
// and each one shows in the report, so a person can check what parity skips.

export interface Improvement {
	/** A case (`home@small`), a state at every size (`home`), or an area (`browse`). */
	readonly at: string
	/** A piece the check leaves out, by what it says. Its box is left out of the pictures too. */
	readonly piece?: string
	/** An animation the new App need not have, by part of what it moves or how. */
	readonly animation?: string
	/** What the old App gets wrong, and what the new App does instead. */
	readonly why: string
}

const flicker =
	'The old tab label flashes the selected color as the page opens, then fades to muted once the highlight is measured. The new one starts muted.'
const strayTip =
	'The old App leaves a sidebar instance tooltip open and stuck at the top-left of the page after navigating. The new App shows none.'
const pill =
	'Both tab highlights stretch towards the new tab over 80ms plus a 175ms trail; the old one animates clip-path, the new one two custom properties.'
const outline =
	"Leaving a rail link fades its focus outline's color over 46ms in the new App, from Tailwind 4's transition-colors. Nothing shows, since the outline is gone."
const ring =
	'A focused search box shows the same ring in both pictures; the new App draws it on the input frame, so the input itself animates another shadow list.'

const IMPROVEMENTS: ReadonlyArray<Improvement> = [
	{ at: 'instance', animation: 'color rgb(251, 243, 236) > rgb(171, 155, 141)', why: flicker },
	{ at: 'instance', animation: 'div "Survival"', why: strayTip },
	{ at: 'project/for-instance', animation: 'div "Survival"', why: strayTip },
	{ at: 'browse/from-instance', animation: 'div "Survival"', why: strayTip },
	{ at: 'instance', animation: 'clipPath inset(', why: pill },
	{ at: 'instance', animation: '--navtab-', why: pill },
	{ at: 'project', animation: 'clipPath inset(', why: pill },
	{ at: 'project', animation: '--navtab-', why: pill },
	{ at: 'instance/focus-tab', animation: 'outlineColor', why: outline },
	{ at: 'browse/focus-search', animation: 'outlineColor', why: outline },
	{ at: 'browse/search', animation: 'boxShadow', why: ring },
	{ at: 'browse/no-results', animation: 'boxShadow', why: ring },
	{ at: 'browse/focus-search', animation: 'boxShadow', why: ring },
	{ at: 'instance/content-search-empty', animation: 'boxShadow', why: ring },
]

/** The improvements that apply to a case. */
export const improvementsFor = (caseId: string) =>
	IMPROVEMENTS.filter(
		({ at }) => caseId === at || caseId.startsWith(`${at}@`) || caseId.startsWith(`${at}/`),
	)
