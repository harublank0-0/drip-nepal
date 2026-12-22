// People who look around the shop (T-PERF-001): the storefront's pages, server-rendered. A person
// looks at up to five pages with the same session, then the next one comes.
import { productPath } from './shop.js'
import { pageAddress, pick, Visitor } from './visitor.js'

// The filters, the sorting and the later pages of docs/06 §13.3 that people reach from the menu.
const LISTINGS = [
  '/men/t-shirts?color=black&page=2',
  '/women/kurtas?apparel_size=m&sort=price_asc&page=2',
  '/women?color=olive&in_stock=true&page=3',
  '/men?price_min_minor=200000&price_max_minor=400000&page=2',
  '/c/hoodies-sweatshirts?apparel_size=l&page=4',
]
const SEARCHES = ['tee', 'linen shirt', 'hoodie', 'kurta', 'monsoon jacket']
const PAGES_PER_PERSON = 5

function choose() {
  const dice = Math.random()
  if (dice < 0.2) return ['home', '/']
  if (dice < 0.4) return ['men', '/men']
  if (dice < 0.6) return ['listing', pick(LISTINGS)]
  if (dice < 0.7) return ['search', `/search?q=${encodeURIComponent(pick(SEARCHES))}`]
  if (dice < 0.95) return ['product', productPath()]
  return ['cart', '/cart']
}

let person = null
let pagesLeft = 0

export function browse() {
  if (pagesLeft === 0) {
    person = new Visitor(pageAddress())
    pagesLeft = 1 + Math.floor(Math.random() * PAGES_PER_PERSON)
  }
  pagesLeft -= 1
  const [step, path] = choose()
  person.send('GET', path, step)
}
