// Sound effects play through the Web Audio API instead of <audio> elements:
// - clips are decoded once and start with almost no delay,
// - every play gets its own source, so overlapping sounds don't cut each other off,
// - an inaudible loop keeps the audio output awake while a game is on screen. Without it,
//   Windows and many headsets put the output device to sleep between sounds, and the
//   wake-up swallows short clips entirely (they only played while other music was on).
const SOUND_NAMES = ['notification', 'place-piece', 'pickup-piece', 'timer-countdown', 'background', 'confetti', 'victory']
const UNLOCK_EVENTS = ['pointerdown', 'keydown', 'touchend']

let context = null
let buffers = new Map()
let loading = null
let keepAlive = null
let background = null
let musicGain = null
let effectsGain = null
let masterGain = null
let gameAudioActive = false
let previewCount = 0

const AUDIO_STORAGE_KEY = 'tipto-audio'
const DEFAULT_SETTINGS = { music: 60, effects: 80, muted: false }
const subscribers = new Set()
let settings = null

const clampVolume = value => Math.max(0, Math.min(100, value))

export function getAudioSettings() {
	if (!settings) {
		let stored
		try { stored = JSON.parse(globalThis.localStorage?.getItem(AUDIO_STORAGE_KEY)) } catch { /* Use defaults if storage is unavailable or corrupt. */ }
		settings = Object.freeze({
			music: Number.isFinite(stored?.music) ? clampVolume(stored.music) : DEFAULT_SETTINGS.music,
			effects: Number.isFinite(stored?.effects) ? clampVolume(stored.effects) : DEFAULT_SETTINGS.effects,
			muted: typeof stored?.muted === 'boolean' ? stored.muted : DEFAULT_SETTINGS.muted,
		})
	}
	return settings
}

function applySettings() {
	if (!context) return
	const { music, effects, muted } = getAudioSettings()
	musicGain.gain.setTargetAtTime((music / 100) ** 2, context.currentTime, 0.015)
	effectsGain.gain.setTargetAtTime((effects / 100) ** 2, context.currentTime, 0.015)
	masterGain.gain.setTargetAtTime(muted ? 0 : 1, context.currentTime, 0.015)
}

function updateSettings(patch) {
	settings = Object.freeze({ ...getAudioSettings(), ...patch })
	try { globalThis.localStorage?.setItem(AUDIO_STORAGE_KEY, JSON.stringify(settings)) } catch { /* Playback still works without storage. */ }
	applySettings()
	for (const subscriber of subscribers) subscriber()
}

export function setMusicVolume(value) {
	if (Number.isFinite(value)) updateSettings({ music: clampVolume(value) })
}

export function setEffectsVolume(value) {
	if (Number.isFinite(value)) updateSettings({ effects: clampVolume(value) })
}

export function setMuted(value) {
	updateSettings({ muted: Boolean(value) })
}

export function subscribeAudioSettings(fn) {
	subscribers.add(fn)
	return () => subscribers.delete(fn)
}

function initializeAudio() {
	if (context) return
	context = createContext()
	if (!context) return
	musicGain = context.createGain()
	effectsGain = context.createGain()
	masterGain = context.createGain()
	musicGain.connect(masterGain)
	effectsGain.connect(masterGain)
	masterGain.connect(context.destination)
	applySettings()
	loadSounds()
	startBackground()
}

function releaseAudio() {
	const audioContext = context
	previewCount = 0
	context = null
	buffers = new Map()
	loading = null
	keepAlive = null
	background = null
	musicGain = null
	effectsGain = null
	masterGain = null
	audioContext?.close().catch(() => {})
}

function createContext() {
	const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext
	return AudioContextClass ? new AudioContextClass({ latencyHint: 'interactive' }) : null
}

async function loadBuffer(audioContext, name) {
	const response = await fetch(`/sounds/${name}.mp3`)
	if (!response.ok) throw new Error(`HTTP ${response.status}`)
	const buffer = await audioContext.decodeAudioData(await response.arrayBuffer())
	if (audioContext === context) {
		buffers.set(name, buffer)
		if (name === 'background') startBackground()
	}
}

function startBackground() {
	if (!gameAudioActive || background || context?.state !== 'running' || !buffers.has('background')) return
	background = context.createBufferSource()
	background.buffer = buffers.get('background')
	background.loop = true
	background.connect(musicGain)
	background.start()
}

function loadSounds() {
	if (!loading && context) {
		const audioContext = context
		loading = Promise.all(SOUND_NAMES.map(name =>
			loadBuffer(audioContext, name).catch(error => console.warn(`Could not load ${name} sound:`, error))
		))
	}
	return loading
}

// Pure digital silence isn't enough: many drivers (Realtek, Bluetooth, HDMI/USB audio) watch the
// signal and power down after a few seconds of zeros. A 20 Hz tone at -60 dBFS is far below
// human hearing at that frequency but never reads as silence. 20 Hz fits a 1 s buffer exactly,
// so the loop is seamless.
const KEEP_ALIVE_HZ = 20
const KEEP_ALIVE_LEVEL = 0.001

function createKeepAliveBuffer(audioContext) {
	const { sampleRate } = audioContext
	const buffer = audioContext.createBuffer(1, sampleRate, sampleRate)
	const samples = buffer.getChannelData(0)
	for (let i = 0; i < samples.length; i++) samples[i] = KEEP_ALIVE_LEVEL * Math.sin(2 * Math.PI * KEEP_ALIVE_HZ * i / sampleRate)
	return buffer
}

function startKeepAlive() {
	if (keepAlive || !context) return
	keepAlive = context.createBufferSource()
	keepAlive.buffer = createKeepAliveBuffer(context)
	keepAlive.loop = true
	keepAlive.connect(context.destination)
	keepAlive.start()
}

// Browsers only let audio start after a user gesture, so resume on the first tap or key press.
function unlock() {
	if (!context) return
	if (context.state !== 'running') context.resume().then(startBackground).catch(() => {})
	else startBackground()
	startKeepAlive()
}

export async function playSounds(names) {
	const validNames = names.filter(name => SOUND_NAMES.includes(name))
	if (!validNames.length || !context) return []
	try {
		const audioContext = context
		// resume() must be called synchronously so it still counts as part of the click that triggered the sound.
		const resumed = audioContext.state === 'running' ? null : audioContext.resume()
		startKeepAlive()
		await resumed
		startBackground()
		if (validNames.some(name => !buffers.has(name))) await loadSounds()
		if (audioContext !== context) return []
		const sources = validNames.flatMap(name => {
			if (name === 'background') return background ? [background] : []
			const buffer = buffers.get(name)
			if (!buffer) return []
			const source = audioContext.createBufferSource()
			source.buffer = buffer
			source.connect(effectsGain)
			return [source]
		})
		const startAt = audioContext.currentTime
		for (const source of sources) {
			if (source !== background) source.start(startAt)
		}
		return sources
	} catch (error) {
		console.warn(`Could not play ${validNames.join(' and ')} sound:`, error)
		return []
	}
}

export async function playSound(name) {
	const sources = await playSounds([name])
	return sources[0]
}

// The lobby can preview an effect without starting background music or retaining an audio device.
export async function previewSoundEffects() {
	const { muted, effects } = getAudioSettings()
	if (muted || effects === 0) return
	initializeAudio()
	const audioContext = context
	if (!audioContext) return
	previewCount++
	const finish = () => {
		if (context !== audioContext) return
		previewCount--
		if (previewCount === 0 && !gameAudioActive && context === audioContext) releaseAudio()
	}
	const source = await playSound('place-piece')
	if (source) source.onended = finish
	else finish()
}

// One clip per turn, cancelled immediately if the turn changes or the game ends.
export function scheduleTurnCountdown(endsAt) {
	if (endsAt == null || endsAt <= Date.now()) return () => {}
	let cancelled = false
	let source = null
	const stop = () => {
		cancelled = true
		source?.stop()
	}
	const startTimer = setTimeout(async () => {
		if (cancelled || Date.now() >= endsAt) return
		source = await playSound('timer-countdown')
		if (cancelled) source?.stop()
	}, Math.max(0, endsAt - Date.now() - 4000))
	const stopTimer = setTimeout(stop, Math.max(0, endsAt - Date.now()))
	return () => {
		clearTimeout(startTimer)
		clearTimeout(stopTimer)
		stop()
	}
}

export function prepareSoundEffects() {
	gameAudioActive = true
	initializeAudio()
	if (!context) return () => { gameAudioActive = false }
	startBackground()
	for (const event of UNLOCK_EVENTS) globalThis.addEventListener?.(event, unlock, { capture: true, passive: true })
	return () => {
		for (const event of UNLOCK_EVENTS) globalThis.removeEventListener?.(event, unlock, { capture: true })
		gameAudioActive = false
		releaseAudio()
	}
}
