import { describe, expect, it } from 'vite-plus/test'

import { detectLogLevel } from './log-level.ts'

describe('detectLogLevel', () => {
	it('detects standard log levels and error stack traces', () => {
		expect(detectLogLevel('[12:00:00] [Server thread/INFO]: Done')).toBe('info')
		expect(detectLogLevel('[System] [CHAT] hello')).toBe('info')
		expect(detectLogLevel('[12:00:00] [Server thread/WARN]: Lag')).toBe('warn')
		expect(detectLogLevel('[12:00:00] [main/DEBUG]: Loading')).toBe('debug')
		expect(detectLogLevel('[12:00:00] [main/TRACE]: Byte')).toBe('trace')
		expect(detectLogLevel('[12:00:00] [main/ERROR]: Crash')).toBe('error')
		expect(detectLogLevel('java.lang.NullPointerException: boom')).toBe('error')
		expect(detectLogLevel('\tat net.minecraft.Server.run(Server.java:10)')).toBe('error')
		expect(detectLogLevel('plain text line')).toBeNull()
	})
})
