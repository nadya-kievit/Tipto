import test from 'node:test'
import assert from 'node:assert/strict'
import { arrangePieces, pieceGeometry, piecesOverlap } from '../src/app/piece-background/backgroundMotion.js'

function makePiece(shape, x, y) {
	return {
		x, y, width: shape[0].length * 29 - 1, height: shape.length * 29 - 1,
		vx: 60, vy: 0, active: true,
		cells: shape.flatMap((row, r) => [...row].flatMap((cell, c) =>
			cell === '#' ? [{ x: c * 29, y: r * 29, width: 28, height: 28 }] : [])),
	}
}

function assertSeparated(pieces, width, height) {
	const active = pieces.filter(piece => piece.active)
	for (let index = 0; index < active.length; index++) {
		const bounds = pieceGeometry(active[index])
		assert.ok(bounds.minX >= -1e-5 && bounds.maxX <= width + 1e-5)
		assert.ok(bounds.minY >= -1e-5 && bounds.maxY <= height + 1e-5)
		for (let other = index + 1; other < active.length; other++) {
			assert.equal(piecesOverlap(active[index], active[other]), false)
		}
	}
}

test('empty spaces in a shape do not cause collisions', () => {
	const frame = makePiece(['###', '#.#', '###'], 0, 0)
	const inside = makePiece(['#'], 29, 29)
	assert.equal(piecesOverlap(frame, inside), false)
	inside.x = 20
	assert.equal(piecesOverlap(frame, inside), true)
})

test('pieces are arranged inside the viewport without overlapping, and again after resize', () => {
	const shapes = [['####', '...#'], ['.#.', '###', '.#.'], ['##', '#.', '##'], ['#####'], ['#'], ['##', '##']]
	const pieces = Array.from({ length: 64 }, (_, index) =>
		makePiece(shapes[index % shapes.length], index * 17, (index * 53) % 800))
	arrangePieces(pieces, 1440, 900)
	assert.equal(pieces.filter(piece => piece.active).length, 64)
	assertSeparated(pieces, 1440, 900)
	arrangePieces(pieces, 360, 640)
	assertSeparated(pieces, 360, 640)
})

test('pieces are arranged below an inset top boundary', () => {
	const pieces = [makePiece(['##', '##'], 10, 0), makePiece(['#'], 100, 5)]
	arrangePieces(pieces, 300, 300, 60)
	for (const piece of pieces) assert.ok(pieceGeometry(piece).minY >= 60)
})
