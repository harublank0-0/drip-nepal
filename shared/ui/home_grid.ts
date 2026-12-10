/*
 * Which cards of the home page's new-arrivals grid show (docs/08 §6.2,
 * §10.4; T-UI-051). The grid has two columns on a phone, three from `sm` and
 * four from `lg`, and the page shows at most `HOME_ARRIVALS` (eight) cards:
 * eight fill two rows of four and four rows of two, but three columns would
 * leave a short row, so from the seventh card on a card is hidden by the CSS
 * while the grid has three columns. The hero's photo of the men's panel is
 * the page's LCP element, so no card is high priority; the grid sits below
 * the hero, so every card loads lazily.
 */
// The most cards the home page shows (the home controller reads it).
export const HOME_ARRIVALS = 8
export const HOME_CARDS_IN_THREE_COLUMNS = 6

export function homeCardPlacement(index: number) {
  return {
    hiddenInThreeColumns: index >= HOME_CARDS_IN_THREE_COLUMNS,
  }
}
