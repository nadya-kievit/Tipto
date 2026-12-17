import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CircleHelp, X } from 'lucide-react'
import RulesPage from './RulesPage'
import { getPlayerColorHex } from '../playerColors'
import './howToPlay.css'

const SEEN_KEY = 'tipto-how-to-play-seen'

function readSeen() {
	try {
		return localStorage.getItem(SEEN_KEY) === '1'
	} catch {
		return true
	}
}

export function HowToPlayDialog({ onClose, playerColor }) {
	const dialog = useRef(null)

	const onCloseRef = useRef(onClose)
	onCloseRef.current = onClose

	useEffect(() => {
		const element = dialog.current
		if (!element.open) element.showModal()
		const closed = () => onCloseRef.current()
		element.addEventListener('close', closed)
		return () => element.removeEventListener('close', closed)
	}, [])

	const close = () => dialog.current?.close()

	return createPortal(
		<dialog
			ref={dialog}
			className="howToPlayDialog"
			style={{ '--howto-you': getPlayerColorHex(playerColor) }}
			aria-labelledby="how-to-play-title"
			// A click on the backdrop lands on the dialog element itself.
			onClick={event => { if (event.target === dialog.current) close() }}
		>
			<div className="howToPlayTop">
				<h2 id="how-to-play-title" className="howToPlayEyebrow">How to play</h2>
				<button type="button" className="howToPlayClose" aria-label="Close" onClick={close}>
					<X />
				</button>
			</div>
			<div className="howToPlayBody">
				<RulesPage />
			</div>
		</dialog>,
		document.body,
	)
}

// The header's "How to play" button and the rules it opens. `compact` shows
// just the icon (in the game, where the header is busy). `playerColor` is the
// colour the player picked in the lobby; the dialog's pieces are drawn in it.
// `floating` is the home page's version, pinned to the top-right corner.
// Until someone has opened it once, the button carries a small pulsing dot.
export default function HowToPlay({ compact = false, floating = false, playerColor }) {
	const [open, setOpen] = useState(false)
	const [seen, setSeen] = useState(readSeen)

	const show = () => {
		setOpen(true)
		setSeen(true)
		try {
			localStorage.setItem(SEEN_KEY, '1')
		} catch {
			// Private browsing: the dot just shows again next time.
		}
	}

	return (
		<>
			<button
				type="button"
				className={`headerHelp${compact ? ' compact' : ''}${floating ? ' floating' : ''}`}
				data-new={seen ? undefined : ''}
				aria-label="How to play"
				title="How to play"
				onClick={show}
			>
				<CircleHelp aria-hidden="true" />
				<span className="headerHelpLabel">How to play</span>
			</button>
			{open && <HowToPlayDialog playerColor={playerColor} onClose={() => setOpen(false)} />}
		</>
	)
}
