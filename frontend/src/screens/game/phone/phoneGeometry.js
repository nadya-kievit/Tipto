import { displayCells } from '../piece/piecePresentation.js'
import { isValidPlacement } from '../board/placementRules.js'
import { fitBoardGeometry } from '../board/boardGeometry.js'

export function playableBounds(board) {
 const cells = board.flatMap((row, r) => row.flatMap((cell, c) => cell.playable === false ? [] : [[r, c]]))
 if (!cells.length) return { row: 0, col: 0, rows: 1, cols: 1 }
 const row = Math.min(...cells.map(([r]) => r)), col = Math.min(...cells.map(([, c]) => c))
 return { row, col, rows: Math.max(...cells.map(([r]) => r)) - row + 1, cols: Math.max(...cells.map(([, c]) => c)) - col + 1 }
}

// Reserve the smallest tray first. Extra tray height never costs a board pixel.
export function phoneFit(width, height, bounds, bottomPadding, ratios, pixelRatio = 1) {
 const trayHeight = size => 2 * (5 * size + 12) + 2 + 4 + bottomPadding + 8
 const geometry = fitBoardGeometry(width - 12, height - 50 - 16 - trayHeight(11), bounds.rows, bounds.cols, ratios, pixelRatio)
 if (!geometry) return null
 const boardHeight = geometry.height
 let tray = 11
 while (tray < 16 && height - 50 - 16 - trayHeight(tray + 1) >= boardHeight) tray++
 return { ...geometry, tray }
}

export function phonePose(drag, stride, gap = 0) {
 const oriented = displayCells(drag.piece.cells, drag.piece.rotation, drag.piece.flipped)
 const width = (Math.max(...oriented.map(([, c]) => c)) + 1) * stride - gap
 const height = (Math.max(...oriented.map(([r]) => r)) + 1) * stride - gap
 const rawX = drag.sx + (drag.x - drag.sx) * 1.7
 const cx = Math.min(drag.rect.right - width / 2, Math.max(drag.rect.left + width / 2, rawX))
 const cy = Math.max(drag.rect.top + height / 2, drag.sy - 56 + (drag.y - drag.sy) * 1.7)
 return {
  left: cx - width / 2,
  rawLeft: rawX - width / 2,
  top: cy - height / 2,
  width,
  height,
  cx,
  cy,
  push: (rawX - cx) / 1.7
 }
}

export function phonePortalPose({ rawLeft, width }, { left, right }) {
 const maxLeft = right - width
 if (rawLeft <= left) return { left, contact: 'flip' }
 if (rawLeft >= maxLeft) return { left: maxLeft, contact: 'rot' }
 return { left: rawLeft, contact: null }
}

function* ring(row, col, radius) {
 for (let r = row - radius; r <= row + radius; r++) {
  if (r === row - radius || r === row + radius) {
   for (let c = col - radius; c <= col + radius; c++) yield [r, c]
  } else {
   yield [r, col - radius]
   yield [r, col + radius]
  }
 }
}

// The legal spot nearest the piece, anywhere on the board. A piece held over the
// board area always shows one if its current orientation fits anywhere; the board
// area runs down to `rect.reach` (the top of the tray), not just the grid itself.
// `cache` remembers which spots are legal, per orientation, for the length of a drag.
export function phoneTarget({ board, me, players, piece, bounds, rect, pose, stride, cache = new Map() }) {
 const reach = Math.max(rect.bottom, rect.reach ?? 0)
 if (pose.cx <= rect.left || pose.cx >= rect.right || pose.cy <= rect.top || pose.cy >= reach) return null
 const oriented = displayCells(piece.cells, piece.rotation, piece.flipped)
 const rows = Math.max(...oriented.map(([r]) => r)) + 1
 const cols = Math.max(...oriented.map(([, c]) => c)) + 1
 const maxRow = bounds.rows - rows
 const maxCol = bounds.cols - cols
 if (maxRow < 0 || maxCol < 0) return null
 // Where the piece's top-left cell sits, in cells from the top-left of the playable area.
 const row = (pose.top - rect.top) / stride
 const col = (pose.left - rect.left) / stride
 const startRow = Math.min(maxRow, Math.max(0, Math.round(row)))
 const startCol = Math.min(maxCol, Math.max(0, Math.round(col)))
 const isFirstMove = !me.pieces.some(p => p.placed)
 let best = null
 let bestDistance = Infinity
 for (let radius = 0; radius <= Math.max(maxRow, maxCol); radius++) {
  if (best && radius > Math.sqrt(bestDistance) + 1) break
  for (const [r, c] of ring(startRow, startCol, radius)) {
   if (r < 0 || c < 0 || r > maxRow || c > maxCol) continue
   const distance = (r - row) ** 2 + (c - col) ** 2
   if (distance >= bestDistance) continue
   const key = `${r},${c}:${piece.rotation || 0}:${!!piece.flipped}`
   if (!cache.has(key)) {
    const cells = oriented.map(([dr, dc]) => ({ row: bounds.row + r + dr, col: bounds.col + c + dc }))
    cache.set(key, isValidPlacement(board, cells, me, isFirstMove, players, piece.ability) ? cells : null)
   }
   const cells = cache.get(key)
   if (!cells) continue
   best = { key, cells }
   bestDistance = distance
  }
 }
 return best
}
