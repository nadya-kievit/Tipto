import { useEffect, useRef, useState } from 'react'
import { Copy } from 'lucide-react'
import { BOARDS } from '../lobby/BoardPreview'
import TimerDial from '../lobby/TimerDial'
import Tile from '../game/board/Tile'
import '../game/styles/board.css'
import { StepFigure } from './StepFigure'
import { GAMEPLAY_BOARDS } from './howToPlaySteps'

// Page 1 of "How to play": everything in one scrollable page, in the order a
// new player needs it. PLACEHOLDER COPY: the rules are real, the wording is a draft.

function Section({ title, children }) {
	return (
		<section className="rulesSection">
			<h3>{title}</h3>
			{children}
		</section>
	)
}

function Figure({ board, caption }) {
	return (
		<figure className="rulesFigure">
			<div className="rulesFigureFrame"><StepFigure board={board} /></div>
			{caption && <figcaption>{caption}</figcaption>}
		</figure>
	)
}

const RULES = [
	{ board: GAMEPLAY_BOARDS.start, text: <>Your first piece must cover your start square.</> },
	{ board: GAMEPLAY_BOARDS.corner, text: <>You must place a piece touching one of your own pieces at a corner.</> },
	{ board: GAMEPLAY_BOARDS.side, text: <>Your pieces may not share a side.</> },
	{ board: GAMEPLAY_BOARDS.connector, special: 'Connector', text: 'The connector may touch your pieces on the side.' },
	{ board: GAMEPLAY_BOARDS.scout, special: 'Scout', text: 'The scout does not have to touch your pieces.' },
]

// The rules as a fan of cards: the open one in full, the rest peeking out as
// slivers of their own content on either side. Every card keeps its place, so only the
// stacking changes and the slivers never move under the pointer. The card you
// reach stays open when the mouse leaves; any card can be opened directly.
function RuleDeck() {
	const [active, setActive] = useState(0)
	const hoverTimer = useRef(null)
	const swipe = useRef(null)
	const count = RULES.length

	const show = index => {
		clearTimeout(hoverTimer.current)
		const next = Math.max(0, Math.min(count - 1, index))
		setActive(next)
	}

	return (
		<div
			className="ruleDeck"
			style={{ '--n': count }}
			tabIndex={0}
			role="group"
			aria-roledescription="carousel"
			aria-label="Gameplay rules"
			onKeyDown={event => {
				if (event.key === 'ArrowRight') { event.preventDefault(); show(active + 1) }
				else if (event.key === 'ArrowLeft') { event.preventDefault(); show(active - 1) }
			}}
			onPointerDown={event => { swipe.current = event.clientX }}
			onPointerUp={event => {
				if (swipe.current === null) return
				const moved = event.clientX - swipe.current
				swipe.current = null
				if (Math.abs(moved) > 40) show(active + (moved < 0 ? 1 : -1))
			}}
		>
			{RULES.map((rule, index) => {
				const state = index === active ? 'active' : index < active ? 'before' : 'after'
				return (
					<div
						key={index}
						className="ruleCard"
						data-state={state}
						style={{ '--i': index, '--z': state === 'active' ? 20 : state === 'before' ? index + 1 : 10 - index }}
						aria-label={`Rule ${index + 1} of ${count}`}
						onClick={() => show(index)}
						onPointerEnter={event => {
							if (event.pointerType !== 'mouse' || state === 'active') return
							clearTimeout(hoverTimer.current)
							hoverTimer.current = setTimeout(() => show(index), 70)
						}}
						onPointerLeave={() => clearTimeout(hoverTimer.current)}
					>
						<div className="rulesRule ruleCardBody" aria-hidden={state !== 'active'} aria-live={state === 'active' ? 'polite' : undefined}>
							<div key={state === 'active' ? 'on' : 'off'}><Figure board={rule.board} /></div>
							<div className="ruleCopy">
								{rule.special && <h4><span>Special Piece:</span> {rule.special}</h4>}
								<p>{rule.text}</p>
							</div>
						</div>
					</div>
				)
			})}
		</div>
	)
}

// One small L piece doing the action, looped. On a computer a click or the real keys replay it.
function ControlPiece({ action }) {
	return (
		<span className={`ctStage ct-${action}`} aria-hidden="true">
			<span className="ctPiece gameBoardPiece">
				{[[1, 1], [2, 1], [3, 1], [3, 2]].map(([row, col]) => (
					<Tile key={`${row},${col}`} color="var(--howto-you)" style={{ gridRow: row, gridColumn: col }} />
				))}
			</span>
		</span>
	)
}

const DESKTOP_CONTROLS = [
	{ id: 'rotate', name: 'Rotate', keys: [{ label: 'Scroll' }, { or: true }, { label: '←' }, { label: '→' }] },
	{ id: 'flip', name: 'Flip', keys: [{ label: 'Right click' }, { or: true }, { label: '↑' }, { label: '↓' }] },
]

const PHONE_CONTROLS = [
	{ id: 'rotateEdge', name: 'Rotate', keys: [{ label: 'Hold the piece against the portal on the right side.', plain: true }] },
	{ id: 'flipEdge', name: 'Flip', keys: [{ label: 'Hold the piece against the portal on the left side.', plain: true }] },
]

function ControlGrid() {
	const controls = phoneDevice ? PHONE_CONTROLS : DESKTOP_CONTROLS
	const [plays, setPlays] = useState({})
	const replay = id => setPlays(current => ({ ...current, [id]: (current[id] || 0) + 1 }))

	// The real keys replay their tile too .
	useEffect(() => {
		if (phoneDevice) return undefined
		const onKey = event => {
			if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') replay('rotate')
			if (event.key === 'ArrowUp' || event.key === 'ArrowDown') replay('flip')
		}
		window.addEventListener('keydown', onKey)
		return () => window.removeEventListener('keydown', onKey)
	}, [])

	// On a phone the tiles only show the motion: plain boxes, nothing to tap.
	const Tag = phoneDevice ? 'div' : 'button'

	return (
		<div className="ctGrid">
			{controls.map(control => (
				<Tag
					key={control.id}
					className="ctTile"
					aria-label={`${control.name}: ${control.keys.map(key => key.or ? 'or' : key.label).join(' ')}`}
					{...(phoneDevice ? { role: 'group' } : { type: 'button', onClick: () => replay(control.id) })}
				>
					<span key={plays[control.id] || 0} className="ctStageWrap"><ControlPiece action={control.id} /></span>
					<span className="ctText">
						<b>{control.name}</b>
						<span className="ctKeys">
							{control.keys.map((key, index) => key.or
								? <span key={index} className="ctOr">or</span>
								: key.plain
									? <span key={index} className="ctPlain">{key.label}</span>
									: <kbd key={index}>{key.label}</kbd>)}
						</span>
					</span>
				</Tag>
			))}
		</div>
	)
}

// Controls differ by device: touch screens drag pieces, computers use mouse and keys.
const phoneDevice = typeof window !== 'undefined' && Boolean(window.matchMedia?.('(hover: none)').matches)

export default function RulesPage() {
	return (
		<div className="rulesPage">
			<Section title="Objective">
				<p>Place the most blocks on the board to win!</p>
			</Section>

			<Section title="Gameplay">
				<p>Each player places one piece on their turn. The game ends when all players run out of spots to place their pieces.</p>
				<RuleDeck />
			</Section>

			<Section title="Controls">
				<ControlGrid />
			</Section>

			<Section title="Lobby Settings">
				<p>
					Tipto supports 2-6 players. Invite your friends by sending them the{' '}
					<span className="rulesChip"><Copy aria-hidden="true" />Copy invite link</span>;
					fill seats with bots by clicking <span className="rulesChip">+ Add bot</span>.
				</p>
				<p>
					Select which type of board you want to play on.{' '}
					<span className="rulesBoardIcons" aria-hidden="true">
						{BOARDS.map(board => (
							<span className="lobbyBoardPreview" key={board.id}>
								{board.shape.flatMap((row, r) => [...row].map((cell, c) => (
									<i key={`${r}-${c}`} className={cell === '#' ? 'playable' : ''} />
								)))}
							</span>
						))}
					</span>
				</p>
				<p>
					Choose how long each player has to place a piece with the turn timer.{' '}
					<span className="rulesDial" aria-hidden="true">
						<TimerDial value={60} readOnly onChange={() => {}} />
					</span>
					{' '}Or toggle{' '}
					<span className="lobbyNoLimit rulesChip rulesChipToggle"><span>No limit</span><i><b /></i></span>{' '}
					to play without a timer.
				</p>
			</Section>
		</div>
	)
}
