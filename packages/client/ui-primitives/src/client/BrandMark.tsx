import type { IconProps } from './icons/props.ts'

/**
 * Cancer cell: a filled circle split along the 45-degree diagonal by the channel the beam punches
 * through it, with a concentric hollow nucleus. Drawn with the even-odd rule.
 */
const CELL_PATH = 'M7.080 8.494L17.306 18.720A7.3 7.3 0 0 1 7.080 8.494ZM10.496 11.910L13.890 15.304A2.6 2.6 0 0 1 10.496 11.910ZM8.494 7.080L18.720 17.306A7.3 7.3 0 0 0 8.494 7.080ZM11.910 10.496L15.304 13.890A2.6 2.6 0 0 0 11.910 10.496Z'

/** Parallel neutron rays: the core passes through the channel, the two flanking rays stop short of the cell. */
const RAYS_PATH = 'M1.533 2.205L19.282 19.953A0.475 0.475 0 0 1 19.953 19.282L2.205 1.533A0.475 0.475 0 0 1 1.533 2.205ZM0.243 4.344L4.556 8.657A0.400 0.400 0 0 1 5.122 8.092L0.808 3.778A0.400 0.400 0 0 1 0.243 4.344ZM3.778 0.808L8.092 5.122A0.400 0.400 0 0 1 8.657 4.556L4.344 0.243A0.400 0.400 0 0 1 3.778 0.808Z'

/**
 * Render the product mark: a neutron beam piercing a cancer cell, drawn in `currentColor` on a
 * 24-unit grid and mirror-symmetric about its diagonal.
 * @param props.size - width and height in px (default 24).
 * @param props.className - extra class for layout placement.
 * @returns the mark svg (aria-hidden; pair with the product name for accessibility).
 */
export function BrandMark({ size = 24, className }: IconProps) {
  return (
    <svg width={size} height={size} className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d={CELL_PATH} fill="currentColor" fillRule="evenodd" />
      <path d={RAYS_PATH} fill="currentColor" />
    </svg>
  )
}
