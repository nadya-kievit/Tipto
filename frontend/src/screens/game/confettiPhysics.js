import { PLAYER_COLOR_HEX } from '../playerColors.js'

const COLORS = Object.values(PLAYER_COLOR_HEX)
export const SHOWER_START = 300
export const SHOWER_END = 7000
export const SHOWER_PEAK_RATE = 3

export function showerRate(elapsed) {
	if (elapsed < SHOWER_START || elapsed > SHOWER_END) return 0
	const t = (elapsed - SHOWER_START) / (SHOWER_END - SHOWER_START)
	return SHOWER_PEAK_RATE * (1 - t) ** 2.6 + 0.04 * (1 - t)
}

export function showerCount(rate, random = Math.random) {
	return Math.floor(rate) + (random() < rate % 1 ? 1 : 0)
}

const SHAPES = [
	[[0, 0]], [[0, 0]], [[0, 0]],
	[[0, 0], [1, 0]],
	[[0, 0], [1, 0], [2, 0]],
	[[0, 0], [1, 0], [0, 1]],
	[[0, 0], [1, 0], [0, 1], [1, 1]],
	[[0, 0], [1, 0], [2, 0], [1, 1]],
	[[0, 0], [1, 0], [1, 1], [2, 1]],
]

export function lighten(hex, amount) {
	return `#${hex.slice(1).match(/../g).map(channel => {
		const value = parseInt(channel, 16)
		return Math.round(value + (255 - value) * amount).toString(16).padStart(2, '0')
	}).join('')}`
}

export function perimeterPoint({ x, y, width, height }, random = Math.random) {
	let distance = random() * 2 * (width + height)
	if (distance < width) return { x: x + distance, y }
	distance -= width
	if (distance < height) return { x: x + width, y: y + distance }
	distance -= height
	if (distance < width) return { x: x + width - distance, y: y + height }
	distance -= width
	return { x, y: y + height - distance }
}

function spawnPiece(x, y, vx, vy, random) {
	const color = COLORS[Math.floor(random() * COLORS.length)]
	return {
		x, y, vx, vy, color, highlight: lighten(color, 0.35),
		cells: SHAPES[Math.floor(random() * SHAPES.length)],
		size: 5 + random() * 4,
		rot: random() * 2 * Math.PI,
		vr: (random() - 0.5) * 0.25,
		flip: random() * 2 * Math.PI,
		vf: 0.08 + random() * 0.12,
		life: 0,
		term: 2.4 + random() * 2.8,
		sway: 0.2 + random() * 0.5,
		phase: random() * 2 * Math.PI,
	}
}

export function spawnBurstPiece(modal, random = Math.random) {
	const { x, y } = perimeterPoint(modal, random)
	const angle = Math.atan2(y - modal.y - modal.height / 2, x - modal.x - modal.width / 2)
	const speed = 6 + random() * 8
	return spawnPiece(x, y, Math.cos(angle) * speed * 1.6, Math.sin(angle) * speed - 6 - random() * 4, random)
}

export function spawnShowerPiece(width, random = Math.random) {
	return spawnPiece(random() * width, -20 - random() * 40, (random() - 0.5) * 1.5, 1 + random() * 2, random)
}

// Mutate in place to avoid allocating a new object for every particle on every frame.
// Return false when the particle should be removed.
export function step(piece, height) {
	piece.life++
	piece.vy += 0.22
	piece.vx *= 0.985
	piece.vy = Math.min(piece.vy * 0.99, piece.term)
	piece.x += piece.vx + Math.sin(piece.life * 0.05 + piece.phase) * piece.sway
	piece.y += piece.vy
	piece.rot += piece.vr
	piece.flip += piece.vf
	return piece.y <= height + 30
}
