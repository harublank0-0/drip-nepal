import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * The vendor workspace's part V4b (docs/04a §11.10): the comments on a shop order, those for the
 * shop's team alone (`team`) and those the courier reads too (`courier`), the courier's own
 * answers among them. What keeps a note for the team from the courier is here as well as in the
 * code: `shop_order_comments_team_check` gives it nothing that belongs to a post, and
 * `shop_order_comments_guard` refuses any change of a comment but how its post went, so a note
 * never becomes a comment for the courier. `body` may only be cleared, by the redaction of
 * docs/04 §19.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      CREATE TABLE shop_order_comments (
        id uuid NOT NULL DEFAULT uuidv7(),
        shop_id uuid NOT NULL,
        shop_order_id uuid NOT NULL,
        shipment_id uuid,
        audience text NOT NULL,
        author_type text NOT NULL,
        author_user_id uuid,
        body text,
        posting_state text,
        post_attempted_at timestamptz,
        external_id text,
        written_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        CONSTRAINT shop_order_comments_pkey PRIMARY KEY (id),
        CONSTRAINT shop_order_comments_shop_order_fkey FOREIGN KEY (shop_order_id, shop_id)
          REFERENCES shop_orders (id, shop_id) ON DELETE RESTRICT,
        CONSTRAINT shop_order_comments_shipment_fkey FOREIGN KEY (shipment_id, shop_id)
          REFERENCES shipments (id, shop_id) ON DELETE RESTRICT,
        CONSTRAINT shop_order_comments_author_fkey FOREIGN KEY (author_user_id)
          REFERENCES users (id) ON DELETE RESTRICT,
        CONSTRAINT shop_order_comments_audience_check CHECK (audience IN ('team', 'courier')),
        CONSTRAINT shop_order_comments_author_type_check CHECK (author_type IN ('shop', 'courier')),
        CONSTRAINT shop_order_comments_posting_state_check
          CHECK (posting_state IS NULL OR posting_state IN ('pending', 'posted', 'unknown', 'failed')),
        CONSTRAINT shop_order_comments_body_check
          CHECK (body IS NULL OR char_length(body) BETWEEN 1 AND 2000),
        CONSTRAINT shop_order_comments_external_id_check
          CHECK (external_id IS NULL OR char_length(external_id) BETWEEN 1 AND 100),
        CONSTRAINT shop_order_comments_team_check CHECK (audience <> 'team' OR (
          author_type = 'shop' AND author_user_id IS NOT NULL AND posting_state IS NULL
          AND post_attempted_at IS NULL AND external_id IS NULL)),
        CONSTRAINT shop_order_comments_courier_check CHECK (audience <> 'courier' OR (
          shipment_id IS NOT NULL AND CASE WHEN posting_state IS NULL
            THEN author_user_id IS NULL AND external_id IS NOT NULL AND post_attempted_at IS NULL
            ELSE author_type = 'shop' AND author_user_id IS NOT NULL
              AND (external_id IS NULL OR posting_state = 'posted')
              AND (post_attempted_at IS NOT NULL OR posting_state IN ('pending', 'failed')) END))
      );
      CREATE UNIQUE INDEX shop_order_comments_external_key
        ON shop_order_comments (shipment_id, external_id) WHERE external_id IS NOT NULL;
      CREATE INDEX shop_order_comments_feed_idx
        ON shop_order_comments (shop_order_id, written_at, id);
      CREATE INDEX shop_order_comments_shipment_idx
        ON shop_order_comments (shipment_id) WHERE shipment_id IS NOT NULL;
      CREATE INDEX shop_order_comments_pending_idx
        ON shop_order_comments (written_at) WHERE posting_state = 'pending';
      CREATE OR REPLACE FUNCTION shop_order_comments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF ROW(NEW.id, NEW.shop_id, NEW.shop_order_id, NEW.shipment_id, NEW.audience, NEW.author_type,
               NEW.author_user_id, NEW.written_at, NEW.created_at)
             IS DISTINCT FROM ROW(OLD.id, OLD.shop_id, OLD.shop_order_id, OLD.shipment_id, OLD.audience,
                                  OLD.author_type, OLD.author_user_id, OLD.written_at, OLD.created_at)
           OR (NEW.body IS DISTINCT FROM OLD.body AND NEW.body IS NOT NULL)
           OR (OLD.external_id IS NOT NULL AND NEW.external_id IS DISTINCT FROM OLD.external_id)
           OR (NEW.posting_state IS DISTINCT FROM OLD.posting_state
               AND (OLD.posting_state = 'posted' OR NEW.posting_state = 'pending')) THEN
          RAISE EXCEPTION 'shop_order_comments: only how a post went may change' USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER shop_order_comments_guard BEFORE UPDATE ON shop_order_comments
        FOR EACH ROW EXECUTE FUNCTION shop_order_comments_guard()
    `)
  }

  async down() {
    this.schema.raw(String.raw`
      DROP TABLE IF EXISTS shop_order_comments;
      DROP FUNCTION IF EXISTS shop_order_comments_guard()
    `)
  }
}
