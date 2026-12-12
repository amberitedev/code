/**
 * @see https://prettier.io/docs/configuration
 * @type {import("prettier").Config}
 */
module.exports = {
	semi: false,
	singleQuote: true,
	plugins: [
		// The Tailwind CSS plugin's transitive import sort plugin breaks TypeScript type annotations.
		// Only the frontend project enables it, to keep the bug from spreading to the monorepo. See
		// https://github.com/tailwindlabs/prettier-plugin-tailwindcss/issues/338
		'prettier-plugin-tailwindcss',
		'prettier-plugin-toml',
		'prettier-plugin-sql-cst',
		'@prettier/plugin-xml',
	],
	overrides: [
		{
			files: ['*.jsonc'],
			options: {
				parser: 'jsonc',
				// By spec, JSONC only extends JSON with comment support, not trailing commas as Prettier likes to add
				trailingComma: 'none',
			},
		},
	],
	xmlWhitespaceSensitivity: 'ignore',
}
