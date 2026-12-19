import { assert, describe } from 'vitest'

import { createOxlintRuleHarness } from '../test/utils.ts'

const rule = createOxlintRuleHarness('t3code/namespace-effect-imports')

describe('t3code/namespace-effect-imports', () => {
	rule.valid(
		'allows namespaces from their own path, and the lowercase helpers',
		`
      import * as Effect from "effect/Effect";
      import type * as Schema from "effect/Schema";
      import { pipe } from "effect";
      import { Html } from "effect/ui/html";

      export const run = pipe(Effect.succeed(1), Effect.map((n) => n + 1));
      export type Input = Schema.Schema.Type<typeof Schema.String>;
    `,
	)

	rule.invalid(
		'reports a module named from the root',
		`
      import { Effect, pipe } from "effect";
      export const run = pipe(Effect.succeed(1));
    `,
		(output) => {
			assert.match(output, /import \* as Effect from 'effect\/Effect'/)
		},
	)

	rule.invalid(
		'reports a type import of a module',
		`
      import type { Schema } from "effect";
      export type Input = Schema.Schema.Type<typeof Schema.String>;
    `,
		(output) => {
			assert.match(output, /import \* as Schema from 'effect\/Schema'/)
		},
	)
})
