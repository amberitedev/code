import { defineRule } from '@oxlint/plugins'

// Not from T3 Code: its docs state the rule, and Amberite enforces it. Effect's root export has one
// namespace per module (`Effect`, `Schema`, ...) and a few lowercase helpers (`pipe`, `flow`).
export default defineRule({
	meta: {
		type: 'problem',
		docs: {
			description: "Import each Effect module as a namespace from its own path, not from 'effect'.",
		},
	},
	create(context) {
		return {
			ImportDeclaration(node) {
				if (node.source.value !== 'effect') return
				for (const specifier of node.specifiers) {
					if (specifier.type !== 'ImportSpecifier') continue
					const imported = specifier.imported
					const name = imported.type === 'Identifier' ? imported.name : String(imported.value)
					if (!/^[A-Z]/u.test(name)) continue
					context.report({
						node: specifier,
						message: `Import ${name} as a namespace: import * as ${name} from 'effect/${name}'.`,
					})
				}
			},
		}
	},
})
