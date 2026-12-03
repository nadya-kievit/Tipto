import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { Menu, Music, Volume2, VolumeX } from 'lucide-react'
import {
	getAudioSettings, previewSoundEffects, setEffectsVolume, setMusicVolume,
	setMuted, subscribeAudioSettings,
} from '../services/soundEffects'

function AudioRow({ channel, label, value, onVolume, onToggle }) {
	const slider = useRef(null)
	const Icon = value === 0 ? VolumeX : channel === 'music' ? Music : Volume2

	useEffect(() => {
		if (channel !== 'effects') return
		const input = slider.current
		const preview = event => {
			setEffectsVolume(Number(event.target.value))
			previewSoundEffects()
		}
		// React's onChange runs on every input; native change fires when the slider is committed.
		input.addEventListener('change', preview)
		return () => input.removeEventListener('change', preview)
	}, [channel])

	return (
		<div className="headerAudioRow">
			<button type="button" className="headerChannelMute" aria-label={`${value === 0 ? 'Unmute' : 'Mute'} ${label.toLowerCase()}`} onClick={onToggle}>
				<Icon aria-hidden="true" />
			</button>
			<label htmlFor={`header-audio-${channel}`}>{label}</label>
			<input ref={slider} id={`header-audio-${channel}`} type="range" min="0" max="100" step="1" value={value} onChange={event => onVolume(Number(event.target.value))} />
			<output htmlFor={`header-audio-${channel}`}>{value}</output>
		</div>
	)
}

export default function HeaderMenu({ screen, onLeave, leaveDisabled }) {
	const settings = useSyncExternalStore(subscribeAudioSettings, getAudioSettings)
	const [open, setOpen] = useState(false)
	const [confirming, setConfirming] = useState(false)
	const root = useRef(null)
	const menuButton = useRef(null)
	const panel = useRef(null)
	const previous = useRef({ music: 70, effects: 70 })
	const panelId = useId()
	const MuteIcon = settings.muted ? VolumeX : Volume2

	const close = () => {
		setOpen(false)
		setConfirming(false)
	}

	useEffect(() => {
		if (!open) return
		const position = () => {
			if (!menuButton.current || !panel.current) return
			const rect = menuButton.current.getBoundingClientRect()
			panel.current.style.top = `${rect.bottom + 9}px`
			panel.current.style.right = `${Math.max(12, window.innerWidth - rect.right)}px`
		}
		position()
		panel.current.showPopover()
		panel.current?.querySelector('button')?.focus()
		const observer = new ResizeObserver(position)
		observer.observe(root.current)
		window.addEventListener('resize', position)
		window.addEventListener('scroll', position, true)
		const outside = event => {
			if (!root.current?.contains(event.target)) {
				setOpen(false)
				setConfirming(false)
			}
		}
		const escape = event => {
			if (event.key !== 'Escape') return
			event.preventDefault()
			event.stopPropagation()
			setOpen(false)
			setConfirming(false)
			menuButton.current?.focus()
		}
		document.addEventListener('pointerdown', outside, true)
		document.addEventListener('keydown', escape, true)
		return () => {
			observer.disconnect()
			window.removeEventListener('resize', position)
			window.removeEventListener('scroll', position, true)
			document.removeEventListener('pointerdown', outside, true)
			document.removeEventListener('keydown', escape, true)
		}
	}, [open])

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

	const leave = async () => {
		if (leaveDisabled) return
		await onLeave?.()
		close()
	}

	return (
		<div className="headerMenuActions" ref={root} data-header-menu>
			<button type="button" className="headerMute" aria-label={settings.muted ? 'Unmute all' : 'Mute all'} aria-pressed={settings.muted} onClick={() => setMuted(!settings.muted)}>
				<MuteIcon aria-hidden="true" />
			</button>
			<button ref={menuButton} type="button" className="headerMenuToggle" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => { if (open) close(); else setOpen(true) }}>
				<Menu aria-hidden="true" />Menu
			</button>
			{open && (
				<div className="headerMenuPanel" id={panelId} ref={panel} popover="manual" role="dialog" aria-label="Room menu">
					<h3>Audio</h3>
					<AudioRow channel="music" label="Music" value={settings.music} onVolume={value => volume('music', value)} onToggle={() => toggleChannel('music')} />
					<AudioRow channel="effects" label="Sound effects" value={settings.effects} onVolume={value => volume('effects', value)} onToggle={() => toggleChannel('effects')} />
					{confirming ? (
						<div className="headerLeaveConfirmation">
							<p>Leave the game? A bot will take your place.</p>
							<div className="headerLeaveChoices">
								<button type="button" className="headerCopy headerStay" disabled={leaveDisabled} onClick={() => setConfirming(false)}>Stay</button>
								<button type="button" className="headerLeave headerConfirmLeave" disabled={leaveDisabled} onClick={leave}>Leave</button>
							</div>
						</div>
					) : (
						<button type="button" className="headerLeave" disabled={leaveDisabled} onClick={() => screen === 'game' ? setConfirming(true) : leave()}>Leave room</button>
					)}
				</div>
			)}
		</div>
	)
}
