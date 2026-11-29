// Shared, pure drift-comparison logic -- MVP Step 12.1's server-side
// half of the drift mechanic app.js already has client-side
// (detectDrift()/regenerateLibraryEntry() there, see app.js's own
// comments). That client-side version compares a FULL clauseSnapshot
// (title/kind/status/checkedDate/body/gap/citations) against the live
// corpus, because it needs enough to render a real word-level diff.
// The server has no reason to hold that much per agreement -- all a
// cron needs to know is THAT a clause changed, not what changed in its
// wording -- so public.agreements.clause_snapshot is deliberately a
// COMPACT snapshot ({id, checkedDate, status} only). This module is
// the comparison logic for that compact shape, factored out so it can
// be:
//   - imported unmodified by supabase/functions/send-drift-alerts
//     (a real Deno edge function import), and
//   - imported unmodified by a plain Node test
//     (tests/drift/drift_hash.js), the same "exercise the real logic,
//     not a reimplementation of it" approach
//     tests/release_document/test_document_engine_parity.js already
//     uses for document_engine.mjs.
//
// Plain ESM, zero DOM/Node/Deno-specific APIs anywhere in this file --
// same discipline as document_engine.mjs, for the same reason.

// Identical to app.js's own hashString() (and document_engine.mjs's
// copy of it) -- not required to match byte-for-byte anywhere (nothing
// compares a client-computed hash to this one), but there's no reason
// to invent a second fingerprint algorithm for the same job, and reuse
// keeps this file auditable against the one everyone else already
// knows.
export function hashString(str) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

// Compares a stored agreement's compact clause_snapshot
// ([{id, checkedDate, status}]) against the live launch-set clause
// bundle (an array of full clause objects, same shape
// release-document's launch_set_clauses.json already provides) and
// reports, per clause, exactly what differs now -- mirroring app.js's
// detectDrift() in spirit, but limited to the two fields the compact
// snapshot actually carries (plus "removed," when a clause the
// agreement used no longer exists at all). An agreement with an empty
// clause_snapshot (never synced, or saved before this column existed)
// has nothing true to report, same reasoning as detectDrift()'s own
// early return.
export function computeClauseDrift(clauseSnapshot, liveClauses) {
  if (!Array.isArray(clauseSnapshot) || clauseSnapshot.length === 0) return [];
  const liveById = new Map((liveClauses || []).map(c => [c.id, c]));
  return clauseSnapshot
    .map(snap => {
      const current = liveById.get(snap.id);
      if (!current) {
        return { id: snap.id, removed: true, oldStatus: snap.status || null, oldCheckedDate: snap.checkedDate || null, newStatus: null, newCheckedDate: null };
      }
      const changedFields = ['checkedDate', 'status'].filter(f => (current[f] || null) !== (snap[f] || null));
      if (changedFields.length === 0) return null;
      return {
        id: snap.id,
        title: current.title || snap.id,
        removed: false,
        oldStatus: snap.status || null,
        newStatus: current.status || null,
        oldCheckedDate: snap.checkedDate || null,
        newCheckedDate: current.checkedDate || null,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.id.localeCompare(b.id));
}

// A single stable fingerprint over a computeClauseDrift() result --
// this, not the agreement's clause_snapshot itself, is what
// last_drift_alert_hash stores and compares against. That distinction
// is what lets a later, DIFFERENT drift still send a new email after
// an earlier one already did (the hash changes because the drift
// changes), while a re-run that finds the exact same still-unresolved
// drift never re-sends (the hash is unchanged). computeClauseDrift()
// already sorts by id, so this needs no further normalization beyond
// JSON.stringify.
export function driftHash(changes) {
  return hashString(JSON.stringify(changes));
}
