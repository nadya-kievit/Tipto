import assert from 'node:assert/strict'
import test from 'node:test'
import { phoneTarget } from '../src/screens/game/phone/phoneGeometry.js'

// A 10x10 board where the only legal spot for a one-cell piece is the corner
// diagonal to the player's single placed cell, at row 8, column 8.
const board = Array.from({ length: 10 }, () => Array.from({ length: 10 }, () => ({ playable: true })))
board[9][9] = { playable: true, occupied: true, player: 'me', pieceId: 'me-x' }
const me = { id: 'me', pieces: [{ name: 'x', placed: true }] }
const piece = { name: 'dot', cells: [[0, 0]], rotation: 0, flipped: false }
const bounds = { row: 0, col: 0, rows: 10, cols: 10 }
const rect = { left: 0, top: 0, right: 240, bottom: 240, reach: 300 }
const held = (x, y) => ({ cx: x, cy: y, left: x - 12, top: y - 12, width: 24, height: 24 })
const target = pose => phoneTarget({ board, me, players: [me], piece, bounds, rect, pose, stride: 24 })

test('finds the nearest legal spot however far away it is', () => {
	const found = target(held(30, 30))
	assert.deepEqual(found?.cells, [{ row: 8, col: 8 }])
})

test('the board area runs down to the tray, past the bottom of the grid', () => {
	assert.deepEqual(target(held(120, 270))?.cells, [{ row: 8, col: 8 }])
	assert.equal(target(held(120, 300)), null)
})

test('nothing shows when the current orientation has no legal spot', () => {
	// Block the cell above the corner spot: a vertical bar no longer fits, a horizontal one still does.
	const blocked = board.map(row => row.map(cell => ({ ...cell })))
	blocked[7][8] = { playable: true, occupied: true, player: 'other', pieceId: 'other-x' }
	const bar = cells => ({ name: 'bar', cells, rotation: 0, flipped: false })
	const find = (piece, height, width) => phoneTarget({
		board: blocked, me, players: [me], piece, bounds, rect,
		pose: { ...held(120, 120), width, height }, stride: 24,
	})
	assert.equal(find(bar([[0, 0], [1, 0], [2, 0]]), 72, 24), null)
	assert.deepEqual(find(bar([[0, 0], [0, 1], [0, 2]]), 24, 72)?.cells, [
		{ row: 8, col: 6 }, { row: 8, col: 7 }, { row: 8, col: 8 },
	])
})
