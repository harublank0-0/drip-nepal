/*
 * Whether PostgreSQL can store `text`: no NUL, which it refuses in `text` and `jsonb`, and no half
 * of a surrogate pair, which it refuses in `jsonb` (docs/06 §3.5). Read by the request body
 * middleware and by the courier adapters, whose answers and callbacks are other people's text.
 */
export const isStorable = (text: string) => text.isWellFormed() && !text.includes('\u0000')
