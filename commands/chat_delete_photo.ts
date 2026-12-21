import { randomUUID } from 'node:crypto'
import { BaseCommand, args, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import { findSentChatPhoto, removeChatPhoto } from '#modules/messaging/actions/delete_chat_photo'

/*
 * `node ace chat:delete-photo <photo ID>` (docs/11 §10.18, A-75; docs/06 §13.8 "Not sent, or
 * removed"; docs/04a §15.3 "Chat photos"; chat part C5, proposed): an operator removes one photo
 * that was sent in a chat, after somebody asked. No screen or API operation does, and it cannot be
 * undone. The ID is the one after `/photos/` in the picture's address, which the person who asks
 * copies from their own chat.
 *
 * It finds the photo first (sent, in a chat, not removed), says which shop's chat it is in and when
 * its message was written, which the operator compares with the request because the ID does not
 * show which picture it is, and asks to confirm; `--yes` skips the question. Then
 * `removeChatPhoto` removes it: one transaction that locks the conversation, then the photo's row,
 * releases its file, deletes the row and writes one `chat.photo_delete` audit row with the photo's
 * and the message's IDs and nothing personal (T-SEC-102); then the two copies and the upload are
 * deleted. The message stays, with its text and its other photos, and still counts the photos it
 * was sent with. From the commit on the photo opens for neither side, and from no browser's cache.
 *
 * With storage down the removal stands: the command says that the nightly clean-up deletes the
 * objects, and exits 0, since the photo is closed to everybody already. Exit 1, with nothing
 * written, for an ID that is not a sent photo (mistyped, never sent, removed before, a product
 * image's, or unknown) and for an answer of no. A prompt needs a terminal: without one, and without
 * `--yes`, the command exits 1 at once. No key, object path or address of the store is printed.
 * Verified by T-OPS-029 and T-SEC-102.
 */

export const CONFIRM_PROMPT = 'Remove this photo from its chat? It cannot be undone'

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/

export default class ChatDeletePhoto extends BaseCommand {
  static commandName = 'chat:delete-photo'
  static description =
    'Remove a sent photo from a chat (docs/11 §10.18): it opens for neither side, its message stays'
  static options: CommandOptions = { startApp: true }

  @args.string({ description: "The photo's ID, the one after /photos/ in its address" })
  declare photoId: string

  @flags.boolean({ description: 'Do not ask to confirm', alias: 'y' })
  declare yes?: boolean

  /*
   * Whether a prompt can be answered: on a terminal, or by a test that trapped it. Without one (a
   * release container, `ssh host cmd`, a pipe) and without `--yes` the command stops with a clear
   * message instead of hanging, as `platform:create-admin` does (docs/09 §9.1).
   */
  interactiveTerminal = process.stdin.isTTY === true

  async run() {
    const id = this.photoId.trim().toLowerCase()
    if (!UUID.test(id)) {
      this.logger.error('The argument is not a photo ID; nothing changed')
      this.exitCode = 1
      return
    }

    const photo = await findSentChatPhoto(id)
    if (!photo) {
      this.logger.error('No sent photo of a chat has this ID: nothing changed')
      this.exitCode = 1
      return
    }
    // The shop's name is typed by the shop, so it is quoted with its control characters escaped.
    this.logger.info(`Shop: ${JSON.stringify(photo.shopName)}`)
    this.logger.info(
      `The message that holds the photo was written at ${photo.messageAt.toISOString()}`
    )

    if (!this.yes) {
      if (!this.interactiveTerminal && !this.prompt.traps.prompts.has(CONFIRM_PROMPT)) {
        this.logger.error(`"${CONFIRM_PROMPT}" needs an interactive terminal; use --yes or a TTY`)
        this.exitCode = 1
        return
      }
      if (!(await this.prompt.confirm(CONFIRM_PROMPT))) {
        this.logger.error('Nothing changed')
        this.exitCode = 1
        return
      }
    }

    const runId = randomUUID()
    const removal = await removeChatPhoto(photo, runId)
    if (!removal) {
      this.logger.error(
        'The photo was removed meanwhile, or is no sent photo any more: nothing changed'
      )
      this.exitCode = 1
      return
    }
    this.logger.success(
      `photo ${removal.id} removed from message ${removal.messageId}: it opens for neither side now; run ${runId}`
    )
    if (removal.objectsDeleted) {
      this.logger.info('The stored copies are deleted')
    } else {
      this.logger.warning(
        'Storage did not answer, so the stored copies are not deleted yet. The photo is closed to ' +
          'both sides all the same: the nightly clean-up deletes the objects. Read its log line ' +
          'the next day, where `failed` must be 0 (docs/11 §10.18 step 4)'
      )
    }
  }
}
