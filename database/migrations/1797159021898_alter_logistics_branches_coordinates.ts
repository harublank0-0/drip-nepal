import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Where a courier's branch is (docs/04a §9.12), from the courier's list: the
 * nearest branch to a customer's pin prices their delivery (05 §3.3). Public
 * reference data. Optional, so no default and no rewrite; the check is added
 * NOT VALID and validated by the next file (docs/09 §8.5).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE logistics_branches
        ADD COLUMN latitude double precision,
        ADD COLUMN longitude double precision,
        ADD CONSTRAINT logistics_branches_coordinates_check CHECK (
          (latitude IS NULL) = (longitude IS NULL)
          AND latitude BETWEEN -90 AND 90
          AND longitude BETWEEN -180 AND 180
        ) NOT VALID
    `)
  }

  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE logistics_branches DROP COLUMN latitude, DROP COLUMN longitude
    `)
  }
}
