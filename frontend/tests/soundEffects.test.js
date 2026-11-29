import assert from 'node:assert/strict'
import test from 'node:test'
import { playSound, prepareSoundEffects } from '../src/services/soundEffects.js'

test('the two MP3 effects preload, play directly, restart, and report failures', async t => {
	const originalAudio = globalThis.Audio
	const instances = [], played = [], warnings = []
	globalThis.Audio = class {
		constructor(src) { this.src = src; this.currentTime = 0; instances.push(this) }
		async play() { played.push(this.src) }
		pause() { this.paused = true }
	}
	t.mock.method(console, 'warn', (...args) => warnings.push(args))
	t.after(() => { globalThis.Audio = originalAudio })
	const cleanup = prepareSoundEffects()
	assert.deepEqual(instances.map(audio => audio.src), ['/sounds/notification.mp3', '/sounds/place-piece.mp3'])
	assert.ok(instances.every(audio => audio.preload === 'auto'))

	await playSound('place-piece')
	await playSound('notification')
	assert.deepEqual(played, ['/sounds/place-piece.mp3', '/sounds/notification.mp3'])
	instances[1].currentTime = 0.05
	await playSound('place-piece')
	assert.equal(instances[1].currentTime, 0, 'Repeated placements restart the effect')
	assert.equal(instances.length, 2, 'Audio elements are reused')
	await playSound('select-piece')
	await playSound('rotate-or-flip')
	await playSound('your-turn')
	assert.equal(played.length, 3, 'Removed effects stay silent')

	const failure = new Error('Browser blocked playback')
	instances[1].play = async () => { throw failure }
	await assert.doesNotReject(playSound('place-piece'))
	assert.deepEqual(warnings, [['Could not play place-piece sound:', failure]], 'Playback errors are visible in the console')
	cleanup()
	assert.ok(instances.every(audio => audio.paused && audio.currentTime === 0))
})
