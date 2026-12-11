import test from 'node:test'
import assert from 'node:assert/strict'
import { arrangePieces, pieceGeometry } from '../src/app/piece-background/backgroundMotion.js'
import { cellsToRectangles, createBackgroundSimulation, SPEED_FLOOR, wrapOffsets } from '../src/app/piece-background/backgroundPhysics.js'

const CELL = 28
const PITCH = 29
const LOGO_CELLS = [
	{ x: 29, y: 29, width: 28, height: 28 },
	{ x: 29, y: 0, width: 28, height: 28 },
	{ x: 0, y: 29, width: 28, height: 28 },
]
const LOGO = { cells: LOGO_CELLS, width: 57, height: 57 }
const SHAPES = [['####', '...#'], ['#.', '##'], ['##', '#.', '##'], ['.#.', '.#.', '###'], ['#..', '##.', '.##'],
	['.#', '##', '##'], ['.#.', '###', '..#'], ['##', '##'], ['###', '..#'], ['.#.', '###'], ['##.', '.##'],
	['#'], ['##'], ['###'], ['####'], ['#####']]

function makePiece(shape, x, y, vx = 0, vy = 0) {
	return {
		x, y, vx, vy, active: true,
		speed: Math.hypot(vx, vy) || 80,
		width: shape[0].length * PITCH - 1, height: shape.length * PITCH - 1,
		cells: shape.flatMap((row, r) => [...row].flatMap((cell, c) =>
			cell === '#' ? [{ x: c * PITCH, y: r * PITCH, width: CELL, height: CELL }] : [])),
	}
}

// Deepest overlap between any two tiles of two shapes, in px. With `inside`, only
// the part of each overlap within that rectangle counts.
function tileOverlap(a, b, inside = null) {
	let deepest = 0
	for (const s of a.tiles) {
		for (const t of b.tiles) {
			let x0 = Math.max(s.x - s.hw, t.x - t.hw), x1 = Math.min(s.x + s.hw, t.x + t.hw)
			let y0 = Math.max(s.y - s.hh, t.y - t.hh), y1 = Math.min(s.y + s.hh, t.y + t.hh)
			if (inside) {
				x0 = Math.max(x0, inside.minX); x1 = Math.min(x1, inside.maxX)
				y0 = Math.max(y0, inside.minY); y1 = Math.min(y1, inside.maxY)
			}
			if (x1 > x0 && y1 > y0) deepest = Math.max(deepest, Math.min(x1 - x0, y1 - y0))
		}
	}
	return deepest
}

// A shape and its copies across the edges of a looping world.
function copies(shape, world) {
	const geometry = pieceGeometry(shape)
	const box = { x: geometry.minX, y: geometry.minY, width: geometry.maxX - geometry.minX, height: geometry.maxY - geometry.minY }
	return [geometry, ...wrapOffsets(box, world).map(offset => ({
		tiles: geometry.tiles.map(tile => ({ ...tile, x: tile.x + offset.x, y: tile.y + offset.y })),
	}))]
}

// Deepest overlap between two shapes on screen, counting the edges as looping.
// The logo itself does not loop.
function overlap(a, b, world = { width: 1e6, height: 1e6, top: 0 }) {
	const screen = { minX: 0, maxX: world.width, minY: world.top, maxY: world.height }
	const aCopies = a.cells === LOGO_CELLS ? [pieceGeometry(a)] : copies(a, world)
	let deepest = 0
	for (const ga of aCopies) for (const gb of copies(b, world)) deepest = Math.max(deepest, tileOverlap(ga, gb, screen))
	return deepest
}

function randomGenerator(seed) {
	let state = seed
	return () => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0
		return state / 4294967296
	}
}

function fullScene(seed, width, height) {
	const random = randomGenerator(seed)
	const pieces = SHAPES.concat(SHAPES).concat(SHAPES.slice(0, 8)).map(shape => {
		const angle = random() * Math.PI * 2
		const speed = 48 + random() * 60
		const piece = makePiece(shape, random() * (width - 150), random() * (height - 150),
			Math.cos(angle) * speed, Math.sin(angle) * speed)
		piece.speed = speed
		return piece
	})
	arrangePieces(pieces, width, height)
	return pieces.filter(piece => piece.active)
}

// Drive the logo with a pointer path. Returns the deepest logo/piece overlap seen.
function drive(simulation, pieces, frames, pointerAt, world) {
	let deepest = 0
	for (let frame = 0; frame < frames; frame++) {
		simulation.step(1 / 60, pointerAt(frame / 60))
		const logo = simulation.cursorPosition()
		if (logo) for (const piece of pieces) deepest = Math.max(deepest, overlap({ ...LOGO, ...logo }, piece, world))
	}
	return deepest
}

test('cells merge into solid rectangles that cover the gaps between them', () => {
	const piece = makePiece(['####', '...#'], 0, 0)
	const rects = cellsToRectangles(piece.cells)
	assert.equal(rects.length, 2)
	assert.deepEqual(rects.find(rect => rect.y === 0), { x: 0, y: 0, width: 115, height: 29 })
	assert.deepEqual(rects.find(rect => rect.y === 29), { x: 87, y: 29, width: 28, height: 28 })
})

test('floating pieces never overlap, never stop and keep their total energy', () => {
	const pieces = fullScene(11, 1022, 1736)
	const world = { width: 1022, height: 1736, top: 0 }
	const simulation = createBackgroundSimulation({ pieces, width: 1022, height: 1736 })
	const energy = () => pieces.reduce((sum, piece) => sum + piece.vx ** 2 + piece.vy ** 2, 0)
	const before = energy()
	for (let frame = 0; frame < 60 * 30; frame++) {
		simulation.step(1 / 60)
		if (frame % 10) continue
		for (let index = 0; index < pieces.length; index++) {
			for (let other = index + 1; other < pieces.length; other++) {
				assert.ok(overlap(pieces[index], pieces[other], world) < 1, `frame ${frame}: pieces overlap`)
			}
		}
	}
	assert.ok(Math.abs(energy() / before - 1) < 0.05, `energy changed by ${energy() / before}`)
	for (const piece of pieces) assert.ok(Math.hypot(piece.vx, piece.vy) > 1)
})

test('big and small pieces weigh the same', () => {
	const hit = shape => {
		const small = makePiece(['#'], 100, 100, 200, 0)
		const other = makePiece(shape, 200, 100)
		const simulation = createBackgroundSimulation({ pieces: [small, other], width: 2000, height: 400 })
		for (let frame = 0; frame < 30; frame++) simulation.step(1 / 60)
		return [small.vx, other.vx]
	}
	const single = hit(['#'])
	const long = hit(['#####'])
	assert.ok(Math.abs(single[0] - long[0]) < 1e-6 && Math.abs(single[1] - long[1]) < 1e-6)
	assert.ok(single[1] > 150, 'momentum is handed on')
})

test('pieces never rotate, even when hit off centre', () => {
	const small = makePiece(['#'], 100, 90, 200, 0)
	const long = makePiece(['#####'], 200, 100)
	const simulation = createBackgroundSimulation({ pieces: [small, long], width: 2000, height: 600 })
	for (let frame = 0; frame < 30; frame++) simulation.step(1 / 60)
	for (let body = simulation.world.getBodyList(); body; body = body.getNext()) {
		assert.equal(body.getAngle(), 0)
	}
})

test('the logo stays exactly on the pointer while pushing free pieces and turning near them', () => {
	const pieces = [makePiece(['#'], 400, 300), makePiece(['#####'], 300, 420)]
	const simulation = createBackgroundSimulation({ pieces, width: 2000, height: 900, cursorCells: LOGO_CELLS })
	const path = t => t < 1
		? { x: 200 + t * 800, y: 286 } // ram the single cell at 800 px/s
		: { x: 1000 - Math.sin((t - 1) * 12) * 300, y: 362 } // swerve right beside the long piece
	for (let frame = 0; frame < 120; frame++) {
		const pointer = path(frame / 60)
		simulation.step(1 / 60, pointer)
		const logo = simulation.cursorPosition()
		assert.ok(Math.hypot(logo.x - pointer.x, logo.y - pointer.y) < 0.01, `frame ${frame}: logo lagged`)
	}
})

test('the logo follows the pointer exactly in open space', () => {
	const simulation = createBackgroundSimulation({ pieces: [makePiece(['#'], 50, 700)], width: 1000, height: 800, cursorCells: LOGO_CELLS })
	for (let frame = 0; frame < 40; frame++) {
		const pointer = { x: 100 + frame * 16, y: 200 }
		simulation.step(1 / 60, pointer)
		const logo = simulation.cursorPosition()
		assert.ok(Math.hypot(logo.x - pointer.x, logo.y - pointer.y) < 0.01)
	}
})

test('the logo never overlaps a piece while swiping through a full scene', () => {
	const pieces = fullScene(7, 1022, 1736)
	const world = { width: 1022, height: 1736, top: 0 }
	const simulation = createBackgroundSimulation({ pieces, width: 1022, height: 1736, cursorCells: LOGO_CELLS })
	const random = randomGenerator(3)
	let pointer = { x: 500, y: 800 }, goal = pointer
	const deepest = drive(simulation, pieces, 60 * 20, t => {
		if (Math.round(t * 60) % 45 === 0) goal = { x: random() * 1022, y: random() * 1736 }
		pointer = { x: pointer.x + (goal.x - pointer.x) * 0.1, y: pointer.y + (goal.y - pointer.y) * 0.1 }
		return pointer
	}, world)
	// Sub-pixel contact is normal; anything deeper is undone by the safety net.
	assert.ok(deepest < 1.5, `logo overlapped a piece by ${deepest}px`)
})

test('the logo follows the pointer past the edges, so the page can cut it off', () => {
	const simulation = createBackgroundSimulation({ pieces: [makePiece(['#'], 500, 500)], width: 1000, height: 800, cursorCells: LOGO_CELLS })
	for (const pointer of [{ x: 300, y: 300 }, { x: -20, y: 300 }, { x: 980, y: -30 }, { x: 600, y: 780 }]) {
		simulation.step(1 / 60, pointer)
		const logo = simulation.cursorPosition()
		assert.ok(Math.hypot(logo.x - pointer.x, logo.y - pointer.y) < 0.01)
	}
})

test('a piece drifting out through an edge comes back in through the opposite one', () => {
	const across = makePiece(['###'], 950, 300, 200, 0)
	const down = makePiece(['##'], 400, 780, 0, 150)
	const simulation = createBackgroundSimulation({ pieces: [across, down], width: 1000, height: 800, topBoundary: 70 })
	const xs = [], ys = []
	for (let frame = 0; frame < 30; frame++) {
		simulation.step(1 / 60)
		xs.push(across.x)
		ys.push(down.y)
	}
	assert.ok(xs.some(x => x < 0) && xs.at(-1) > 0 && xs.at(-1) < 100, 'came back in on the left')
	assert.ok(Math.abs(xs.at(-1) - (950 + 200 * 0.5 - 1000)) < 0.5, 'kept going at the same speed')
	assert.ok(ys.at(-1) > 70 && ys.at(-1) < 140, 'came back in just under the top boundary')
	assert.equal(across.y, 300)
})

test('pieces meet across an edge exactly as they do in open space', () => {
	const collide = (aX, bX) => {
		const a = makePiece(['#'], aX, 300, 120, 0), b = makePiece(['#'], bX, 300, -120, 0)
		const simulation = createBackgroundSimulation({ pieces: [a, b], width: 1000, height: 800 })
		let deepest = 0
		for (let frame = 0; frame < 40; frame++) {
			simulation.step(1 / 60)
			deepest = Math.max(deepest, overlap(a, b, { width: 1000, height: 800, top: 0 }))
		}
		return { a: a.vx, b: b.vx, deepest }
	}
	const open = collide(400, 480)
	const acrossEdge = collide(1000 - 28 - 40, 40)
	assert.ok(Math.abs(open.a - acrossEdge.a) < 1e-6 && Math.abs(open.b - acrossEdge.b) < 1e-6)
	assert.ok(acrossEdge.a < 0 && acrossEdge.b > 0, 'they bounced')
	assert.ok(acrossEdge.deepest < 0.5)
})

test('the part of the logo past an edge does not touch pieces on the other side', () => {
	const piece = makePiece(['#'], 2, 300)
	const simulation = createBackgroundSimulation({ pieces: [piece], width: 1000, height: 800, cursorCells: LOGO_CELLS })
	for (let frame = 0; frame < 20; frame++) simulation.step(1 / 60, { x: 1000 - 20, y: 290 })
	assert.ok(Math.abs(piece.vx) <= SPEED_FLOOR + 1e-6, 'not hit, only its gentle drift')
})


test('with no new position from the browser, the logo stays exactly where it is', () => {
	const pieces = fullScene(5, 1022, 1736)
	const simulation = createBackgroundSimulation({ pieces, width: 1022, height: 1736, cursorCells: LOGO_CELLS })
	const parked = { x: -20, y: 600, teleportId: 1 } // left the window here, partly off the edge
	for (let frame = 0; frame < 300; frame++) {
		simulation.step(1 / 60, parked)
		const logo = simulation.cursorPosition()
		assert.ok(Math.hypot(logo.x - parked.x, logo.y - parked.y) < 0.01, `frame ${frame}: logo moved`)
	}
})

test('when the mouse turns up somewhere new, the logo appears there at once and shoves aside a piece in that spot', () => {
	const world = { width: 1000, height: 800, top: 0 }
	for (const shape of [['##', '##'], ['#####'], ['####', '...#']]) {
		const piece = makePiece(shape, 395, 395)
		const onTheWay = makePiece(['#'], 250, 300)
		const simulation = createBackgroundSimulation({ pieces: [piece, onTheWay], width: 1000, height: 800, cursorCells: LOGO_CELLS })
		simulation.step(1 / 60, { x: 100, y: 280, teleportId: 1 })
		const wayBefore = { x: onTheWay.x, y: onTheWay.y }
		simulation.step(1 / 60, { x: 400, y: 400, teleportId: 2 })
		const logo = simulation.cursorPosition()
		assert.ok(Math.hypot(logo.x - 400, logo.y - 400) < 0.01, 'logo exactly on the mouse')
		assert.equal(overlap({ ...LOGO, ...logo }, piece, world), 0, 'the piece was moved out of the way')
		assert.ok(Math.hypot(piece.vx, piece.vy) >= 100, 'and is moving away')
		assert.ok(Math.hypot(onTheWay.x - wayBefore.x, onTheWay.y - wayBefore.y) < 1, 'nothing in between was swept along')
	}
})

test('the mouse coming back through an edge puts the logo across it, shoving a piece there out of the way', () => {
	const world = { width: 1000, height: 800, top: 0 }
	const piece = makePiece(['##'], 300, 800 - 28)
	const simulation = createBackgroundSimulation({ pieces: [piece], width: 1000, height: 800, cursorCells: LOGO_CELLS })
	simulation.step(1 / 60, { x: 290 - 28.5, y: 798 - 28.5, teleportId: 1 })
	const logo = simulation.cursorPosition()
	assert.ok(Math.hypot(logo.x - (290 - 28.5), logo.y - (798 - 28.5)) < 0.01)
	assert.equal(overlap({ ...LOGO, ...logo }, piece, world), 0)
	// The shortest way out may be through the edge, which loops to the top.
	assert.ok(Math.hypot(piece.vx, piece.vy) >= 100, 'moving away')
})
