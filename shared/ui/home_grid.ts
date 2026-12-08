/*
 * Which cards of the home page's new-arrivals grid load how (docs/08 §6.2,
 * §10.4; T-UI-051). The grid has two columns on a phone, three from `sm` and
 * four from `lg`, and the page shows at most `HOME_ARRIVALS` (eight) cards:
 * eight fill two rows of four and four rows of two, but three columns would
 * leave a short row, so from the seventh card on a card is hidden by the CSS
 * while the grid has three columns. The first card's photo is the page's LCP
 * element, so exactly one card is high priority; the first four load eagerly
 * (the first row on a phone is two, on a desktop four) and the rest lazily.
 */
// The most cards the home page shows (the home controller reads it).
export const HOME_ARRIVALS = 8
export const HOME_EAGER_CARDS = 4
export const HOME_CARDS_IN_THREE_COLUMNS = 6

export function homeCardPlacement(index: number) {
  return {
    eager: index < HOME_EAGER_CARDS,
    priority: index === 0,
    hiddenInThreeColumns: index >= HOME_CARDS_IN_THREE_COLUMNS,
  }
}
