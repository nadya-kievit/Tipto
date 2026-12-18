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

// On a phone the panel is a sheet: pull it down (from the top of the page, or by
// its title bar) and it follows the finger; let go past a short distance, or with
// a quick flick, and it slides away and closes. Otherwise it springs back.
const CLOSE_DISTANCE = 110
const CLOSE_SPEED = 0.6

function useSwipeToClose(dialog, body) {
	useEffect(() => {
		const element = dialog.current
		const scroller = body.current
		const phone = window.matchMedia('(max-width: 640px)')
		let start = null
		let offset = 0
		let dragging = false

		const settle = () => {
			element.style.transition = 'transform 200ms ease-out'
			element.style.transform = ''
		}

		const onStart = event => {
			if (!phone.matches || event.touches.length !== 1) { start = null; return }
			const touch = event.touches[0]
			start = {
				x: touch.clientX,
				y: touch.clientY,
				time: performance.now(),
				atTop: scroller.scrollTop <= 0 || !scroller.contains(event.target),
			}
			dragging = false
			offset = 0
			element.style.transition = ''
		}

		const onMove = event => {
			if (!start) return
			const touch = event.touches[0]
			const dx = touch.clientX - start.x
			const dy = touch.clientY - start.y
			if (!dragging) {
				// Only a mostly-vertical pull down from the top starts the swipe.
				if (dy > 8 && dy > Math.abs(dx) && start.atTop) dragging = true
				else if (dy < -8 || Math.abs(dx) > 8) start = null
				if (!dragging) return
			}
			if (event.cancelable) event.preventDefault()
			offset = Math.max(0, dy - 8)
			element.style.transform = `translateY(${offset}px)`
		}

		const onEnd = event => {
			if (!start) return
			const swiped = dragging
			const speed = offset / Math.max(1, performance.now() - start.time)
			start = null
			dragging = false
			if (!swiped) return
			if (event.type !== 'touchcancel' && (offset > CLOSE_DISTANCE || (speed > CLOSE_SPEED && offset > 40))) {
				element.style.transition = 'transform 180ms ease-in'
				element.style.transform = `translateY(${window.innerHeight}px)`
				setTimeout(() => element.close(), 170)
			} else {
				settle()
			}
		}

		element.addEventListener('touchstart', onStart, { passive: true })
		element.addEventListener('touchmove', onMove, { passive: false })
		element.addEventListener('touchend', onEnd)
		element.addEventListener('touchcancel', onEnd)
		return () => {
			element.removeEventListener('touchstart', onStart)
			element.removeEventListener('touchmove', onMove)
			element.removeEventListener('touchend', onEnd)
			element.removeEventListener('touchcancel', onEnd)
		}
	}, [dialog, body])
}

export function HowToPlayDialog({ onClose, playerColor }) {
	const dialog = useRef(null)
	const body = useRef(null)
	useSwipeToClose(dialog, body)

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
			<div className="howToPlayBody" ref={body}>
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
