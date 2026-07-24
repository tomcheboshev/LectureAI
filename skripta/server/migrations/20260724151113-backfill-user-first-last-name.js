// Tracked equivalent of the old one-off scripts/backfill-firstname-lastname.mjs
// (Phase 18 added required firstName/lastName fields to User, split out of
// the single `name` field every account up to that point was created with).
// Kept as the first real migration precisely so this repo has one concrete
// example on record, rather than leaving new environments to re-discover
// and manually re-run every historical .mjs script in the right order.
//
// Splits `name` on the first space: firstName = first word, lastName = the
// rest. Single-word names (no space) get the same word in both fields
// rather than an empty lastName — users can correct this later in Settings.
// Safe to re-run: only touches documents missing firstName/lastName.

function splitName(name) {
  const trimmed = (name || "").trim();
  const spaceIndex = trimmed.indexOf(" ");
  if (spaceIndex === -1) return { firstName: trimmed || "User", lastName: trimmed || "User" };
  return { firstName: trimmed.slice(0, spaceIndex), lastName: trimmed.slice(spaceIndex + 1).trim() || trimmed.slice(0, spaceIndex) };
}

/**
 * @param db {import('mongodb').Db}
 * @returns {Promise<void>}
 */
export const up = async (db) => {
  const collection = db.collection("users");
  const missing = await collection.find({ $or: [{ firstName: { $exists: false } }, { lastName: { $exists: false } }] }).toArray();

  for (const doc of missing) {
    const { firstName, lastName } = splitName(doc.name);
    await collection.updateOne({ _id: doc._id }, { $set: { firstName, lastName } });
  }
};

/**
 * Not reversible: the original single `name` field is still present and
 * untouched, so there's nothing destructive to undo — removing
 * firstName/lastName again would just re-break schema validation on the
 * next user.save() for no benefit.
 * @param db {import('mongodb').Db}
 * @returns {Promise<void>}
 */
export const down = async (db) => {};
