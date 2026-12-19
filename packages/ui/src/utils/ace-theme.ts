// `esm-resolver` reads the global `ace`, so `ace-core` must be evaluated first.
import './ace-core.ts'
import 'ace-builds/esm-resolver'

import cssText from '@modrinth/assets/styles/ace.css?raw'

import { aceDefine } from './ace-define.ts'

interface AceDom {
	importCssString(cssText: string, id?: string, target?: boolean): void
}

aceDefine(
	'ace/theme/modrinth',
	['require', 'exports', 'module', 'ace/lib/dom'],
	function (
		require: (id: 'ace/lib/dom') => AceDom,
		exports: Record<string, unknown>,
		_module: unknown,
	) {
		exports.isDark = false
		exports.cssClass = 'ace-modrinth'
		exports.cssText = cssText

		const dom = require('ace/lib/dom')
		dom.importCssString(cssText, 'ace-modrinth', false)
	},
)
