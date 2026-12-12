// T3 Code's lint rules, copied from its oxlint-plugin-t3code. The rules that only fit its React,
// React Native and product code are left out. docs/internals/testing.md and effect-services.md explain
// what they enforce. Test files may also be `*.e2e.ts` (our scenarios).
import { definePlugin } from '@oxlint/plugins'

import namespaceEffectImports from './rules/namespace-effect-imports.ts'
import namespaceNodeImports from './rules/namespace-node-imports.ts'
import noDomTestEnvironment from './rules/no-dom-test-environment.ts'
import noEmDashCopy from './rules/no-em-dash-copy.ts'
import noFrameWaitsInBrowserTests from './rules/no-frame-waits-in-browser-tests.ts'
import noInlineSchemaCompile from './rules/no-inline-schema-compile.ts'
import noLowValueComments from './rules/no-low-value-comments.ts'
import noManualEffectRuntimeInTests from './rules/no-manual-effect-runtime-in-tests.ts'
import noPollingLoopInTests from './rules/no-polling-loop-in-tests.ts'
import noRealTimeWaitInTests from './rules/no-real-time-wait-in-tests.ts'
import noTestInLoop from './rules/no-test-in-loop.ts'
import noTestTimeoutOrUnreasonedSkip from './rules/no-test-timeout-or-unreasoned-skip.ts'
import noUnscopedHas from './rules/no-unscoped-has.ts'
import noWallClockInTests from './rules/no-wall-clock-in-tests.ts'
import preferCatchTags from './rules/prefer-catch-tags.ts'
import preferEffectFn from './rules/prefer-effect-fn.ts'
import requireSuppressionReason from './rules/require-suppression-reason.ts'

export default definePlugin({
	meta: { name: 't3code' },
	rules: {
		'namespace-effect-imports': namespaceEffectImports,
		'namespace-node-imports': namespaceNodeImports,
		'no-dom-test-environment': noDomTestEnvironment,
		'no-em-dash-copy': noEmDashCopy,
		'no-frame-waits-in-browser-tests': noFrameWaitsInBrowserTests,
		'no-inline-schema-compile': noInlineSchemaCompile,
		'no-low-value-comments': noLowValueComments,
		'no-manual-effect-runtime-in-tests': noManualEffectRuntimeInTests,
		'no-polling-loop-in-tests': noPollingLoopInTests,
		'no-real-time-wait-in-tests': noRealTimeWaitInTests,
		'no-test-in-loop': noTestInLoop,
		'no-test-timeout-or-unreasoned-skip': noTestTimeoutOrUnreasonedSkip,
		'no-unscoped-has': noUnscopedHas,
		'no-wall-clock-in-tests': noWallClockInTests,
		'prefer-catch-tags': preferCatchTags,
		'prefer-effect-fn': preferEffectFn,
		'require-suppression-reason': requireSuppressionReason,
	},
})
