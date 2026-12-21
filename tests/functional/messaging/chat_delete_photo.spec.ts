import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import type { Group } from '@japa/runner/core'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import ChatDeletePhoto, { CONFIRM_PROMPT } from '../../../commands/chat_delete_photo.js'
import { ProviderUnavailableError } from '#exceptions/provider_errors'
import { chatCopyKey, chatPhotoKeys } from '#modules/media/domain/media_keys'
import { cleanupAbandoned } from '#modules/media/jobs/cleanup_abandoned'
import { CHAT_PHOTO_SIZES } from '#modules/media/queries'
import { findSentChatPhoto, removeChatPhoto } from '#modules/messaging/actions/delete_chat_photo'
import { chatVisitor, guestChat } from '#tests/support/chat_guests'
import {
  etagOf,
  forgetViews,
  openPicture,
  photoMessage,
  sentPhoto,
  snapshot,
  unsentPhoto,
  viewedBy,
  type SentPhoto,
} from '#tests/support/chat_photo_views'
import { customer, forgetMade } from '#tests/support/checkout'
import { signIn } from '#tests/support/courier_http'
import { randomIPv4, type Guest } from '#tests/support/identity'
import { captureLogs, writtenAs } from '#tests/support/logs'
import { fakeObjectStorage, type MemoryObjectStorage } from '#tests/support/object_storage'
import { accountChat, insertUser } from '#tests/support/schema_rows'
import { createOwnerShop } from '#tests/support/shops'
import { readyAsset } from '#tests/support/storefront_products'

/*
 * `node ace chat:delete-photo <photo ID>` (docs/11 §10.18, A-75; docs/06 §13.8 "Not sent, or
 * removed"; docs/04a §14.10, §15.3 "Chat photos"; chat part C5, proposed), through the command
 * itself, with the in-memory object store, and the two sides' addresses asked over HTTP.
 *
 * - T-OPS-029: it names the shop and the time of the message and asks to confirm; `--yes` skips the
 *   question, and "no" (or no terminal to ask on) changes nothing. One photo of a message of two:
 *   its `conversation_photos` row and its objects are gone, its address is 404 for both sides,
 *   exact and with its `ETag`, the message keeps its text and `photo_count` 2, the other photo opens
 *   and keeps its row, its media row and its copies, and one `chat.photo_delete` row holds the
 *   photo's and the message's IDs. With storage down the photo opens no more all the same, the
 *   command says that the nightly clean-up deletes the objects and exits 0, and that run does. A
 *   photo that is not sent, one removed before, a product image, an unknown ID and a word that is no
 *   ID are refused with exit code 1 and nothing written, also the objects.
 * - T-SEC-102: the audit row's `changes` is `{"source": "host_command", "message_id": "<id>"}` and
 *   nothing of the chat's fixture personal values (a guest's name, email and a phone number in the
 *   message) reaches the row, the command's output or the log; no key or storage address does either.
 *
 * Each test runs in the functional suite's global transaction, so the command's transactions are
 * rolled back afterwards; the limiter keys the views made are deleted (`forgetViews`, docs/10 §3.3).
 */

type World = { storage: MemoryObjectStorage }

function useWorld(group: Group): World {
  const world = {} as World
  group.each.setup(() => {
    const made = fakeObjectStorage()
    world.storage = made.fake
    return () => made.restore()
  })
  group.each.teardown(async () => {
    await forgetMade()
    await forgetViews()
  })
  return world
}

async function run(argv: string[], answers?: (command: ChatDeletePhoto) => void) {
  const ace = await app.container.make('ace')
  ace.ui.switchMode('raw')
  const command = await ace.create(ChatDeletePhoto, argv)
  // As in a release container: only prompts a test answers can be asked.
  command.interactiveTerminal = false
  answers?.(command)
  await command.exec()
  return command
}

const logsOf = (command: ChatDeletePhoto) => command.logger.getLogs().map((log) => log.message)

// A shop with a customer's chat, a message of two photos, and a client of each side.
async function scene(world: World) {
  const shop = await createOwnerShop()
  const { user, client } = await customer()
  const chat = await accountChat(shop.shopId, user.id)
  const target = { id: chat.id, shopId: shop.shopId }
  const messageId = await photoMessage(target, 'customer', 2)
  const first = await sentPhoto(world.storage, target, 'customer', { messageId, position: 1 })
  const second = await sentPhoto(world.storage, target, 'customer', { messageId, position: 2 })
  const owner: Guest = { browser: await signIn(shop.ownerId), ip: randomIPv4() }
  viewedBy(user.id)
  viewedBy(shop.ownerId)
  return { shop, user, client, owner, target, messageId, first, second }
}

type Scene = Awaited<ReturnType<typeof scene>>

const customerPath = (s: Scene, photo: SentPhoto, size: string) =>
  `/api/v1/conversations/${s.target.id}/photos/${photo.id}/${size}`
const shopPath = (s: Scene, photo: SentPhoto, size: string) =>
  `/api/v1/seller/shops/${s.shop.slug}/conversations/${s.target.id}/photos/${photo.id}/${size}`

// The photo opens for both sides, both sizes, with its own bytes.
async function assertOpens(assert: Assert, s: Scene, photo: SentPhoto, label: string) {
  for (const size of CHAT_PHOTO_SIZES) {
    for (const [side, client, path] of [
      ['customer', s.client, customerPath(s, photo, size)],
      ['shop', s.owner, shopPath(s, photo, size)],
    ] as const) {
      const opened = await openPicture(client, path)
      assert.equal(opened.status, 200, `${label}: ${side}, ${size}`)
      assert.isTrue(opened.body.equals(photo.bytes[size]), `${label}: ${side}, ${size}: the bytes`)
    }
  }
}

// The photo is 404 for both sides, both sizes, exact and with its tag: never a 304.
async function assertGone(assert: Assert, s: Scene, photo: SentPhoto, label: string) {
  for (const size of CHAT_PHOTO_SIZES) {
    for (const [side, client, path] of [
      ['customer', s.client, customerPath(s, photo, size)],
      ['shop', s.owner, shopPath(s, photo, size)],
    ] as const) {
      for (const etag of [undefined, etagOf(photo.id, size)]) {
        const viewed = await openPicture(client, path, { etag })
        const how = `${label}: ${side}, ${size}, ${etag ? 'with the tag' : 'exact'}`
        assert.equal(viewed.status, 404, how)
        assert.equal(viewed.headers.get('content-type'), 'application/problem+json; charset=utf-8')
        assert.isNull(viewed.headers.get('etag'), how)
      }
    }
  }
}

const rowOf = (table: string, key: string, id: string) =>
  db.from(table).where(key, id).firstOrFail()

// One member of a row, read where the test needs it (lint: no member access on an await expression).
async function statusOfAsset(id: string) {
  const row = await rowOf('media_assets', 'id', id)
  return row.status as string
}
async function messageOfPhoto(id: string) {
  const row = await rowOf('conversation_photos', 'media_asset_id', id)
  return row.message_id as string | null
}
async function photoCountOf(id: string) {
  const row = await rowOf('conversation_messages', 'id', id)
  return row.photo_count as number
}

// Every object a photo may have is in the store, or none is.
function objectsOf(world: World, photo: SentPhoto) {
  return chatPhotoKeys(photo.shopId, photo.id).filter((key) => world.storage.has('private', key))
}

const COPIES = (photo: SentPhoto) =>
  CHAT_PHOTO_SIZES.map((size) => chatCopyKey(photo.shopId, photo.id, size)).sort()

test.group('T-OPS-029 chat:delete-photo', (group) => {
  const world = useWorld(group)

  test('T-OPS-029 one photo of a message of two: its row and objects are gone, its address is 404 for both sides, the message and the other photo are as they were, and one audit row holds the IDs', async ({
    assert,
  }) => {
    const s = await scene(world)
    await assertOpens(assert, s, s.first, 'before: the first')
    await assertOpens(assert, s, s.second, 'before: the second')
    const message = await rowOf('conversation_messages', 'id', s.messageId)
    const otherRow = await rowOf('conversation_photos', 'media_asset_id', s.second.id)
    const otherAsset = await rowOf('media_assets', 'id', s.second.id)
    const audits = await db.from('audit_logs').count('* as n')

    const command = await run([s.first.id, '--yes'])

    command.assertSucceeded()
    assert.isNull(await db.from('conversation_photos').where('media_asset_id', s.first.id).first())
    assert.deepEqual(await rowOf('conversation_photos', 'media_asset_id', s.second.id), otherRow)
    assert.deepEqual(await rowOf('media_assets', 'id', s.second.id), otherAsset, 'the other asset')
    assert.deepEqual(await rowOf('conversation_messages', 'id', s.messageId), message)
    assert.equal(message.photo_count, 2, 'the message still counts the photos it was sent with')
    assert.isNotNull(message.body, 'and keeps its text')
    const asset = await rowOf('media_assets', 'id', s.first.id)
    assert.equal(asset.status, 'deleted')
    assert.isNotNull(asset.delete_after)

    // Its objects: every key it could have is deleted; the other photo's copies are in the store.
    assert.deepEqual(objectsOf(world, s.first), [])
    assert.sameMembers(
      world.storage.deleted,
      chatPhotoKeys(s.first.shopId, s.first.id).map((key) => `private/${key}`)
    )
    assert.deepEqual(objectsOf(world, s.second).sort(), COPIES(s.second))

    // Its address answers 404 for both sides, with and without its tag, and the other still opens.
    await assertGone(assert, s, s.first, 'removed')
    await assertOpens(assert, s, s.second, 'after: the other')

    // One audit row, by the system, for this photo and this message, with IDs only.
    const after = await db.from('audit_logs').count('* as n')
    assert.equal(Number(after[0].n), Number(audits[0].n) + 1, 'exactly one row')
    const row = await db.from('audit_logs').where('action', 'chat.photo_delete').firstOrFail()
    assert.deepInclude(row, {
      actor_type: 'system',
      actor_user_id: null,
      actor_role: null,
      subject_type: 'media_asset',
      subject_id: s.first.id,
      shop_id: s.first.shopId,
      ip_hash: null,
      reason: null,
    })
    assert.deepEqual(row.changes, { source: 'host_command', message_id: s.messageId })

    // The output names the shop and the time of the message, and the run that the row carries.
    const lines = logsOf(command)
    assert.isTrue(lines.some((line) => line.includes(JSON.stringify(s.shop.name))))
    assert.isTrue(lines.some((line) => line.includes((message.created_at as Date).toISOString())))
    const ran = lines.join('\n').match(/run ([0-9a-f-]{36})/)
    assert.isNotNull(ran)
    assert.equal(row.request_id, ran?.[1])
    assert.include(lines.join('\n'), 'stored copies are deleted')
  })

  test('T-OPS-029 it asks to confirm: yes removes the photo, no changes nothing, and with no terminal and no --yes it refuses at once', async ({
    assert,
  }) => {
    const s = await scene(world)
    const before = await snapshot()

    const declined = await run([s.first.id], (command) => {
      command.prompt.trap(CONFIRM_PROMPT).reject()
    })
    declined.assertExitCode(1)
    assert.deepEqual(await snapshot(), before, 'no: nothing was written')
    assert.lengthOf(world.storage.deleted, 0, 'no: nothing was deleted')
    assert.include(
      logsOf(declined).join('\n'),
      JSON.stringify(s.shop.name),
      'it named the shop first'
    )

    const noTerminal = await run([s.first.id])
    noTerminal.assertExitCode(1)
    assert.include(logsOf(noTerminal).join('\n'), 'interactive terminal')
    assert.deepEqual(await snapshot(), before, 'no terminal: nothing was written')
    assert.lengthOf(world.storage.deleted, 0)
    await assertOpens(assert, s, s.first, 'still open')

    const accepted = await run([s.first.id], (command) => {
      command.prompt.trap(CONFIRM_PROMPT).accept()
    })
    accepted.assertSucceeded()
    assert.isNull(await db.from('conversation_photos').where('media_asset_id', s.first.id).first())
    await assertGone(assert, s, s.first, 'after yes')
  })

  test('T-OPS-029 with storage down the photo opens no more all the same, the command says that the nightly clean-up deletes the objects and exits 0, and that run does', async ({
    assert,
  }) => {
    const s = await scene(world)
    world.storage.failNextOn('delete', new ProviderUnavailableError('s3', 'delete'))

    const lines = await captureLogs(async () => {
      const command = await run([s.first.id, '--yes'])
      command.assertSucceeded()
      const said = logsOf(command).join('\n')
      assert.include(said, 'nightly clean-up deletes the objects')
      assert.notInclude(said, 'stored copies are deleted')
    })

    // The row is gone, the photo is closed to both sides, and the objects wait in the store.
    assert.isNull(await db.from('conversation_photos').where('media_asset_id', s.first.id).first())
    await assertGone(assert, s, s.first, 'storage down')
    await assertOpens(assert, s, s.second, 'the other')
    assert.deepEqual(
      objectsOf(world, s.first).sort(),
      COPIES(s.first),
      'the copies are still there'
    )
    const waiting = await rowOf('media_assets', 'id', s.first.id)
    assert.equal(waiting.status, 'ready', 'the clean-up has not marked it')
    assert.isNotNull(waiting.delete_after)
    const audit = await db.from('audit_logs').where('action', 'chat.photo_delete')
    assert.lengthOf(audit, 1, 'the row is written all the same')

    // The failure is in the log by its class, and no key or address reaches a line.
    const text = writtenAs(lines)
    assert.include(text, 'chat.photo_objects_not_deleted')
    assert.include(text, 'ProviderUnavailableError')
    for (const needle of [`chat/${s.first.shopId}`, 'chat-uploads', 'storage.test']) {
      assert.notInclude(text, needle)
    }

    // The nightly run deletes them, once the store answers.
    assert.deepEqual(await cleanupAbandoned('nightly'), { deleted: 1 })
    assert.deepEqual(objectsOf(world, s.first), [])
    assert.equal(await statusOfAsset(s.first.id), 'deleted')
    await assertOpens(assert, s, s.second, 'the other, after the nightly run')
  })

  test('T-OPS-029 a photo that is not sent, one removed before, a product image, an unknown ID and a word that is no ID are refused with exit code 1 and nothing written', async ({
    assert,
  }) => {
    const s = await scene(world)
    const unsent = await unsentPhoto(world.storage, s.target, 'customer')
    const product = await readyAsset(s.shop.shopId, await insertUser(), 800)
    const gone = await run([s.first.id, '--yes'])
    gone.assertSucceeded()
    const before = await snapshot()
    const deletedBefore = world.storage.deleted.length
    const objectsBefore = [...world.storage.objects.keys()].sort()

    for (const [label, id] of [
      ['a photo that is not sent', unsent.id],
      ['one removed before', s.first.id],
      ['a product image', product],
      ['an unknown ID', randomUUID()],
      ['an ID in capitals that is unknown', randomUUID().toUpperCase()],
      ['a word', 'not-a-photo'],
      ['an address', `/photos/${s.second.id}/full`],
    ] as const) {
      // `--yes` is sent so that no prompt could hide a refusal that comes late.
      const command = await run([id, '--yes'])
      command.assertExitCode(1)
      assert.deepEqual(await snapshot(), before, `${label}: nothing was written`)
      assert.lengthOf(world.storage.deleted, deletedBefore, `${label}: nothing was deleted`)
      assert.deepEqual([...world.storage.objects.keys()].sort(), objectsBefore, label)
    }
    assert.lengthOf(await db.from('audit_logs').where('action', 'chat.photo_delete'), 1)
    // The sent photo that was not named is untouched, and the unsent one is still unsent.
    await assertOpens(assert, s, s.second, 'the other')
    assert.isNull(await messageOfPhoto(unsent.id), 'the unsent photo is still unsent')
  })

  test('T-OPS-029 a photo removed between the lookup and the removal is refused with nothing written, and the other photo of its message is a removal of its own', async ({
    assert,
  }) => {
    const s = await scene(world)
    const found = await findSentChatPhoto(s.first.id)
    if (!found) throw new Error('the photo is sent, so the lookup finds it')
    assert.deepInclude(found, {
      id: s.first.id,
      shopId: s.first.shopId,
      conversationId: s.target.id,
      messageId: s.messageId,
      shopName: s.shop.name,
    })
    assert.isNull(await findSentChatPhoto(randomUUID()))

    await db.from('conversation_photos').where('media_asset_id', s.first.id).delete()
    const before = await snapshot()
    assert.isNull(await removeChatPhoto(found, randomUUID()), 'another run removed it first')
    assert.deepEqual(await snapshot(), before)
    assert.lengthOf(world.storage.deleted, 0)

    // Two photos of a message are two removals: the second is asked for by its own ID.
    const next = await run([s.second.id, '--yes'])
    next.assertSucceeded()
    assert.isNull(await db.from('conversation_photos').where('media_asset_id', s.second.id).first())
    assert.equal(await photoCountOf(s.messageId), 2)
  })

  test('T-OPS-029 the command takes one ID and the flag --yes, and names no store key or address in its output', async ({
    assert,
  }) => {
    assert.deepEqual(
      ChatDeletePhoto.flags.map((flag) => flag.flagName),
      ['yes']
    )
    assert.lengthOf(ChatDeletePhoto.args, 1)
    assert.equal(ChatDeletePhoto.commandName, 'chat:delete-photo')

    const s = await scene(world)
    const command = await run([s.first.id, '--yes'])
    command.assertSucceeded()
    const said = logsOf(command).join('\n')
    for (const needle of [`chat/${s.first.shopId}`, 'chat-uploads', 'storage.test', 'private/']) {
      assert.notInclude(said, needle)
    }
  })
})

test.group('T-SEC-102 chat.photo_delete holds IDs and nothing personal', (group) => {
  const world = useWorld(group)

  test('T-SEC-102 a guest’s name, email and the text of the message reach neither the audit row, the output nor the log', async ({
    assert,
  }) => {
    const NAME = 'Fixture Guestname Shrestha'
    const EMAIL = 'fixture.person@example.com'
    const PHONE = '9801234567'
    const shop = await createOwnerShop()
    const starter = await chatVisitor()
    const chat = await guestChat(shop.shopId, {
      started_visitor_id: starter.id,
      guest_name: NAME,
      guest_email: EMAIL,
    })
    const target = { id: chat.id, shopId: shop.shopId }
    const messageId = await photoMessage(target, 'customer', 1)
    await db
      .from('conversation_messages')
      .where('id', messageId)
      .update({ body: `Please call me on ${PHONE}, ${NAME}` })
    const photo = await sentPhoto(world.storage, target, 'customer', { messageId, position: 1 })

    let said = ''
    const lines = await captureLogs(async () => {
      const command = await run([photo.id, '--yes'])
      command.assertSucceeded()
      said = logsOf(command).join('\n')
    })

    const audits = await db.from('audit_logs').where('action', 'chat.photo_delete')
    assert.lengthOf(audits, 1)
    const stored = JSON.stringify(audits[0])
    assert.deepEqual(audits[0].changes, { source: 'host_command', message_id: messageId })
    for (const value of [NAME, EMAIL, PHONE, 'Please call me', 'Shrestha']) {
      assert.notInclude(stored, value, `the audit row: ${value}`)
      assert.notInclude(said, value, `the output: ${value}`)
      assert.notInclude(writtenAs(lines), value, `the log: ${value}`)
    }
    for (const needle of [`chat/${photo.shopId}`, 'chat-uploads', 'storage.test']) {
      assert.notInclude(stored, needle)
      assert.notInclude(said, needle)
    }
    // The audit row names the photo and the shop by ID.
    assert.equal(audits[0].subject_id, photo.id)
    assert.equal(audits[0].shop_id, shop.shopId)
  })
})
