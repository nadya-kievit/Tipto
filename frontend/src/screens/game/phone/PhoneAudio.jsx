import { useEffect, useRef, useSyncExternalStore } from 'react'
import { Music, Volume2, VolumeX } from 'lucide-react'
import {
	getAudioSettings, previewSoundEffects, setEffectsVolume, setMusicVolume,
	setMuted, subscribeAudioSettings,
} from '../../../services/soundEffects'

function Channel({ channel, label, value, onVolume, onToggle }) {
	const slider = useRef(null)
	const Icon = value === 0 ? VolumeX : channel === 'music' ? Music : Volume2

	useEffect(() => {
		if (channel !== 'effects') return undefined
		const input = slider.current
		// Plays a sample when the slider is let go, like the room menu on a computer.
		const preview = () => previewSoundEffects()
		input.addEventListener('change', preview)
		return () => input.removeEventListener('change', preview)
	}, [channel])

	return (
		<div className="audioRow">
			<button
				type="button"
				className="audioChannelMute"
				aria-label={`${value === 0 ? 'Unmute' : 'Mute'} ${label.toLowerCase()}`}
				onClick={onToggle}
			>
				<Icon aria-hidden="true" />
			</button>
			<label htmlFor={`phone-audio-${channel}`}>{label}</label>
			<output htmlFor={`phone-audio-${channel}`}>{value}</output>
			<input
				ref={slider}
				id={`phone-audio-${channel}`}
				type="range"
				min="0"
				max="100"
				step="1"
				value={value}
				onChange={event => onVolume(Number(event.target.value))}
			/>
		</div>
	)
}

// Music and sound-effect volume, and a mute-all switch, for the phone game's menu.
// The settings are the same ones the room menu uses on a computer.
export default function PhoneAudio() {
	const settings = useSyncExternalStore(subscribeAudioSettings, getAudioSettings)
	const previous = useRef({ music: 70, effects: 70 })
	const MuteIcon = settings.muted ? VolumeX : Volume2

	const volume = (channel, value) => {
		if (value > 0) previous.current[channel] = value
		if (channel === 'music') setMusicVolume(value)
		else setEffectsVolume(value)
	}

	const toggleChannel = channel => {
		const value = settings[channel]
		if (value > 0) previous.current[channel] = value
		volume(channel, value === 0 ? previous.current[channel] : 0)
	}

	return (
		<div className="audio" data-muted={settings.muted ? '' : undefined}>
			<div className="audioHead">
				<h5>Audio</h5>
				<button
					type="button"
					className="audioMuteAll"
					aria-label={settings.muted ? 'Unmute all' : 'Mute all'}
					aria-pressed={settings.muted}
					onClick={() => setMuted(!settings.muted)}
				>
					<MuteIcon aria-hidden="true" />
				</button>
			</div>
			<Channel channel="music" label="Music" value={settings.music} onVolume={value => volume('music', value)} onToggle={() => toggleChannel('music')} />
			<Channel channel="effects" label="Sound effects" value={settings.effects} onVolume={value => volume('effects', value)} onToggle={() => toggleChannel('effects')} />
		</div>
	)
}
