/*
 * A waiting line in front of work that takes the whole process: at most `places` callers are
 * inside at once, the next ones wait in the order they came, and one that has waited `waitMs` is
 * turned away. The storefront's catalog pages stand in one (docs/07 TM-24, `catalogLine`), so a
 * rush of visitors leaves the CPU and the database connections free for checkout and chat.
 *
 * `enter` answers the function that gives the place back, or `null` for a caller turned away. The
 * place goes straight to the caller who has waited longest: `inside` never passes `places`, and a
 * newcomer cannot slip in between. A second call of the same function gives nothing back.
 *
 * The line is this process's own, as the two things it guards are: a second `web` container has
 * its own CPU share and its own connections.
 */
export class WaitingLine {
  readonly #places: number
  readonly #waitMs: number
  #inside = 0
  readonly #waiting = new Set<() => void>()

  constructor(options: { places: number; waitMs: number }) {
    this.#places = options.places
    this.#waitMs = options.waitMs
  }

  get inside() {
    return this.#inside
  }

  get waiting() {
    return this.#waiting.size
  }

  async enter(): Promise<(() => void) | null> {
    if (this.#inside < this.#places) {
      this.#inside += 1
      return this.#place()
    }
    const admitted = await new Promise<boolean>((resolve) => {
      const admit = () => {
        clearTimeout(timer)
        resolve(true)
      }
      const timer = setTimeout(() => {
        this.#waiting.delete(admit)
        resolve(false)
      }, this.#waitMs)
      // A Set keeps the order of arrival, and removes from its middle at no cost.
      this.#waiting.add(admit)
    })
    return admitted ? this.#place() : null
  }

  #place() {
    let held = true
    return () => {
      if (!held) return
      held = false
      const [next] = this.#waiting
      if (!next) {
        this.#inside -= 1
        return
      }
      // Handed over: the count stays.
      this.#waiting.delete(next)
      next()
    }
  }
}
