// What the seed made (scripts/load/seed_app.spec.ts), read once and shared by all of k6's users.
import { SharedArray } from 'k6/data'

const part = (name, items) => new SharedArray(name, () => items(JSON.parse(open(__ENV.SEED_FILE))))

// The popular product comes first: its first variant has few units, and everybody wants it.
const hot = part('hot', (seed) => [seed.popular, ...seed.hot])
const pages = part('pages', (seed) => seed.pages)

const from = (items, first = 0) => items[first + Math.floor(Math.random() * (items.length - first))]

export const popular = () => hot[0]
// One of the other 49, whose variant has plenty of stock.
export const other = () => from(hot, 1)
// The page of a product: eight in ten are among the 50 people look at most.
export const productPath = () => (Math.random() < 0.8 ? from(hot).path : from(pages))
