import { z } from "zod";

/**
 * Database identifier.
 *
 * Deliberately NOT `z.string().cuid()`. An ID is opaque: authorization comes
 * from scoping the query to the caller's organization, never from the ID's
 * shape, so format validation adds no safety. It does add breakage — seeded
 * rows, imported records, and any future switch to cuid2/uuid/nanoid all fail
 * a cuid regex while being perfectly valid keys.
 *
 * Bounded so a hostile caller cannot push a megabyte through a WHERE clause.
 */
export const entityId = z.string().min(1).max(64);
