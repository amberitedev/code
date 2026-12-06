// The old UI's own Vite config, built as one bundle: a lazy page then loads without a request,
// so whether it is there yet never depends on how fast the machine answered.

import { mergeConfig } from 'vite'

import base from '../../app-frontend/vite.config.ts'

export default mergeConfig(base, {
	build: { rolldownOptions: { output: { codeSplitting: false } } },
})
