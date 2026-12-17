// The boards shown in the "How to play" rules. `shape` rows use '#' for a playable
// square and '.' for a gap. `pieces` are already on the board; `ghost` is the piece
// the board shows being placed (it slides in from `from`, measured in cells);
// `marks` are ✓ / ✗ badges on a cell corner or side; `start` is a start square.
//
// Pieces are drawn in the colour the player picked in the lobby: the dialog sets
// --howto-you from it.

const YOU = 'var(--howto-you)'

const SMALL = ['#####', '#####', '#####', '#####', '#####']
const OWN = { cells: [[3, 0], [4, 0], [4, 1]], color: YOU }

export const GAMEPLAY_BOARDS = {
	start: {
		shape: SMALL,
		start: [{ row: 3, col: 1, color: YOU }],
		pieces: [],
		ghost: { cells: [[2, 1], [3, 1], [3, 2]], color: YOU, from: [-1.6, 1.4] },
		marks: [],
	},
	corner: {
		shape: SMALL,
		pieces: [OWN],
		ghost: { cells: [[1, 1], [2, 1], [2, 2]], color: YOU, from: [-1.4, 0.6] },
		marks: [{ row: 2, col: 1, at: 'bottomLeft', kind: 'yes' }],
	},
	side: {
		shape: SMALL,
		pieces: [OWN],
		ghost: { cells: [[3, 1], [3, 2], [2, 2]], color: YOU, from: [-1.4, 0.6], rejected: true },
		marks: [{ row: 3, col: 1, at: 'bottom', kind: 'no' }],
	},
}

GAMEPLAY_BOARDS.connector = {
	shape: SMALL,
	pieces: [OWN],
	ghost: { cells: [[2, 1], [3, 1]], color: YOU, ability: 'connector', from: [-1.4, 0.6] },
	marks: [{ row: 3, col: 1, at: 'bottom', kind: 'yes' }],
}

GAMEPLAY_BOARDS.scout = {
	shape: SMALL,
	pieces: [OWN],
	ghost: { cells: [[0, 3], [1, 3], [1, 4]], color: YOU, ability: 'scout', from: [-1.4, 0.6] },
	marks: [],
}
