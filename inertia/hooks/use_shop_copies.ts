import { useState } from 'react'
import { afterStoreSave, newest } from '@shared/ui/store_setup'

/*
 * The settings page's shop, as each of its two parts may build on it (`shared/ui/store_setup.ts`).
 * The form's copy moves only when the form says so, or when the store section saves on the form's
 * own version: it never steps past a change it has not shown. The section takes the newest shop
 * known, from the page's prop, the form or its own saves.
 */
export function useShopCopies<T extends { version: number }>(shop: T) {
  const [formShop, setFormShop] = useState(shop)
  const [stored, setStored] = useState(shop)
  return {
    formShop,
    storeShop: newest(newest(shop, formShop), stored),
    onFormShop: setFormShop,
    onStoreSaved(from: number, saved: T) {
      setStored(saved)
      setFormShop((known) => afterStoreSave(known, from, saved))
    },
    // The shop a 412 answered: the section shows it, and the form finds out with its own save.
    onStoreFound: setStored,
  }
}
