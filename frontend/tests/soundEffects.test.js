import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers'
import { playSound, playSounds, prepareSoundEffects, scheduleTurnCountdown } from '../src/services/soundEffects.js'

function installFakeAudio(t) {
	const contexts = [], fetched = [], warnings = [], listeners = new Map()
	class FakeAudioContext {
		constructor() {
			this.state = 'suspended'
			this.sampleRate = 48000
			this.destination = {}
			this.sources = []
			this.gains = []
			this.currentTime = 10
			this.closed = false
			contexts.push(this)
		}
		async resume() { this.state = 'running' }
		async close() { this.closed = true; this.state = 'closed' }
		async decodeAudioData(data) { return { decodedFrom: data.url } }
		createBuffer(channels, length, sampleRate) {
			const data = new Float32Array(length)
			return { channels, length, sampleRate, getChannelData: () => data }
		}
		createBufferSource() {
			const source = { connect: destination => { source.destination = destination }, start: when => { source.started = true; source.startAt = when }, stop: () => { source.stopped = true } }
			this.sources.push(source)
			return source
		}
		createGain() {
			const node = {
				gain: { setTargetAtTime: (value, time, constant) => { node.target = { value, time, constant } } },
				connect: destination => { node.destination = destination },
			}
			this.gains.push(node)
			return node
		}
	}
	const originals = {
		AudioContext: globalThis.AudioContext,
		fetch: globalThis.fetch,
		addEventListener: globalThis.addEventListener,
		removeEventListener: globalThis.removeEventListener,
		localStorage: globalThis.localStorage,
	}
	const storage = new Map()
	globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) }
	globalThis.AudioContext = FakeAudioContext
	globalThis.fetch = async url => { fetched.push(url); return { ok: true, arrayBuffer: async () => ({ url }) } }
	globalThis.addEventListener = (event, handler) => listeners.set(event, handler)
	globalThis.removeEventListener = event => listeners.delete(event)
	t.mock.method(console, 'warn', (...args) => warnings.push(args))
	t.after(() => Object.assign(globalThis, originals))
	return { contexts, fetched, warnings, listeners, storage }
}

const played = context => context.sources.filter(source => source.buffer?.decodedFrom && !source.loop).map(source => source.buffer.decodedFrom)

test('effects are decoded once and every play gets its own Web Audio source', async t => {
	const { contexts, fetched, warnings } = installFakeAudio(t)
	const cleanup = prepareSoundEffects()
	assert.equal(contexts.length, 1)
	assert.deepEqual(fetched, ['/sounds/notification.mp3', '/sounds/place-piece.mp3', '/sounds/pickup-piece.mp3', '/sounds/timer-countdown.mp3', '/sounds/background.mp3', '/sounds/confetti.mp3', '/sounds/victory.mp3'])

	await playSound('place-piece')
	await playSound('place-piece')
	await playSound('notification')
	const [context] = contexts
	assert.equal(context.state, 'running', 'Playing resumes a suspended context')
	assert.deepEqual(played(context), ['/sounds/place-piece.mp3', '/sounds/place-piece.mp3', '/sounds/notification.mp3'])
	assert.ok(context.sources.every(source => source.started))
	assert.ok(context.sources.filter(source => !source.loop).every(source => source.destination === context.gains[1]))
	assert.equal(fetched.length, 7, 'Sounds are only fetched once')

	await playSound('select-piece')
	await playSound('your-turn')
	assert.equal(played(context).length, 3, 'Unknown effects stay silent')
	assert.deepEqual(warnings, [])
	cleanup()
	assert.ok(context.closed, 'Leaving the game releases the audio device')
	await playSound('place-piece')
	assert.equal(played(context).length, 3, 'Nothing plays after cleanup')
})

test('an inaudible loop keeps the audio output awake once the player interacts', async t => {
	const { contexts, listeners } = installFakeAudio(t)
	const cleanup = prepareSoundEffects()
	const [context] = contexts
	assert.deepEqual([...listeners.keys()], ['pointerdown', 'keydown', 'touchend'])
	listeners.get('pointerdown')()
	listeners.get('keydown')()
	await Promise.resolve()
	assert.equal(context.state, 'running')
	const loops = context.sources.filter(source => source.loop && !source.buffer?.decodedFrom)
	assert.equal(loops.length, 1, 'Only one keep-alive loop is started')
	assert.ok(loops[0].started && loops[0].buffer.sampleRate === 48000)
	assert.equal(loops[0].destination, context.destination, 'Keep-alive bypasses all volume controls')
	const samples = loops[0].buffer.getChannelData(0)
	const peak = Math.max(...samples.map(Math.abs))
	assert.ok(peak > 0 && peak < 0.0011, 'The loop is never digital silence, but stays far below audible level')
	assert.ok(Math.abs(samples[0] - samples.at(-1)) < 0.00001, 'The loop wraps around without a click')
	cleanup()
	assert.equal(listeners.size, 0)
})

test('missing sound files are reported without throwing', async t => {
	const { warnings } = installFakeAudio(t)
	globalThis.fetch = async () => ({ ok: false, status: 404 })
	const cleanup = prepareSoundEffects()
	await assert.doesNotReject(playSound('place-piece'))
	assert.equal(warnings.length, 7)
	assert.match(warnings[0][0], /Could not load notification sound/)
	cleanup()
})

test('blocked playback is reported without throwing', async t => {
	const { contexts, warnings } = installFakeAudio(t)
	const cleanup = prepareSoundEffects()
	const failure = new Error('Browser blocked playback')
	contexts[0].state = 'suspended'
	contexts[0].resume = async () => { throw failure }
	await assert.doesNotReject(playSound('place-piece'))
	assert.deepEqual(warnings, [['Could not play place-piece sound:', failure]])
	cleanup()
})

test('background loops once alongside pickup effects and is released on cleanup', async t => {
	const { contexts, listeners } = installFakeAudio(t)
	const cleanup = prepareSoundEffects()
	listeners.get('pointerdown')()
	await playSound('pickup-piece')
	listeners.get('keydown')()
	await playSound('pickup-piece')
	const [context] = contexts
	const music = context.sources.filter(source => source.buffer?.decodedFrom === '/sounds/background.mp3')
	assert.equal(music.length, 1)
	assert.equal(music[0].loop, true)
	assert.equal(music[0].started, true)
	assert.deepEqual(played(context), ['/sounds/pickup-piece.mp3', '/sounds/pickup-piece.mp3'])
	cleanup()
	assert.equal(context.closed, true)
})

test('countdown starts at four seconds, stops on turn change, and never plays for an expired timer', async t => {
	const { contexts } = installFakeAudio(t)
	t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 })
	const cleanup = prepareSoundEffects()
	await playSound('pickup-piece')
	const [context] = contexts
	const cancel = scheduleTurnCountdown(20000)
	t.mock.timers.tick(5999)
	assert.deepEqual(played(context), ['/sounds/pickup-piece.mp3'])
	t.mock.timers.tick(1)
	await new Promise(setImmediate)
	assert.deepEqual(played(context), ['/sounds/pickup-piece.mp3', '/sounds/timer-countdown.mp3'])
	cancel()
	assert.equal(context.sources.at(-1).stopped, true)
	scheduleTurnCountdown(Date.now() - 1)
	const cancelNext = scheduleTurnCountdown(Date.now() + 10000)
	cancelNext()
	t.mock.timers.tick(10000)
	assert.equal(played(context).length, 2)
	const cancelFinal = scheduleTurnCountdown(Date.now() + 4000)
	t.mock.timers.tick(0)
	await new Promise(setImmediate)
	assert.equal(played(context).length, 3)
	t.mock.timers.tick(4000)
	assert.equal(context.sources.at(-1).stopped, true, 'Expiry stops the countdown')
	cancelFinal()
	cleanup()
})

test('confetti and victory start at the same audio time through the effects channel', async t => {
	const { contexts } = installFakeAudio(t)
	const cleanup = prepareSoundEffects()
	t.after(cleanup)
	const sources = await playSounds(['confetti', 'victory'])
	assert.equal(sources.length, 2)
	assert.deepEqual(played(contexts[0]), ['/sounds/confetti.mp3', '/sounds/victory.mp3'])
	assert.ok(sources.every(source => source.started && source.destination === contexts[0].gains[1]))
	assert.equal(sources[0].startAt, contexts[0].currentTime)
	assert.equal(sources[1].startAt, sources[0].startAt)
})

let settingsModuleId = 0
const freshAudio = () => import(`../src/services/soundEffects.js?settings-test=${settingsModuleId++}`)

test('settings default without an audio context, clamp volumes, and survive a reload', async t => {
	const { contexts, storage } = installFakeAudio(t)
	const audio = await freshAudio()
	assert.deepEqual(audio.getAudioSettings(), { music: 60, effects: 80, muted: false })
	audio.setMusicVolume(-10)
	audio.setEffectsVolume(120)
	assert.deepEqual(audio.getAudioSettings(), { music: 0, effects: 100, muted: false })
	audio.setMusicVolume(37)
	audio.setEffectsVolume(64)
	audio.setMuted(true)
	const reloaded = await freshAudio()
	assert.deepEqual(reloaded.getAudioSettings(), { music: 37, effects: 64, muted: true })
	assert.deepEqual(JSON.parse(storage.get('tipto-audio')), reloaded.getAudioSettings())
	assert.equal(contexts.length, 0, 'Lobby settings do not create an audio device or start music')
})

test('corrupt or unavailable storage falls back to defaults', async t => {
	const { storage } = installFakeAudio(t)
	for (const stored of ['{broken', 'null', '[]', '{"music":"loud","effects":null,"muted":"yes"}']) {
		storage.set('tipto-audio', stored)
		const audio = await freshAudio()
		assert.deepEqual(audio.getAudioSettings(), { music: 60, effects: 80, muted: false })
	}
	globalThis.localStorage = { getItem() { throw Error('Storage blocked') }, setItem() { throw Error('Storage blocked') } }
	const audio = await freshAudio()
	assert.deepEqual(audio.getAudioSettings(), { music: 60, effects: 80, muted: false })
	assert.doesNotThrow(() => audio.setMusicVolume(42))
	assert.equal(audio.getAudioSettings().music, 42)
})

test('volume and mute setters notify subscribers until unsubscribed', async t => {
	installFakeAudio(t)
	const audio = await freshAudio()
	const snapshots = []
	const unsubscribe = audio.subscribeAudioSettings(() => snapshots.push(audio.getAudioSettings()))
	audio.setMusicVolume(12)
	audio.setEffectsVolume(34)
	audio.setMuted(true)
	assert.deepEqual(snapshots, [
		{ music: 12, effects: 80, muted: false },
		{ music: 12, effects: 34, muted: false },
		{ music: 12, effects: 34, muted: true },
	])
	unsubscribe()
	audio.setMuted(false)
	audio.setMusicVolume(NaN)
	audio.setEffectsVolume(Infinity)
	assert.equal(snapshots.length, 3)
	assert.equal(audio.getAudioSettings().music, 12)
})

test('channel gains route music and effects through master while keep-alive bypasses mute', async t => {
	const { contexts } = installFakeAudio(t)
	const audio = await freshAudio()
	audio.setMusicVolume(50)
	audio.setEffectsVolume(30)
	audio.setMuted(true)
	const cleanup = audio.prepareSoundEffects()
	t.after(cleanup)
	await audio.playSound('pickup-piece')
	await audio.playSound('place-piece')
	const [context] = contexts
	const [music, effects, master] = context.gains
	assert.equal(music.destination, master)
	assert.equal(effects.destination, master)
	assert.equal(master.destination, context.destination)
	assert.deepEqual(music.target, { value: 0.25, time: 10, constant: 0.015 })
	assert.deepEqual(effects.target, { value: 0.09, time: 10, constant: 0.015 })
	assert.equal(master.target.value, 0)
	assert.equal(context.sources.find(source => source.buffer?.decodedFrom === '/sounds/background.mp3').destination, music)
	assert.equal(context.sources.find(source => source.buffer?.decodedFrom === '/sounds/pickup-piece.mp3').destination, effects)
	assert.equal(context.sources.find(source => source.buffer?.decodedFrom === '/sounds/place-piece.mp3').destination, effects)
	assert.equal(context.sources.find(source => !source.buffer?.decodedFrom).destination, context.destination)
	audio.setMuted(false)
	audio.setMusicVolume(80)
	audio.setEffectsVolume(0)
	assert.equal(master.target.value, 1)
	assert.equal(music.target.value, (80 / 100) ** 2)
	assert.equal(effects.target.value, 0)
})

test('stopping music preserves victory effects and prevents music restarting on interaction', async t => {
	const { contexts, listeners } = installFakeAudio(t)
	const audio = await freshAudio()
	const cleanup = audio.prepareSoundEffects()
	t.after(cleanup)
	await audio.playSound('pickup-piece')
	const [context] = contexts
	const music = context.sources.find(source => source.buffer?.decodedFrom === '/sounds/background.mp3')
	audio.stopBackgroundMusic()
	audio.stopBackgroundMusic()
	assert.equal(music.stopped, true)
	await audio.playSounds(['confetti', 'victory'])
	listeners.get('pointerdown')()
	assert.equal(context.closed, false)
	assert.deepEqual(played(context), ['/sounds/pickup-piece.mp3', '/sounds/confetti.mp3', '/sounds/victory.mp3'])
	assert.equal(context.sources.filter(source => source.buffer?.decodedFrom === '/sounds/background.mp3').length, 1)
	assert.equal(await audio.playSound('background'), undefined)
})

test('volume previews outside gameplay stay silent without loading audio', async t => {
	const { contexts, fetched } = installFakeAudio(t)
	const audio = await freshAudio()
	await audio.previewSoundEffects()
	assert.equal(contexts.length, 0)
	assert.deepEqual(fetched, [])
})

test('volume previews use game audio and stay silent after leaving gameplay', async t => {
	const { contexts } = installFakeAudio(t)
	const audio = await freshAudio()
	const cleanup = audio.prepareSoundEffects()
	await audio.previewSoundEffects()
	assert.deepEqual(played(contexts[0]), ['/sounds/place-piece.mp3'])
	audio.setMuted(true)
	await audio.previewSoundEffects()
	audio.setMuted(false)
	audio.setEffectsVolume(0)
	await audio.previewSoundEffects()
	assert.equal(played(contexts[0]).length, 1)
	cleanup()
	audio.setEffectsVolume(80)
	await audio.previewSoundEffects()
	assert.equal(contexts.length, 1)
	assert.equal(contexts[0].closed, true)
})
