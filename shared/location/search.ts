/** A place found by name (docs/06 §13.2 `searchPlaces`), and where it is. */
export type Place = { name: string; context: string; latitude: number; longitude: number }

/** The shortest and longest words worth searching for. */
export const PLACE_QUERY = { min: 3, max: 100 } as const
