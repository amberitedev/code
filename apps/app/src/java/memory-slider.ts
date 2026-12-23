import { Slider } from '@amberite/ui/components/base/Slider'
import type { Html } from 'effect/ui/html'

const MIN_MEMORY_MB = 512
const FIRST_SNAP_POINT_MB = 2048

/**
 * The memory an instance may use, in MB, from 512 MB to all of this computer's: `systemKiB`, as
 * `SystemMemory` gives it. Each doubling from 2 GB is marked, and a drag near one lands on it.
 */
export const memorySlider = <M>(
	h: Html.H<M>,
	{
		systemKiB,
		value,
		label,
		onInput,
		onChange,
	}: {
		readonly systemKiB: number
		readonly value: number
		readonly label: string
		readonly onInput: (value: number) => M
		readonly onChange: (value: number) => M
	},
) => {
	const max = Math.floor(systemKiB / 1024)
	const snapPoints: Array<number> = []
	for (let point = FIRST_SNAP_POINT_MB; point <= max; point *= 2) snapPoints.push(point)
	return Slider(h, {
		value: Math.min(Math.max(value, MIN_MEMORY_MB), max),
		min: MIN_MEMORY_MB,
		max,
		step: 64,
		snapPoints,
		snapRange: MIN_MEMORY_MB,
		minLabel: `${MIN_MEMORY_MB} MB`,
		maxLabel: `${Number((max / 1024).toFixed(1))} GB`,
		unit: 'MB',
		label,
		onInput,
		onChange,
	})
}
