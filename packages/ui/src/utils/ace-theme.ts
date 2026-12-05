// `esm-resolver` reads the global `ace`, so `ace-core` must be evaluated first.
// eslint-disable-next-line simple-import-sort/imports
import './ace-core'
import 'ace-builds/esm-resolver'

import cssText from '@modrinth/assets/styles/ace.css?raw'
import type ace from 'ace-builds'

import { aceDefine } from './ace-define'

aceDefine(
	'ace/theme/modrinth',
	['require', 'exports', 'module', 'ace/lib/dom'],
	function (require: typeof ace.require, exports: Record<string, unknown>, _module: unknown) {
		exports.isDark = false
		exports.cssClass = 'ace-modrinth'
		exports.cssText = cssText

		const dom = require('ace/lib/dom')
		dom.importCssString(exports.cssText, exports.cssClass, false)
	},
)
