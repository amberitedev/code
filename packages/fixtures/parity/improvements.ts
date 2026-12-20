// Where the new App is meant to differ from the old one: the old App's mistakes, which copying
// would carry over. Only the harness owner adds one, after looking at both Apps, and each one
// shows in the report, so a person can check what parity skips.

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

const IMPROVEMENTS: ReadonlyArray<Improvement> = []

/** The improvements that apply to a case. */
export const improvementsFor = (caseId: string) =>
	IMPROVEMENTS.filter(
		({ at }) => caseId === at || caseId.startsWith(`${at}@`) || caseId.startsWith(`${at}/`),
	)
