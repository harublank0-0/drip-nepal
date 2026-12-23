/*
 * What someone typed while their save was on its way (docs/08 §7.1 "One submit in flight";
 * T-UI-086). A form that restarts from the saved record would lose it under the word "Saved", so
 * the form restarts and these members keep what the form holds now, still to be saved. Members
 * are compared whole: a list changed in one place is a changed member. Values are plain data.
 */
export function typedSince<Values extends object>(sent: Values, now: Values): (keyof Values)[] {
  const same = (key: keyof Values) => JSON.stringify(sent[key]) === JSON.stringify(now[key])
  return (Object.keys(now) as (keyof Values)[]).filter((key) => !same(key))
}
