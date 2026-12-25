// Exact archived-fixture entitlement cleanup, separate from the Auth service transaction.
// No command-line or production caller. The protected caller must authorize and fence the fixture.
import { archivedFixturePin, ARCHIVED_J7C } from './archived-j7c-recovery.mjs';

export function archivedTrialCleanup(admin) {
  const captures = new WeakSet();
  const refuse = () => { throw new Error('hold_trial_cleanup_unverified'); };
  return {
    async captureOwned(account, expectedPin) {
      const { id, address } = account ?? {};
      const pin = archivedFixturePin(id);
      if (pin === null || pin !== expectedPin || typeof address !== 'string'
        || !new RegExp('^rwt-journey-adverse-offline-mid-download-[0-9]{13}-'
          + ARCHIVED_J7C.runId + '@[a-z0-9.-]+$','u').test(address)) refuse();
      const { data, error } = await admin.from('trial_entitlements').select('email,user_id,updated_at').eq('email', address);
      const row = data?.[0];
      if (error || !Array.isArray(data) || data.length !== 1 || row?.email !== address || row.user_id !== id
        || typeof row.updated_at !== 'string' || !Number.isFinite(Date.parse(row.updated_at))) refuse();
      const capture = Object.freeze({ id, address, stamp: row.updated_at });
      captures.add(capture);
      return capture;
    },
    async removeAfterAuth(capture) {
      if (!captures.has(capture)) refuse();
      const { data: auth, error: authError } = await admin.auth.admin.getUserById(capture.id);
      if (auth?.user || authError?.status !== 404 || authError?.code !== 'user_not_found') refuse();
      // Snapshot and readback alone cannot establish ownership. The same data-service predicate
      // that passed in the rehearsal removes only the unchanged row with no present owner.
      captures.delete(capture);
      const { data, error } = await admin.from('trial_entitlements').delete()
        .eq('email', capture.address).eq('updated_at', capture.stamp).is('user_id', null).select('email');
      if (error || !Array.isArray(data) || data.length !== 1 || data[0]?.email !== capture.address) refuse();
      const { count, error: readError } = await admin.from('trial_entitlements')
        .select('email', { count: 'exact', head: true }).eq('email', capture.address);
      if (readError || count !== 0) refuse();
      return 'verified_trial_removed';
    },
  };
}
