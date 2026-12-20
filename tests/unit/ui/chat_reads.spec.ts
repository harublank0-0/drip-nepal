import { test } from '@japa/runner'
import { createChatReads, staysOnPage } from '#shared/ui/chat_reads'

/*
 * T-UI-072 (docs/08 §2.2 "Chat on these pages", §2.7; docs/09 §13.12 rule 12; chat part C3): when a
 * page reads the shared `chat` prop again after a chat window, and which answer to that read is the
 * page's own. The read is made by `inertia/lib/read_chat.ts`; what only a browser can show (that a
 * cancelled answer leaves the page as it was) is a browser check.
 */

// A tracker whose reads are counted.
function tracker() {
  const made = { reads: 0 }
  const reads = createChatReads(() => {
    made.reads += 1
  })
  reads.start()
  return { reads, made }
}

test.group('T-UI-072 when the page reads chat again', () => {
  test('T-UI-072 a window in which the chats changed reads once when it closes, however many changes it told', ({
    assert,
  }) => {
    const { reads, made } = tracker()
    reads.opened()
    reads.changed()
    reads.changed()
    reads.changed()
    assert.equal(made.reads, 0, 'nothing is read while the window is open')
    reads.closed({ leaving: false })
    assert.equal(made.reads, 1)
    // A second close, such as the guard letting go after the button, has nothing owed.
    reads.closed({ leaving: false })
    assert.equal(made.reads, 1)
  })

  test('T-UI-072 a window in which nothing changed reads nothing, and the next window starts clean', ({
    assert,
  }) => {
    const { reads, made } = tracker()
    reads.opened()
    reads.closed({ leaving: false })
    assert.equal(made.reads, 0)
    reads.opened()
    reads.changed()
    reads.closed({ leaving: false })
    assert.equal(made.reads, 1)
    reads.opened()
    reads.closed({ leaving: false })
    assert.equal(made.reads, 1, 'a window after a read owes none')
  })

  test('T-UI-072 a change told after the window has closed, the answer to a request that outlived it, is read at once', ({
    assert,
  }) => {
    const { reads, made } = tracker()
    reads.opened()
    reads.closed({ leaving: false })
    // The send's answer arrives late: it has its own read, not one at a close that is past.
    reads.changed()
    assert.equal(made.reads, 1)
    reads.opened()
    reads.closed({ leaving: false })
    assert.equal(made.reads, 1)
  })

  test('T-UI-072 a change told to a window that is open again is read at its close, not at once', ({
    assert,
  }) => {
    const { reads, made } = tracker()
    reads.opened()
    reads.closed({ leaving: false })
    reads.opened()
    reads.changed()
    assert.equal(made.reads, 0)
    reads.closed({ leaving: false })
    assert.equal(made.reads, 1)
  })

  test('T-UI-072 a window that closes to follow a link reads nothing, and forgets what it owed', ({
    assert,
  }) => {
    const { reads, made } = tracker()
    reads.opened()
    reads.changed()
    reads.closed({ leaving: true })
    assert.equal(made.reads, 0)
    reads.opened()
    reads.closed({ leaving: false })
    assert.equal(made.reads, 0)
  })

  test('T-UI-072 a launcher that has left the page, or that has not arrived, reads nothing', ({
    assert,
  }) => {
    const made = { reads: 0 }
    const reads = createChatReads(() => {
      made.reads += 1
    })
    // Not started: a change before the page has it.
    reads.changed()
    assert.equal(made.reads, 0)
    reads.start()
    reads.opened()
    reads.changed()
    reads.stop()
    reads.closed({ leaving: false })
    reads.changed()
    assert.equal(made.reads, 0)
    // A launcher that mounts again (React's StrictMode does) starts clean.
    reads.start()
    reads.opened()
    reads.closed({ leaving: false })
    assert.equal(made.reads, 0)
    reads.changed()
    assert.equal(made.reads, 1)
  })

  test('T-UI-072 a read never makes a read: ten changes with the window closed make ten reads and end', ({
    assert,
  }) => {
    const { reads, made } = tracker()
    for (let change = 0; change < 10; change += 1) reads.changed()
    assert.equal(made.reads, 10)
  })
})

test.group('T-UI-072 which answer to the read is the page’s own', () => {
  test('T-UI-072 an answer with the page’s path is its own, whatever its query, hash or form', ({
    assert,
  }) => {
    assert.isTrue(staysOnPage('/checkout', '/checkout'))
    assert.isTrue(staysOnPage('/checkout', '/checkout?step=delivery'))
    assert.isTrue(staysOnPage('/track/DN-4K7Q2M9', '/track/DN-4K7Q2M9#timeline'))
    assert.isTrue(staysOnPage('/cart', 'https://shop.example/cart'))
    assert.isTrue(staysOnPage('/p/crew-tee-abc123', '/p/crew-tee-abc123?variant=1'))
    assert.isTrue(staysOnPage('/p/%E0%A4%95', '/p/%E0%A4%95?x=1'))
  })

  test('T-UI-072 an answer of another path is not: the sign-in page, the cart, the product’s new address', ({
    assert,
  }) => {
    // A session that has ended, from a page whose address a signed-in customer holds.
    assert.isFalse(staysOnPage('/checkout', '/login?return_to=%2Fcheckout'))
    assert.isFalse(staysOnPage('/account/orders/DN-4K7Q2M9', '/login?return_to=%2Faccount'))
    // Any other page's path, whatever sent the read there.
    assert.isFalse(staysOnPage('/checkout', '/cart'))
    // A product whose slug changed meanwhile.
    assert.isFalse(staysOnPage('/p/old-tee-abc123', '/p/new-tee-abc123'))
    assert.isFalse(staysOnPage('/track/DN-4K7Q2M9', '/track'))
    assert.isFalse(staysOnPage('/track', '/track/DN-4K7Q2M9'))
    // A path that merely starts with the page's.
    assert.isFalse(staysOnPage('/cart', '/cart/extra'))
    assert.isFalse(staysOnPage('/cart', ''))
  })
})
