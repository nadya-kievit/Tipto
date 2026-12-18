import { useEffect, useRef } from 'react'
import './background.css'
import './cursor-logo.css'

// Tracks the mouse and shares it with BackgroundPieces through cursorRef. The
// logo itself is a physics body there: BackgroundPieces moves it, shows it and
// cuts it off where it slides under the window edges and the screen's panels.
//
// On a touch screen there is no logo to show: a finger pressed on the screen
// pushes the pieces in the same way, through an invisible square of the same
// size, and lifting the finger takes it away.
//
// The logo purely represents the mouse. Each position the browser reports moves
// it there; with no report, it stays put. When the browser loses track of the
// mouse (it left the window, or the window lost focus), the logo simply stays
// where the mouse was last seen. When the mouse is seen again, the logo appears
// at its new position at once (BackgroundPieces moves any piece there aside).
function CursorLogo({ cellSize = 28, opacity = 0.3, cursorRef }) {
	const logoRef = useRef(null)
	const halfSize = (cellSize * 2 + 1) / 2

	useEffect(() => {
		const logo = logoRef.current
		const size = halfSize * 2
		// A touch screen pushes with a solid square, not the logo's three tiles.
		const cells = window.matchMedia('(pointer: coarse)').matches
			? [{ x: 0, y: 0, width: size, height: size }]
			: [...logo.children].map(tile => ({
				x: tile.offsetLeft, y: tile.offsetTop,
				width: tile.offsetWidth, height: tile.offsetHeight,
			}))
		let pointer = null // the last position the browser reported
		let lostTrack = true // the browser stopped reporting the mouse
		let teleportId = 0 // changes when the mouse turns up somewhere new
		let touching = false // a finger or pen is pressed on the screen

		const share = () => {
			if (!cursorRef) return
			cursorRef.current = {
				x: (pointer?.x ?? 0) - halfSize,
				y: (pointer?.y ?? 0) - halfSize,
				visible: Boolean(pointer),
				showLogo: !touching,
				teleportId,
				width: size,
				height: size,
				cells,
				element: logo,
			}
		}
		// A finger or pen lifted (or the browser took the gesture over, to scroll).
		const release = () => {
			if (!touching) return
			touching = false
			pointer = null
			lostTrack = true
			share()
		}
		const follow = event => {
			if (event.pointerType !== 'mouse') {
				// A touch or pen pushes the pieces only while it is pressed.
				if (!(event.buttons & 1)) return release()
				if (!touching) teleportId++
				touching = true
				pointer = { x: event.clientX, y: event.clientY }
				return share()
			}
			if (touching) release()
			if (lostTrack) teleportId++
			lostTrack = false
			pointer = { x: event.clientX, y: event.clientY }
			share()
		}
		// The browser lost track of the mouse: the logo stays where it was last seen.
		const lose = () => {
			lostTrack = true
			release()
		}
		const lift = event => {
			if (event.pointerType !== 'mouse') release()
		}
		const leave = event => {
			if (!event.relatedTarget) lose()
		}

		share()
		document.addEventListener('pointermove', follow, { passive: true })
		document.addEventListener('pointerover', follow, { passive: true })
		document.addEventListener('pointerdown', follow, { passive: true })
		document.addEventListener('pointerup', lift, { passive: true })
		document.addEventListener('pointercancel', lift, { passive: true })
		document.addEventListener('pointerout', leave)
		document.addEventListener('visibilitychange', lose)
		window.addEventListener('blur', lose)
		return () => {
			if (cursorRef) cursorRef.current = null
			document.removeEventListener('pointermove', follow)
			document.removeEventListener('pointerover', follow)
			document.removeEventListener('pointerdown', follow)
			document.removeEventListener('pointerup', lift)
			document.removeEventListener('pointercancel', lift)
			document.removeEventListener('pointerout', leave)
			document.removeEventListener('visibilitychange', lose)
			window.removeEventListener('blur', lose)
		}
	}, [halfSize, cursorRef])

	// The browser takes a touch that moves over to scroll the page, which would
	// cancel the push after a few pixels. While the screen has nothing to scroll,
	// it is told to leave the touch alone (a screen that does scroll keeps scrolling).
	useEffect(() => {
		const shell = document.querySelector('.pregameShell')
		const scroller = document.getElementById('root')
		if (!shell || !scroller) return undefined
		const root = document.documentElement
		const update = () => root.classList.toggle('pregameNoPan', scroller.scrollHeight <= scroller.clientHeight + 1)
		update()
		const observer = new ResizeObserver(update)
		observer.observe(shell)
		observer.observe(scroller)
		return () => {
			observer.disconnect()
			root.classList.remove('pregameNoPan')
		}
	}, [])

	return <div
		ref={logoRef}
		className="backgroundPiece cursorLogo"
		aria-hidden="true"
		style={{
			'--background-piece-cell': `${cellSize}px`,
			'--background-piece-columns': 2,
			'--background-piece-opacity': opacity,
			'--background-piece-page': '#0D0E13',
		}}
	>
		<i style={{ gridRow: 2, gridColumn: 2, '--background-piece-color': '#8B5CF6' }} />
		<i style={{ gridRow: 1, gridColumn: 2, '--background-piece-color': '#F97316' }} />
		<i style={{ gridRow: 2, gridColumn: 1, '--background-piece-color': '#14B8A6' }} />
	</div>
}

export default CursorLogo
