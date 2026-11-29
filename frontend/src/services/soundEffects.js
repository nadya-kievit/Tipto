const sounds = new Map()
const SOUND_NAMES = ['notification', 'place-piece']

function getSound(name) {
	if (!sounds.has(name)) {
		const audio = new Audio(`/sounds/${name}.mp3`)
		audio.preload = 'auto'
		sounds.set(name, audio)
	}
	return sounds.get(name)
}

export async function playSound(name) {
	if (!SOUND_NAMES.includes(name)) return
	try {
		const audio = getSound(name)
		audio.currentTime = 0
		await audio.play()
	} catch (error) {
		console.warn(`Could not play ${name} sound:`, error)
	}
}

export function prepareSoundEffects() {
	for (const name of SOUND_NAMES) getSound(name)
	return () => {
		for (const audio of sounds.values()) {
			audio.pause()
			audio.currentTime = 0
		}
	}
}
