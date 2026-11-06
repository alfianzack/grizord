/**
 * The Grid Agent mark: a 3x3 grid whose middle row is a terminal prompt.
 * Same shapes as desktop/build/icon.svg, minus the background tile, coloured
 * from the theme so it follows the chosen palette.
 */
export function Logo({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="96 96 320 320" aria-hidden="true">
      <g fill="var(--color-muted)">
        {[136, 376].flatMap((cy) => [136, 256, 376].map((cx) => (
          <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="22" />
        )))}
      </g>
      <g fill="none" stroke="var(--color-accent)" strokeWidth="36" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="118,196 194,256 118,316" />
        <line x1="250" y1="316" x2="394" y2="316" />
      </g>
    </svg>
  );
}
