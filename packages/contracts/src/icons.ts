/** Icons made in the icon editor, which instances, servers and shares carry. */
import * as Schema from 'effect/Schema'

const HexColor = Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/))

/** What is drawn behind an icon's symbol. */
export const IconBackground = Schema.Union([
	Schema.Struct({ type: Schema.Literal('color'), value: HexColor }),
	Schema.Struct({
		type: Schema.Literal('linear-top-down-gradient'),
		top_color: HexColor,
		bottom_color: HexColor,
	}),
])
export type IconBackground = typeof IconBackground.Type

/** A symbol of the App's catalog drawn over a background. Only the symbol id's format is checked. */
export const IconConfig = Schema.Struct({
	background: IconBackground,
	symbol: Schema.String.check(Schema.isPattern(/^[a-z0-9_]{1,64}$/)),
})
export type IconConfig = typeof IconConfig.Type
