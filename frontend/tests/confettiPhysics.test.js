import assert from 'node:assert/strict'
import test from 'node:test'
import { PLAYER_COLOR_HEX } from '../src/screens/playerColors.js'
import { SHOWER_START, SHOWER_END, SHOWER_PEAK_RATE, showerRate, showerCount, lighten, perimeterPoint, spawnBurstPiece, spawnShowerPiece, step } from '../src/screens/game/confettiPhysics.js'

const modal = { x: 100, y: 200, width: 400, height: 300 }
function seededRandom(seed = 12345) {
	return () => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
		return seed / 2 ** 32
	}
}

test('uniform perimeter distance walks top, right, bottom, and left edges', () => {
	const pointAt = distance => perimeterPoint(modal, () => distance / 1400)
	for (const [distance, x, y] of [[200, 300, 200], [550, 500, 350], [900, 300, 500], [1250, 100, 350]]) {
		const point = pointAt(distance)
		assert.ok(Math.abs(point.x - x) < 1e-9 && Math.abs(point.y - y) < 1e-9)
	}
})

test('burst pieces spawn on the perimeter with the specified outward launch and upward boost', () => {
	const random = seededRandom()
	for (let i = 0; i < 240; i++) {
		const piece = spawnBurstPiece(modal, random)
		assert.ok(piece.x >= modal.x && piece.x <= modal.x + modal.width)
		assert.ok(piece.y >= modal.y && piece.y <= modal.y + modal.height)
		assert.ok(piece.x === modal.x || piece.x === modal.x + modal.width || piece.y === modal.y || piece.y === modal.y + modal.height)
		const dx = piece.x - modal.x - modal.width / 2
		const dy = piece.y - modal.y - modal.height / 2
		assert.ok(dx * piece.vx >= 0, 'Horizontal velocity points outward')
		// Undo the specified upward boost to verify the radial launch on all four sides.
		const angle = Math.atan2(dy, dx)
		const speed = piece.vx / (Math.cos(angle) * 1.6)
		assert.ok(speed >= 6 && speed < 14)
		const boost = Math.sin(angle) * speed - piece.vy
		assert.ok(boost >= 6 && boost < 10)
		assert.ok(dx * (piece.vx / 1.6) + dy * (piece.vy + boost) > 0)
	}
})

test('both spawn helpers use all eight player colors and valid sizes, spins, and drifting variation', () => {
	const colors = new Set(Object.values(PLAYER_COLOR_HEX))
	const seen = new Set()
	const random = seededRandom()
	for (let i = 0; i < 1000; i++) {
		for (const piece of [spawnBurstPiece(modal, random), spawnShowerPiece(1200, random)]) {
			assert.ok(colors.has(piece.color))
			seen.add(piece.color)
			assert.ok(piece.size >= 5 && piece.size < 9)
			assert.ok(piece.rot >= 0 && piece.rot < 2 * Math.PI)
			assert.ok(piece.vr >= -0.125 && piece.vr < 0.125)
			assert.ok(piece.flip >= 0 && piece.flip < 2 * Math.PI)
			assert.ok(piece.vf >= 0.08 && piece.vf < 0.2)
			assert.ok(piece.term >= 2.4 && piece.term < 5.2)
			assert.ok(piece.sway >= 0.2 && piece.sway < 0.7)
			assert.ok(piece.phase >= 0 && piece.phase < 2 * Math.PI)
			assert.equal(piece.life, 0)
		}
	}
	assert.deepEqual(seen, colors)
	const shower = spawnShowerPiece(1200, () => 0.5)
	assert.equal(shower.x, 600)
	assert.equal(shower.y, -40)
	assert.equal(shower.vx, 0)
	assert.equal(shower.vy, 2)
})

test('step applies gravity, drag, flutter, rotation, and terminal velocity', () => {
	const piece = spawnShowerPiece(1000, () => 0.5)
	Object.assign(piece, { x: 100, y: 200, vx: 2, vy: 1, rot: 0, vr: 0.1, flip: 0, vf: 0.15 })
	assert.equal(step(piece, 1000), true)
	assert.equal(piece.life, 1)
	assert.equal(piece.vx, 2 * 0.985)
	assert.equal(piece.vy, 1.22 * 0.99)
	assert.equal(piece.x, 100 + 2 * 0.985 + Math.sin(0.05 + piece.phase) * piece.sway)
	assert.equal(piece.y, 200 + 1.22 * 0.99)
	assert.equal(piece.rot, 0.1)
	assert.equal(piece.flip, 0.15)
	for (const term of [2.4, 5.1]) {
		piece.term = term
		piece.vy = 20
		step(piece, 1000)
		assert.equal(piece.vy, term)
		for (let i = 0; i < 30; i++) {
			step(piece, 1000)
			assert.ok(piece.vy <= term)
		}
	}
})

test('particles leave only by falling off the bottom, regardless of age', () => {
	const lingering = spawnShowerPiece(1000, () => 0.5)
	lingering.life = 1000000
	lingering.y = 500
	assert.equal(step(lingering, 1000), true)
	const boundary = spawnShowerPiece(1000, () => 0.5)
	boundary.y = 1030
	boundary.vy = -0.22
	assert.equal(step(boundary, 1000), true)
	const fallen = spawnShowerPiece(1000, () => 0.5)
	fallen.y = 1030
	assert.equal(step(fallen, 1000), false)
})

test('shower pieces start at varied heights above the viewport', () => {
	const random = seededRandom()
	const heights = new Set()
	for (let i = 0; i < 1000; i++) {
		const piece = spawnShowerPiece(1000, random)
		assert.ok(piece.y >= -60 && piece.y <= -20)
		heights.add(piece.y)
	}
	assert.ok(heights.size > 1)
})

test('shower rate tapers continuously from its peak to occasional stragglers', () => {
	assert.equal(showerRate(SHOWER_START - 1), 0)
	assert.equal(showerRate(SHOWER_END + 1), 0)
	assert.equal(showerRate(SHOWER_START), SHOWER_PEAK_RATE + 0.04)
	assert.equal(showerRate(SHOWER_END), 0)
	let previous = showerRate(SHOWER_START)
	for (let elapsed = SHOWER_START + 100; elapsed <= SHOWER_END; elapsed += 100) {
		const rate = showerRate(elapsed)
		assert.ok(rate < previous)
		previous = rate
	}
	assert.ok(showerRate(SHOWER_END - 1) > 0 && showerRate(SHOWER_END - 1) < 0.001)
})

test('fractional shower counts use deterministic probabilistic rounding', () => {
	assert.equal(showerCount(2.3, () => 0.2), 3)
	assert.equal(showerCount(2.3, () => 0.5), 2)
	assert.equal(showerCount(0.04, () => 0.5), 0)
	assert.equal(showerCount(0.04, () => 0.02), 1)
	assert.equal(showerCount(0, () => 0), 0)
})

test('lighten mixes each RGB channel toward white', () => {
	assert.equal(lighten('#000000', 0.35), '#595959')
	assert.equal(lighten('#ffffff', 0.35), '#ffffff')
	assert.equal(lighten('#0077ee', 0), '#0077ee')
	assert.equal(lighten('#0077ee', 1), '#ffffff')
})
