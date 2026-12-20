import spriteUrl from '../assets/swing-sprite.webp'
import { CELL_H, CELL_W, FRAMES } from '../lib/sprite'

/** One sprite cell (0-based `frame`), optionally crossfading into `next` by `blend`. */
export function SpriteFrame({ frame, next = frame, blend = 0 }: { frame: number; next?: number; blend?: number }) {
  const cell = (f: number, opacity: number) => (
    <svg width={CELL_W} height={CELL_H} viewBox={`${f * CELL_W} 0 ${CELL_W} ${CELL_H}`} opacity={opacity}>
      <image href={spriteUrl} width={CELL_W * FRAMES} height={CELL_H} />
    </svg>
  )
  return (
    <>
      {cell(frame, 1)}
      {blend > 0 && next !== frame && cell(next, blend)}
    </>
  )
}
