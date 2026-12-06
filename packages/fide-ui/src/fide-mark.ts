export const FIDE_MARK_SIZE = 110
// Leave room for antialiasing where the rounded ends meet the artwork bounds.
const VIEW_BOX_PADDING = 2
const viewBoxSize = FIDE_MARK_SIZE + 2 * VIEW_BOX_PADDING
export const FIDE_MARK_VIEW_BOX =
  `-${VIEW_BOX_PADDING} -${VIEW_BOX_PADDING} ${viewBoxSize} ${viewBoxSize}`
export const FIDE_MARK_RECTS = [
  { x: 0, y: 0, width: 26, height: 110, rx: 13 },
  { x: 42, y: 0, width: 68, height: 26, rx: 13 },
] as const
export const FIDE_MARK_DOT = { cx: 55, cy: 55, r: 13 } as const
export const FIDE_WORDMARK_ICON_SIZE = "1.125em"
