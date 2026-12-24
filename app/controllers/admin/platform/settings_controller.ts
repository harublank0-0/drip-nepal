import type { HttpContext } from '@adonisjs/core/http'
import { listSettings } from '#modules/platform/setting_changes'
import { SETTINGS_PAGE_KEYS, settingsPageJson } from '#transformers/platform_setting_transformer'

/*
 * The settings page, `/admin/settings` (docs/08 §2.6, §3.1 "Settings"; page
 * requirement `platform.settings.manage`, docs/07 §4.5): the switches for
 * checkout, chat and the order texts, read uncached, so the page shows what is
 * stored. Never stored itself, as every signed-in page (docs/03 §12.5).
 */
export default class SettingsPageController {
  async index(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    return ctx.inertia.render('admin/settings', {
      settings: settingsPageJson(await listSettings(SETTINGS_PAGE_KEYS)),
    })
  }
}
