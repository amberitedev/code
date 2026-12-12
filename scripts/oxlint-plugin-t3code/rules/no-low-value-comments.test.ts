import { describe } from 'vitest'

import { createOxlintRuleHarness } from '../test/utils.ts'

const rule = createOxlintRuleHarness('t3code/no-low-value-comments')

describe('t3code/no-low-value-comments', () => {
	rule.valid(
		'allows a comment that says why',
		`// The backend retries once: Workers drop the first connection after a deploy.\nexport const retries = 1;`,
	)

	rule.valid(
		'allows a four line comment',
		`/**\n * One.\n * Two.\n * Three.\n * Four.\n */\nexport const value = 1;`,
	)

	rule.invalid(
		'reports a comment that repeats the name below it',
		`// Threads\nexport const Threads = 1;`,
	)

	rule.invalid(
		'reports a section divider',
		`// ----------------------------------------------------- errors\nexport const value = 1;`,
	)

	rule.invalid(
		'reports a comment of more than four lines',
		`/**\n * One.\n * Two.\n * Three.\n * Four.\n * Five.\n */\nexport const value = 1;`,
	)

	rule.invalid('reports a TODO with no issue', `// TODO: tidy this\nexport const value = 1;`)
})
