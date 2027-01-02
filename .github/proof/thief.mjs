// Takes each of these ports for a moment, over and over, until its input ends. Says which it got.
import * as dgram from 'node:dgram'
import * as net from 'node:net'

const wanted = JSON.parse(process.argv[2])
const from = Date.now()
const got = new Map()
let tries = 0
let on = true
process.stdin.on('end', () => (on = false)).resume()
const grab = (protocol, host, port) =>
	new Promise((resolve) => {
		const it = protocol === 'tcp' ? net.createServer() : dgram.createSocket(host.includes(':') ? 'udp6' : 'udp4')
		it.once('error', () => resolve(false))
		it.once('listening', () => it.close(() => resolve(true)))
		if (protocol === 'tcp') it.listen(port, host)
		else it.bind(port, host)
	})
while (on) {
	for (const one of wanted) {
		tries++
		const name = one.join(' ')
		if ((await grab(...one)) && !got.has(name)) got.set(name, `${name} after ${Date.now() - from} ms`)
	}
	await new Promise((done) => setTimeout(done, 20))
}
process.stdout.write(JSON.stringify({ tries, got: [...got.values()] }))
