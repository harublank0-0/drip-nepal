import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Where a courier's branch is (docs/04a §9.12), from the courier's list: the
 * nearest branch to a customer's pin prices their delivery (05 §3.3). Public
 * reference data, in whole millionths of a degree: the schema keeps no
 * floating-point column (T-ARCH-014). Optional, so no default and no rewrite;
 * the check is added NOT VALID and validated by the next file (docs/09 §8.5).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE logistics_branches
        ADD COLUMN latitude_microdeg integer,
        ADD COLUMN longitude_microdeg integer,
        ADD CONSTRAINT logistics_branches_coordinates_check CHECK (
          (latitude_microdeg IS NULL) = (longitude_microdeg IS NULL)
          AND latitude_microdeg BETWEEN -90000000 AND 90000000
          AND longitude_microdeg BETWEEN -180000000 AND 180000000
        ) NOT VALID
    `)
  }

  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE logistics_branches DROP COLUMN latitude_microdeg, DROP COLUMN longitude_microdeg
    `)
  }
}
