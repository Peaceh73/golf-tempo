/** BlazePose landmark indices used by the swing analysis. */
export const LM = {
  nose: 0,
  lEar: 7,
  rEar: 8,
  lShoulder: 11,
  rShoulder: 12,
  lWrist: 15,
  rWrist: 16,
  lHip: 23,
  rHip: 24,
  lAnkle: 27,
  rAnkle: 28,
} as const

/** Landmark in video pixels plus visibility (0..1). */
export type Pt = [x: number, y: number, vis: number]

export interface PoseSample {
  /** Media time of the analysed frame, seconds. */
  t: number
  pts: Pt[] | null
}
