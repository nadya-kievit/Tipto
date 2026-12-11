import { AABB, Box, Settings, Vec2, World } from 'planck'
import { pieceGeometry } from './backgroundMotion.js'

// The background behaves like pieces floating in space: no gravity, no friction,
// perfectly elastic collisions. Momentum is only ever transferred between pieces.
// Pieces never rotate and all weigh the same, whatever their size.
//
// The screen's edges loop, as if they all touched each other: a piece drifting
// out through the left edge comes back in through the right, and out through the
// bottom comes back in at the top (just under the header in the lobby). While a
// piece crosses an edge it is in both places at once, so it collides on both
// sides. There are no walls.
//
// The logo is the mouse. Every frame it moves exactly to the pointer, pushing
// pieces out of its way, and nothing can knock it back. When the mouse turns up
// somewhere new (the browser had lost track of it, then sees it again), the logo
// appears there at once, and any piece in that spot is shoved aside the shortest
// way out. It does not loop: it follows the pointer past the edges, where the
// page cuts it off, and only the part of it on screen is solid. If a frame would
// ever crush pieces together, it is undone with the logo kept still for that frame.

export const PIXELS_PER_METER = 30
export const MAX_STEP_SECONDS = 1 / 120
// Extra sub-steps for fast motion so nothing moves more than this per sub-step.
export const MAX_STEP_TRAVEL = 2 // px
export const MAX_SUB_STEPS = 40
export const MAX_FRAME_SECONDS = 1 / 20
// A piece gets its copy on the far side this close to an edge, so contacts across
// the edge are in place before it actually crosses.
const WRAP_MARGIN = 8 // px

export const PIECE_MASS = 1
// A piece shoved aside by the logo appearing on top of it moves away at least
// this fast, so it visibly gets out of the way.
export const SHOVE_SPEED = 120 // px/s
// Safety net: if a frame leaves the pieces the logo is pushing squeezed this far
// (into the logo or each other), that frame is undone with the logo still.
export const CRUSH_TOLERANCE = 1.5 // px
// A still logo is a solid wall: pieces bounce off it. A moving logo pushes the
// pieces it meets instead of batting them away (no bounce).
// Like real materials, pieces bounce less when hit very hard. Below this closing
// speed collisions are perfectly elastic; above it the rebound is capped.
export const MAX_REBOUND_SPEED = 240 // px/s

// Three places where real, lossless physics would drift away from the calm
// floating look, each corrected gently:
// 1. Pushing with the logo adds energy. Pieces faster than the ceiling ease back
//    down to it, and any leftover extra energy fades out very slowly overall.
// 2. A piece can legitimately end up at rest (held by the logo, or after giving
//    all its momentum away in a head-on hit). Below the floor it picks up speed
//    again, away from whatever it is touching.
// 3. Numerical rounding. The same slow overall correction keeps total energy at
//    the starting amount.
export const SPEED_FLOOR = 30 // px/s
export const SPEED_CEILING = 240 // px/s
// Hard limit on any piece, e.g. one flicked by a fast mouse. Much faster and the
// engine cannot stop it cleanly when it crashes into a group of pieces.
export const PIECE_MAX_SPEED = 900 // px/s
export const CEILING_HALF_LIFE = 0.5 // s
export const FLOOR_RECOVERY_SECONDS = 0.6
export const ENERGY_HALF_LIFE = 6 // s
const MAX_ENERGY_SCALE_PER_SECOND = 0.05


// Collisions slower than this would otherwise be treated as inelastic (sticky).
// Planck's settings are global; the background is the only user in this app.
Settings.velocityThreshold = 0.5 // m/s, i.e. 15 px/s

const toMeters = pixels => pixels / PIXELS_PER_METER

// Where else a box (x, y, width, height) must also be, in a world whose edges
// loop: the offsets of its copies, other than itself, that reach into the world
// [0, world.width] x [world.top, world.height]. With a margin, boxes within that
// distance of an edge get their copy too. Used for physics and for drawing.
export function wrapOffsets(box, world, margin = 0) {
	const loopWidth = world.width, loopHeight = world.height - (world.top ?? 0)
	const xs = [0], ys = [0]
	if (box.x < margin) xs.push(loopWidth)
	if (box.x + box.width > world.width - margin) xs.push(-loopWidth)
	if (box.y < (world.top ?? 0) + margin) ys.push(loopHeight)
	if (box.y + box.height > world.height - margin) ys.push(-loopHeight)
	const offsets = []
	for (const x of xs) for (const y of ys) if (x || y) offsets.push({ x, y })
	return offsets
}

const shiftGeometry = (geometry, offset) => ({
	minX: geometry.minX + offset.x, maxX: geometry.maxX + offset.x,
	minY: geometry.minY + offset.y, maxY: geometry.maxY + offset.y,
	tiles: geometry.tiles.map(tile => ({ ...tile, x: tile.x + offset.x, y: tile.y + offset.y })),
})

// Deepest overlap between any two tiles of two shapes, in px (no rotation). With
// `inside`, only the part of each overlap within that rectangle counts.
function overlapDepth(a, b, inside = null) {
	if (a.maxX <= b.minX || b.maxX <= a.minX || a.maxY <= b.minY || b.maxY <= a.minY) return 0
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

// Merge a piece's square cells into as few rectangles as possible. Fewer seams
// means nothing can catch on an internal edge while sliding along a piece. The
// 1px gaps between cells are covered so the outline is solid.
export function cellsToRectangles(cells, joinGap = 2) {
	const near = (a, b) => Math.abs(a - b) <= 0.5
	const rows = [...cells].sort((a, b) => a.y - b.y || a.x - b.x)
	const runs = []
	for (const cell of rows) {
		const last = runs[runs.length - 1]
		if (last && near(last.y, cell.y) && near(last.height, cell.height)
			&& cell.x - (last.x + last.width) <= joinGap && cell.x >= last.x) {
			last.width = cell.x + cell.width - last.x
		} else {
			runs.push({ ...cell })
		}
	}
	const merged = []
	for (const run of runs.sort((a, b) => a.x - b.x || a.y - b.y)) {
		const above = merged.find(rect => near(rect.x, run.x) && near(rect.width, run.width)
			&& run.y - (rect.y + rect.height) <= joinGap && run.y >= rect.y)
		if (above) above.height = run.y + run.height - above.y
		else merged.push({ ...run })
	}
	// Close the remaining gaps between touching rectangles of the same piece.
	for (const rect of merged) {
		for (const other of merged) {
			if (other === rect) continue
			const overlapsY = rect.y < other.y + other.height && other.y < rect.y + rect.height
			const overlapsX = rect.x < other.x + other.width && other.x < rect.x + rect.width
			const gapRight = other.x - (rect.x + rect.width)
			const gapDown = other.y - (rect.y + rect.height)
			if (overlapsY && gapRight > 0 && gapRight <= joinGap) rect.width += gapRight
			if (overlapsX && gapDown > 0 && gapDown <= joinGap) rect.height += gapDown
		}
	}
	return merged
}

const NO_OFFSET = { x: 0, y: 0 }

function rectangleShape(rect, offset) {
	return new Box(toMeters(rect.width) / 2, toMeters(rect.height) / 2,
		new Vec2(toMeters(rect.x + offset.x + rect.width / 2), toMeters(rect.y + offset.y + rect.height / 2)), 0)
}

// The body's own fixtures. Each fixture records its wrap-around offset (none here).
function addShape(body, rects, mass) {
	const area = rects.reduce((sum, rect) => sum + toMeters(rect.width) * toMeters(rect.height), 0)
	for (const rect of rects) {
		body.createFixture({
			shape: rectangleShape(rect, NO_OFFSET),
			density: mass / area,
			friction: 0,
			restitution: 1,
			userData: { offset: NO_OFFSET },
		})
	}
	body.resetMassData()
}

// Velocity direction a stalled piece should take: its last direction of travel,
// reflected off anything it is currently pressed against.
function recoveryDirection(body, direction) {
	let { x, y } = direction
	for (let edge = body.getContactList(); edge; edge = edge.next) {
		const contact = edge.contact
		if (!contact.isTouching() || !contact.isEnabled()) continue
		const manifold = contact.getWorldManifold(null)
		if (!manifold) continue
		// The manifold normal points from fixture A to fixture B.
		const sign = contact.getFixtureA().getBody() === body ? 1 : -1
		const nx = manifold.normal.x * sign, ny = manifold.normal.y * sign
		const into = x * nx + y * ny
		if (into > 0) {
			x -= 2 * into * nx
			y -= 2 * into * ny
		}
	}
	const length = Math.hypot(x, y)
	return length > 1e-9 ? { x: x / length, y: y / length } : { x: 1, y: 0 }
}

// pieces: objects with x, y (top-left, px), vx, vy (px/s), speed (cruising px/s),
// cells ([{ x, y, width, height }] relative to the piece), active.
// Positions and velocities are written back onto these objects after each step.
// The world is [0, width] x [topBoundary, height], looping at its edges.
export function createBackgroundSimulation({ pieces, width, height, topBoundary = 0, cursorCells = null }) {
	// Continuous collision is off: sub-steps already keep every move under
	// MAX_STEP_TRAVEL, far less than a cell, so nothing can tunnel through.
	const world = new World({ gravity: new Vec2(0, 0), allowSleep: false, continuousPhysics: false })
	const area = { width, height, top: topBoundary }
	const bounds = { minX: 0, maxX: width, minY: topBoundary, maxY: height }
	const active = pieces.filter(piece => piece.active)
	const startingEnergy = active.reduce((sum, piece) => sum + piece.speed ** 2, 0)

	const bodies = active.map((piece, index) => {
		const body = world.createBody({
			type: 'dynamic',
			position: new Vec2(toMeters(piece.x), toMeters(piece.y)),
			fixedRotation: true,
			allowSleep: false,
		})
		const rects = cellsToRectangles(piece.cells)
		addShape(body, rects, PIECE_MASS)
		body.setLinearVelocity(new Vec2(toMeters(piece.vx), toMeters(piece.vy)))
		const box = {
			x: Math.min(...rects.map(rect => rect.x)), y: Math.min(...rects.map(rect => rect.y)),
			right: Math.max(...rects.map(rect => rect.x + rect.width)),
			bottom: Math.max(...rects.map(rect => rect.y + rect.height)),
		}
		body.setUserData({ index, rects, box, copies: new Map() })
		const speed = Math.hypot(piece.vx, piece.vy)
		piece.direction = speed > 1e-6 ? { x: piece.vx / speed, y: piece.vy / speed } : { x: 1, y: 0 }
		return body
	})
	const pieceIndex = new Map(bodies.map((body, index) => [body, index]))

	const positionOf = body => {
		const position = body.getPosition()
		return { x: position.x * PIXELS_PER_METER, y: position.y * PIXELS_PER_METER }
	}
	const boxOf = body => {
		const { box } = body.getUserData()
		const at = positionOf(body)
		return { x: at.x + box.x, y: at.y + box.y, width: box.right - box.x, height: box.bottom - box.y }
	}

	// Keep each piece's position on the world, and its copies on the far side of
	// any edge it is near or crossing. Copies are extra fixtures of the same body
	// (no mass of their own), so the piece moves and collides as one.
	const wrapPiece = body => {
		const data = body.getUserData()
		const box = boxOf(body)
		const centreX = box.x + box.width / 2, centreY = box.y + box.height / 2
		let shiftX = 0, shiftY = 0
		if (centreX >= width) shiftX = -width
		else if (centreX < 0) shiftX = width
		if (centreY >= height) shiftY = -(height - topBoundary)
		else if (centreY < topBoundary) shiftY = height - topBoundary
		if (shiftX || shiftY) {
			const position = body.getPosition()
			body.setTransform(new Vec2(position.x + toMeters(shiftX), position.y + toMeters(shiftY)), 0)
			box.x += shiftX
			box.y += shiftY
		}
		const needed = new Map(wrapOffsets(box, area, WRAP_MARGIN).map(offset => [`${offset.x},${offset.y}`, offset]))
		for (const [key, fixtures] of data.copies) {
			if (needed.has(key)) continue
			for (const fixture of fixtures) body.destroyFixture(fixture)
			data.copies.delete(key)
		}
		for (const [key, offset] of needed) {
			if (data.copies.has(key)) continue
			data.copies.set(key, data.rects.map(rect => body.createFixture({
				shape: rectangleShape(rect, offset),
				density: 0,
				friction: 0,
				restitution: 1,
				userData: { offset },
			})))
		}
	}
	bodies.forEach(wrapPiece)

	// The logo is kinematic: it goes exactly where it is put and is never pushed.
	let cursorBody = null
	let cursorShape = null
	if (cursorCells?.length) {
		cursorBody = world.createBody({ type: 'kinematic', position: new Vec2(0, 0), active: false })
		addShape(cursorBody, cellsToRectangles(cursorCells), 1)
		cursorShape = {
			cells: cursorCells,
			width: Math.max(...cursorCells.map(cell => cell.x + cell.width)),
			height: Math.max(...cursorCells.map(cell => cell.y + cell.height)),
		}
	}
	let cursorTarget = null // px, top-left
	let teleportId = null

	const boundsOf = fixture => {
		const box = new AABB()
		fixture.getShape().computeAABB(box, fixture.getBody().getTransform(), 0)
		return box
	}
	const meetOnScreen = (fixtureA, fixtureB) => {
		const a = boundsOf(fixtureA), b = boundsOf(fixtureB)
		const x0 = Math.max(a.lowerBound.x, b.lowerBound.x, 0), x1 = Math.min(a.upperBound.x, b.upperBound.x, toMeters(width))
		const y0 = Math.max(a.lowerBound.y, b.lowerBound.y, toMeters(topBoundary)), y1 = Math.min(a.upperBound.y, b.upperBound.y, toMeters(height))
		return x1 > x0 && y1 > y0
	}

	world.on('pre-solve', contact => {
		const fixtureA = contact.getFixtureA(), fixtureB = contact.getFixtureB()
		const bodyA = fixtureA.getBody(), bodyB = fixtureB.getBody()
		const manifold = contact.getWorldManifold(null)
		if (!manifold) return
		const { x: nx, y: ny } = manifold.normal // from A towards B
		if (cursorBody && (bodyA === cursorBody || bodyB === cursorBody)) {
			// Only the part of the logo on screen is solid: ignore the contact unless
			// the two shapes meet somewhere inside the world.
			if (!meetOnScreen(fixtureA, fixtureB)) return contact.setEnabled(false)
			const sign = bodyA === cursorBody ? 1 : -1
			const velocity = cursorBody.getLinearVelocity()
			const push = (velocity.x * nx + velocity.y * ny) * sign * PIXELS_PER_METER
			contact.setRestitution(push > 1 ? 0 : 1)
			return
		}
		// Across an edge, the same two pieces can meet twice: A against B's copy and
		// A's copy against B. Keep exactly one of them; copies never meet copies.
		const offsetA = fixtureA.getUserData().offset, offsetB = fixtureB.getUserData().offset
		const copyA = offsetA.x || offsetA.y, copyB = offsetB.x || offsetB.y
		if (copyA && copyB) return contact.setEnabled(false)
		if (copyA || copyB) {
			const [own, copied, offset] = copyA ? [bodyB, bodyA, offsetA] : [bodyA, bodyB, offsetB]
			const mirrored = own.getUserData().copies.has(`${-offset.x},${-offset.y}`)
			if (mirrored && own.getUserData().index > copied.getUserData().index) return contact.setEnabled(false)
		}
		const va = bodyA.getLinearVelocity(), vb = bodyB.getLinearVelocity()
		const closing = ((va.x - vb.x) * nx + (va.y - vb.y) * ny) * PIXELS_PER_METER
		contact.setRestitution(closing > MAX_REBOUND_SPEED ? MAX_REBOUND_SPEED / closing : 1)
	})

	const cursorGeometryAt = (x, y) => pieceGeometry({ ...cursorShape, x, y })
	// A piece's shape at (x, y) and its copies across the edges it is crossing.
	const pieceGeometries = (index, x, y) => {
		const piece = active[index]
		const geometry = pieceGeometry({ ...piece, x, y })
		const box = { x: geometry.minX, y: geometry.minY, width: geometry.maxX - geometry.minX, height: geometry.maxY - geometry.minY }
		return [geometry, ...wrapOffsets(box, area).map(offset => shiftGeometry(geometry, offset))]
	}

	const syncPiecesFromBodies = () => {
		for (let index = 0; index < active.length; index++) {
			const position = positionOf(bodies[index])
			const velocity = bodies[index].getLinearVelocity()
			active[index].x = position.x
			active[index].y = position.y
			active[index].vx = velocity.x * PIXELS_PER_METER
			active[index].vy = velocity.y * PIXELS_PER_METER
		}
	}

	// The logo just appeared at (x, y): move every piece under it out of the way,
	// each along whichever of the four directions clears it the shortest way, and
	// send it moving that way. Only the part of the logo on screen counts.
	const shoveAside = (x, y) => {
		const logoTiles = cursorGeometryAt(x, y).tiles.flatMap(tile => {
			const x0 = Math.max(tile.x - tile.hw, 0), x1 = Math.min(tile.x + tile.hw, width)
			const y0 = Math.max(tile.y - tile.hh, topBoundary), y1 = Math.min(tile.y + tile.hh, height)
			return x1 > x0 && y1 > y0 ? [{ x0, x1, y0, y1 }] : []
		})
		if (!logoTiles.length) return
		const gap = 0.5 // px left between them, a little more than contact needs
		for (let index = 0; index < active.length; index++) {
			const body = bodies[index]
			const at = positionOf(body)
			const pieceTiles = pieceGeometries(index, at.x, at.y).flatMap(geometry => geometry.tiles)
				.map(tile => ({ x0: tile.x - tile.hw, x1: tile.x + tile.hw, y0: tile.y - tile.hh, y1: tile.y + tile.hh }))
			const overlapping = (dx, dy) => pieceTiles.some(p => logoTiles.some(l =>
				p.x0 + dx < l.x1 && l.x0 < p.x1 + dx && p.y0 + dy < l.y1 && l.y0 < p.y1 + dy))
			if (!overlapping(0, 0)) continue
			// How far the piece must go in a direction until none of it overlaps the logo.
			const clearance = (ux, uy) => {
				let distance = 0
				for (let round = 0; round < 8; round++) {
					let needed = distance
					for (const p of pieceTiles) {
						for (const l of logoTiles) {
							const dx = ux * distance, dy = uy * distance
							if (!(p.x0 + dx < l.x1 && l.x0 < p.x1 + dx && p.y0 + dy < l.y1 && l.y0 < p.y1 + dy)) continue
							if (ux > 0) needed = Math.max(needed, l.x1 - p.x0 + gap)
							if (ux < 0) needed = Math.max(needed, p.x1 - l.x0 + gap)
							if (uy > 0) needed = Math.max(needed, l.y1 - p.y0 + gap)
							if (uy < 0) needed = Math.max(needed, p.y1 - l.y0 + gap)
						}
					}
					if (needed === distance) break
					distance = needed
				}
				return distance
			}
			const [ux, uy, distance] = [[1, 0], [-1, 0], [0, 1], [0, -1]]
				.map(([dx, dy]) => [dx, dy, clearance(dx, dy)])
				.sort((a, b) => a[2] - b[2])[0]
			body.setTransform(new Vec2(toMeters(at.x + ux * distance), toMeters(at.y + uy * distance)), 0)
			const velocity = body.getLinearVelocity()
			const along = (velocity.x * ux + velocity.y * uy) * PIXELS_PER_METER
			if (along < SHOVE_SPEED) {
				const boost = toMeters(SHOVE_SPEED - along)
				body.setLinearVelocity(new Vec2(velocity.x + ux * boost, velocity.y + uy * boost))
			}
			wrapPiece(body)
		}
	}

	const cursorPosition = () => (cursorBody?.isActive() ? positionOf(cursorBody) : null)

	const placeCursor = (x, y) => {
		cursorBody.setTransform(new Vec2(toMeters(x), toMeters(y)), 0)
		cursorBody.setLinearVelocity(new Vec2(0, 0))
	}

	// pointer: { x, y } top-left the logo should be at (px, container space), or
	// null when there is no mouse. pointer.teleportId changes when the mouse turns
	// up somewhere new: the logo then appears there at once instead of travelling.
	const updateCursor = pointer => {
		if (!cursorBody) return
		if (!pointer) {
			cursorTarget = null
			if (cursorBody.isActive()) cursorBody.setActive(false)
			return
		}
		cursorTarget = { x: pointer.x, y: pointer.y }
		if (!cursorBody.isActive() || pointer.teleportId !== teleportId) {
			teleportId = pointer.teleportId
			if (!cursorBody.isActive()) cursorBody.setActive(true)
			placeCursor(cursorTarget.x, cursorTarget.y)
			shoveAside(cursorTarget.x, cursorTarget.y)
		}
	}

	const touchingPieces = body => {
		const result = []
		for (let edge = body.getContactList(); edge; edge = edge.next) {
			if (pieceIndex.has(edge.other) && edge.contact.isTouching() && edge.contact.isEnabled()) result.push(edge.other)
		}
		return result
	}

	// Pieces held by the logo, directly or through a chain of touching pieces.
	const heldPieces = () => {
		const held = new Set()
		if (!cursorBody?.isActive()) return held
		const queue = [cursorBody]
		while (queue.length) {
			for (const other of touchingPieces(queue.pop())) {
				if (held.has(other)) continue
				held.add(other)
				queue.push(other)
			}
		}
		return held
	}

	const regulateSpeeds = seconds => {
		const ceilingKeep = 2 ** (-seconds / CEILING_HALF_LIFE)
		const floorGain = SPEED_FLOOR * seconds / FLOOR_RECOVERY_SECONDS
		let anyAboveCeiling = false
		const held = heldPieces()
		const speeds = bodies.map((body, index) => {
			const velocity = body.getLinearVelocity()
			const vx = velocity.x * PIXELS_PER_METER, vy = velocity.y * PIXELS_PER_METER
			let speed = Math.hypot(vx, vy)
			const piece = active[index]
			if (speed > 1) piece.direction = { x: vx / speed, y: vy / speed }
			let direction = speed > 1e-6 ? { x: vx / speed, y: vy / speed } : piece.direction
			if (speed > SPEED_CEILING) {
				anyAboveCeiling = true
				speed = SPEED_CEILING + (speed - SPEED_CEILING) * ceilingKeep
			} else if (speed < SPEED_FLOOR && !held.has(body)) {
				// Pieces held by the logo stay held; they only drift off once free.
				if (speed < 1) direction = recoveryDirection(body, piece.direction)
				speed = Math.min(SPEED_FLOOR, speed + floorGain)
			}
			return { speed, direction }
		})
		// Very slow overall correction towards the starting energy, over the free
		// pieces only (held pieces are at rest on purpose).
		let freeEnergy = 0
		speeds.forEach(({ speed }, index) => { if (!held.has(bodies[index])) freeEnergy += speed ** 2 })
		const freeShare = startingEnergy * (bodies.length - held.size) / Math.max(1, bodies.length)
		let scale = 1
		if (!anyAboveCeiling && freeEnergy > 0 && freeShare > 0) {
			const blend = 1 - 2 ** (-seconds / ENERGY_HALF_LIFE)
			scale = Math.sqrt((freeEnergy + (freeShare - freeEnergy) * blend) / freeEnergy)
			const limit = MAX_ENERGY_SCALE_PER_SECOND * seconds
			scale = Math.min(1 + limit, Math.max(1 - limit, scale))
		}
		speeds.forEach(({ speed, direction }, index) => {
			const body = bodies[index]
			const next = held.has(body) ? speed : Math.max(speed * scale, Math.min(speed, SPEED_FLOOR))
			body.setLinearVelocity(new Vec2(toMeters(direction.x * next), toMeters(direction.y * next)))
		})
	}

	const fastestSpeed = () => {
		let fastest = 0
		for (const body of bodies) {
			const velocity = body.getLinearVelocity()
			fastest = Math.max(fastest, Math.hypot(velocity.x, velocity.y) * PIXELS_PER_METER)
		}
		return fastest
	}

	// Advance the world one frame while the logo travels in a straight line from
	// `from` to `to` (px, top-left).
	const simulateFrame = (frame, from, to) => {
		const logoSpeed = from && to ? Math.hypot(to.x - from.x, to.y - from.y) / frame : 0
		const steps = Math.min(MAX_SUB_STEPS, Math.max(Math.ceil(frame / MAX_STEP_SECONDS),
			Math.ceil(Math.max(fastestSpeed(), logoSpeed) * frame / MAX_STEP_TRAVEL)))
		if (from && to) {
			cursorBody.setTransform(new Vec2(toMeters(from.x), toMeters(from.y)), 0)
			cursorBody.setLinearVelocity(new Vec2(toMeters(to.x - from.x) / frame, toMeters(to.y - from.y) / frame))
		}
		const maxSpeed = toMeters(PIECE_MAX_SPEED)
		for (let index = 0; index < steps; index++) {
			world.step(frame / steps, 10, 6)
			for (const body of bodies) {
				wrapPiece(body)
				const velocity = body.getLinearVelocity()
				const speed = Math.hypot(velocity.x, velocity.y)
				if (speed > maxSpeed) body.setLinearVelocity(new Vec2(velocity.x * maxSpeed / speed, velocity.y * maxSpeed / speed))
			}
		}
		if (from && to) {
			// Land exactly on the destination; keep the velocity for the next
			// frame's contacts (a moving logo pushes, a still one bounces).
			cursorBody.setTransform(new Vec2(toMeters(to.x), toMeters(to.y)), 0)
		}
	}

	// Move the logo for this frame: to the pointer, pushing anything in the way.
	// If the move would crush pieces together, the frame is undone with the logo
	// kept still; it moves to the pointer again on the next frame.
	const advanceWithCursor = frame => {
		const from = cursorPosition()
		const target = cursorTarget
		const deepestBefore = cursorPressDepth()
		const start = snapshot()
		simulateFrame(frame, from, target)
		if (cursorPressDepth() > Math.max(CRUSH_TOLERANCE, deepestBefore + 0.05)) {
			restore(start)
			// The undone attempt left its contact forces in the engine's cache;
			// solve the redo from scratch so they are not applied again.
			world.setWarmStarting(false)
			simulateFrame(frame, from, from)
			world.setWarmStarting(true)
		}
	}

	// The deepest squeeze in the group the logo is pushing: the logo into a piece
	// (on screen), or pieces of the group into each other (px).
	const cursorPressDepth = () => {
		const cache = new Map()
		const geometries = body => {
			if (!cache.has(body)) {
				const at = positionOf(body)
				cache.set(body, body === cursorBody ? [cursorGeometryAt(at.x, at.y)] : pieceGeometries(pieceIndex.get(body), at.x, at.y))
			}
			return cache.get(body)
		}
		const depth = (a, b) => {
			let deepest = 0
			for (const ga of geometries(a)) {
				for (const gb of geometries(b)) {
					deepest = Math.max(deepest, overlapDepth(ga, gb, a === cursorBody || b === cursorBody ? bounds : null))
				}
			}
			return deepest
		}
		let deepest = 0
		const visited = new Set([cursorBody])
		const queue = [cursorBody]
		while (queue.length) {
			const body = queue.pop()
			for (let edge = body.getContactList(); edge; edge = edge.next) {
				const other = edge.other
				if (!pieceIndex.has(other)) continue
				const d = depth(body, other)
				deepest = Math.max(deepest, d)
				if ((d > 0 || edge.contact.isTouching()) && !visited.has(other)) {
					visited.add(other)
					queue.push(other)
				}
			}
		}
		return deepest
	}

	const allBodies = cursorBody ? [...bodies, cursorBody] : bodies
	const snapshot = () => allBodies.map(body => ({
		position: body.getPosition().clone(),
		velocity: body.getLinearVelocity().clone(),
	}))
	const restore = state => {
		allBodies.forEach((body, index) => {
			body.setTransform(state[index].position, 0)
			body.setLinearVelocity(state[index].velocity)
		})
		bodies.forEach(wrapPiece)
	}

	const step = (seconds, pointer = null) => {
		updateCursor(pointer)
		const frame = Math.min(Math.max(seconds, 0), MAX_FRAME_SECONDS)
		if (frame > 0) {
			if (cursorBody?.isActive() && cursorTarget) advanceWithCursor(frame)
			else simulateFrame(frame, null, null)
			regulateSpeeds(frame)
		}
		syncPiecesFromBodies()
	}

	return { step, cursorPosition, world }
}
