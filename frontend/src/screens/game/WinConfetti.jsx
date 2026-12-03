import { useEffect, useRef, useSyncExternalStore } from 'react'
import { SHOWER_END, showerCount, showerRate, spawnBurstPiece, spawnShowerPiece, step } from './confettiPhysics'

const MOTION_QUERY = '(prefers-reduced-motion: reduce)'
const reducedMotion = () => window.matchMedia(MOTION_QUERY).matches
function subscribeMotion(callback) {
	const query = window.matchMedia(MOTION_QUERY)
	query.addEventListener('change', callback)
	return () => query.removeEventListener('change', callback)
}

export default function WinConfetti({ modalRef }) {
	const canvasRef = useRef(null)
	const reduceMotion = useSyncExternalStore(subscribeMotion, reducedMotion, () => true)

	useEffect(() => {
		if (reduceMotion) return
		const canvas = canvasRef.current
		const modal = modalRef.current
		const context = canvas?.getContext('2d')
		if (!context || !modal) return
		let width, height, frame
		const resize = () => {
			const bounds = canvas.getBoundingClientRect()
			width = bounds.width
			height = bounds.height
			const ratio = window.devicePixelRatio || 1
			canvas.width = Math.round(width * ratio)
			canvas.height = Math.round(height * ratio)
			context.setTransform(ratio, 0, 0, ratio, 0, 0)
		}
		resize()
		window.addEventListener('resize', resize)
		const bounds = canvas.getBoundingClientRect()
		const rect = modal.getBoundingClientRect()
		const perimeter = { x: rect.left - bounds.left, y: rect.top - bounds.top, width: rect.width, height: rect.height }
		const pieces = Array.from({ length: 240 }, () => spawnBurstPiece(perimeter))
		const entrance = modal.animate([
			{ opacity: 0, transform: 'scale(0.9)', offset: 0 },
			{ opacity: 1, transform: 'scale(1.03)', offset: 0.7 },
			{ opacity: 1, transform: 'scale(1)', offset: 1 },
		], { duration: 380, easing: 'ease-out' })
		const start = performance.now()
		const draw = now => {
			const elapsed = now - start
			let n = showerCount(showerRate(elapsed))
			while (n--) pieces.push(spawnShowerPiece(width))
			context.clearRect(0, 0, width, height)
			let alive = 0
			for (const piece of pieces) {
				if (!step(piece, height)) continue
				pieces[alive++] = piece
				context.save()
				context.translate(piece.x, piece.y)
				context.rotate(piece.rot)
				context.scale(Math.cos(piece.flip), 1)
				const s = piece.size
				for (const [a, b] of piece.cells) {
					const px = a * s - s, py = b * s - s
					context.fillStyle = piece.color
					context.fillRect(px, py, s - 1, s - 1)
					context.fillStyle = piece.highlight
					context.fillRect(px, py, s - 1, 1.5)
					context.fillRect(px, py, 1.5, s - 1)
				}
				context.restore()
			}
			pieces.length = alive
			if (alive || elapsed <= SHOWER_END) frame = requestAnimationFrame(draw)
		}
		frame = requestAnimationFrame(draw)
		return () => {
			cancelAnimationFrame(frame)
			window.removeEventListener('resize', resize)
			entrance.cancel()
		}
	}, [modalRef, reduceMotion])

	return reduceMotion ? null : <canvas ref={canvasRef} className="winConfetti" aria-hidden="true" />
}
