import { Check, X } from 'lucide-react'
import Tile from '../game/board/Tile'
import '../game/styles/board.css'

// Position of a cell's top-left corner on the board, in the board's own units.
const cellOffset = index => `calc(var(--board-pad) + var(--board-frame) + ${index} * (var(--board-cell-size) + var(--board-gap)))`

export function StepBoard({ board }) {
	const rows = board.shape.length
	const columns = board.shape[0].length
	const placed = new Map()
	for (const piece of board.pieces) {
		for (const [row, col] of piece.cells) placed.set(`${row},${col}`, piece)
	}
	const starts = new Map((board.start ?? []).map(start => [`${start.row},${start.col}`, start.color]))
	const ghost = board.ghost

	return (
		<div
			className="howToPlayBoard gameBoardSurface gameBoardGrid board"
			style={{ '--board-columns': columns, '--board-rows': rows }}
			aria-hidden="true"
		>
			{board.shape.flatMap((line, row) => [...line].map((cell, col) => {
				const piece = placed.get(`${row},${col}`)
				return (
					<Tile
						key={`${row},${col}`}
						color={piece?.color}
						ability={piece?.ability}
						occupied={Boolean(piece)}
						playable={cell === '#'}
						startColor={starts.get(`${row},${col}`)}
					/>
				)
			}))}
			{ghost && (
				<div
					className={`howToPlayGhost${ghost.rejected ? ' rejected' : ''}`}
					style={{ '--from-row': ghost.from[0], '--from-col': ghost.from[1] }}
				>
					{ghost.cells.map(([row, col]) => (
						<Tile
							key={`${row},${col}`}
							className="howToPlayGhostTile"
							color={ghost.color}
							ability={ghost.ability}
							style={{ left: cellOffset(col), top: cellOffset(row) }}
						/>
					))}
				</div>
			)}
			{board.marks.map(mark => (
				<span
					key={`${mark.row},${mark.col},${mark.at}`}
					className={`howToPlayMark ${mark.kind}`}
					data-at={mark.at}
					style={{ '--mark-row': mark.row, '--mark-col': mark.col }}
				>
					{mark.kind === 'yes' ? <Check /> : <X />}
				</span>
			))}
		</div>
	)
}

export function StepFigure({ board }) {
	return (
		<>
			<StepBoard board={board} />
			{board.legend && (
				<div className="howToPlayLegend">
					{board.legend.map(item => (
						<span key={item.ability}>
							<Tile color="var(--howto-you)" ability={item.ability} className="howToPlayLegendTile" />
							{item.label}
						</span>
					))}
				</div>
			)}
			{board.scores && (
				<div className="howToPlayScores">
					{board.scores.map(score => (
						<span key={score.color} className={score.leader ? 'leader' : ''} style={{ '--score-colour': score.color }}>
							<i />{score.score}
						</span>
					))}
				</div>
			)}
		</>
	)
}
