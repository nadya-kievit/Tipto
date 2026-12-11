import { useEffect, useRef } from 'react'
import './background.css'
import './cursor-logo.css'

// Tracks the mouse and shares it with BackgroundPieces through cursorRef. The
// logo itself is a physics body there: BackgroundPieces moves it, shows it and
// cuts it off where it slides under the window edges and the screen's panels.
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
		const cells = [...logo.children].map(tile => ({
			x: tile.offsetLeft, y: tile.offsetTop,
			width: tile.offsetWidth, height: tile.offsetHeight,
		}))
		const size = halfSize * 2
		let pointer = null // the last position the browser reported
		let lostTrack = true // the browser stopped reporting the mouse
		let teleportId = 0 // changes when the mouse turns up somewhere new

		const share = () => {
			if (!cursorRef) return
			cursorRef.current = {
				x: (pointer?.x ?? 0) - halfSize,
				y: (pointer?.y ?? 0) - halfSize,
				visible: Boolean(pointer),
				teleportId,
				width: size,
				height: size,
				cells,
				element: logo,
			}
		}
		const follow = event => {
			if (event.pointerType !== 'mouse') {
				// A touch or pen: no mouse to show.
				pointer = null
				lostTrack = true
				return share()
			}
			if (lostTrack) teleportId++
			lostTrack = false
			pointer = { x: event.clientX, y: event.clientY }
			share()
		}
		// The browser lost track of the mouse: the logo stays where it was last seen.
		const lose = () => {
			lostTrack = true
		}
		const leave = event => {
			if (!event.relatedTarget) lose()
		}

		share()
		document.addEventListener('pointermove', follow, { passive: true })
		document.addEventListener('pointerover', follow, { passive: true })
		document.addEventListener('pointerout', leave)
		document.addEventListener('visibilitychange', lose)
		window.addEventListener('blur', lose)
		return () => {
			if (cursorRef) cursorRef.current = null
			document.removeEventListener('pointermove', follow)
			document.removeEventListener('pointerover', follow)
			document.removeEventListener('pointerout', leave)
			document.removeEventListener('visibilitychange', lose)
			window.removeEventListener('blur', lose)
		}
	}, [halfSize, cursorRef])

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
