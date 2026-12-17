// The screen's UI that the cursor logo slides underneath. Where the logo overlaps
// one of these, that part of it is cut away, following the element's outline
// (rounded corners included). Window edges cut it off by themselves.
export const CURSOR_COVERING_UI = [
	'.homeLogo', '.homeCard', '.homeError',
	'.appHeader', '.headerMenuPanel', '.howToPlayDialog', '.headerHelp.floating',
	'.lobbyPanel', '.lobbyFooter', '.lobbyLoading', '.lobbyError',
].join(', ')

const round = value => Math.round(value * 100) / 100

function roundedRectangle(x, y, width, height, radius) {
	const r = round(radius)
	const [x0, y0, x1, y1] = [round(x), round(y), round(x + width), round(y + height)]
	if (r <= 0) return `M${x0} ${y0}H${x1}V${y1}H${x0}Z`
	return `M${round(x0 + r)} ${y0}H${round(x1 - r)}A${r} ${r} 0 0 1 ${x1} ${round(y0 + r)}`
		+ `V${round(y1 - r)}A${r} ${r} 0 0 1 ${round(x1 - r)} ${y1}`
		+ `H${round(x0 + r)}A${r} ${r} 0 0 1 ${x0} ${round(y1 - r)}`
		+ `V${round(y0 + r)}A${r} ${r} 0 0 1 ${round(x0 + r)} ${y0}Z`
}

// CSS clip-path for a logo at (left, top) in the viewport, size width × height:
// the logo minus every covering UI element it overlaps, or 'none'.
export function cursorClipPath(left, top, width, height) {
	const holes = []
	for (const element of document.querySelectorAll(CURSOR_COVERING_UI)) {
		const rect = element.getBoundingClientRect()
		if (!rect.width || !rect.height) continue
		if (rect.right <= left || rect.left >= left + width || rect.bottom <= top || rect.top >= top + height) continue
		const radius = Math.min(parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0, rect.width / 2, rect.height / 2)
		holes.push(roundedRectangle(rect.left - left, rect.top - top, rect.width, rect.height, radius))
	}
	if (!holes.length) return 'none'
	return `path(evenodd, "M0 0H${round(width)}V${round(height)}H0Z ${holes.join(' ')}")`
}
