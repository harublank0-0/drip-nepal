import { BaseSeeder } from '@adonisjs/lucid/seeders'

/*
 * Every key of docs/04a §15.1 with its seeded default. A missing key is
 * inserted; an existing one is never touched, so a value an operator
 * changed survives every release (`ON CONFLICT (key) DO NOTHING`, docs/09
 * §8.8). `platform_settings_value_check` rejects an unknown key or an
 * out-of-range value, so a typo here fails the seed.
 *
 * Placeholders that open decisions own: `default_commission_rate_bp`
 * [Open OD-04], the COD limits [Assumption A-08; Open OD-18],
 * `single_operator_mode` [Assumption A-20; Open OD-14],
 * `platform_account_cod_enabled` (OD-58), `guest_orders_per_network_hour`
 * [Assumption A-60], `chat_enabled`, which stays off until the chat parts
 * ship (FR-SHOP-015), and `guest_chats_per_network_hour` (chat part C3) and
 * `chat_codes_per_network_hour` (chat part C6), and `chat_retention_months`
 * [Assumption A-78], `order_sms_enabled`, which stays off until the SMS
 * account is live, and `order_sms_per_day` [Assumption]. The legal
 * disclosures start empty and are filled by the platform admin before
 * launch (docs/09 §9.3 step 8).
 */
export const PLATFORM_SETTING_DEFAULTS: Record<string, unknown> = {
  checkout_enabled: true,
  maintenance_banner: '',
  default_commission_rate_bp: 1000,
  cod_max_order_value_minor: 2_000_000,
  cod_max_open_orders_per_customer: 3,
  cod_max_refusals: 2,
  cod_refusal_window_days: 90,
  vendor_acceptance_sla_hours: 48,
  return_window_days: 7,
  ledger_hold_days: 7,
  reservation_ttl_minutes: 30,
  max_shops_per_owner: 3,
  single_operator_mode: false,
  // OD-58 (re-decided 2026-11-22): live COD on platform-owned courier accounts stays off
  // until counsel, the accountant and NCM allow it; only a platform admin turns it on.
  platform_account_cod_enabled: false,
  // A-60 (R1-S): guest orders one client network may place in an hour (30 since 2026-12-25).
  guest_orders_per_network_hour: 30,
  // Chat (FR-SHOP-015) is off until its parts ship; afterwards the switch is an emergency off.
  chat_enabled: false,
  // Chat part C3: new guest chats one client network may start in an hour. A setting, so an admin
  // can raise it without a deploy: mobile carriers put many phones behind one address.
  guest_chats_per_network_hour: 5,
  // A-72 (chat part C6): email codes that guests of one client network may ask for in an hour, a
  // setting for the same reason.
  chat_codes_per_network_hour: 10,
  // A-78 (chat part C6): the months after its last message for which a chat is kept, 6 to 60.
  chat_retention_months: 12,
  // Order texts: off until the Nest SMS account is live, and a limit of texts a day over all
  // [Assumption].
  order_sms_enabled: false,
  order_sms_per_day: 300,
  platform_legal_disclosures: {
    platform_name: '',
    business_name: '',
    business_address: '',
    registering_authority: '',
    registration_number: '',
    registered_office_address: '',
    head_office_address: '',
    branches: [],
    special_licences: [],
    entity_type: '',
    pan_vat_number: '',
    contact_email: '',
    contact_phone: '',
    customer_service: { email: '', phone: '', hours: '' },
    grievance_officer: { name: '', email: '', phone: '', postal_address: '' },
    docscp_listing_number: '',
  },
}

export default class PlatformSettingsSeeder extends BaseSeeder {
  async run() {
    await this.client.transaction(async (trx) => {
      for (const [key, value] of Object.entries(PLATFORM_SETTING_DEFAULTS)) {
        await trx.rawQuery(
          'INSERT INTO platform_settings (key, value) VALUES (?, ?::jsonb) ON CONFLICT (key) DO NOTHING',
          [key, JSON.stringify(value)]
        )
      }
    })
  }
}
