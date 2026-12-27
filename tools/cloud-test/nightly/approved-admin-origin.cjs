'use strict';
/**
 * The nightly's admin clients may target ONLY the approved project, bound before a client is built or any call is made. The host is
 * fixed here, never taken from the environment. Exact https origin only: no other host, scheme, port, credentials, path, query or
 * fragment. Returns the origin or throws (content-free).
 */
const APPROVED_PROJECT_HOST = 'yxlapjuovrsvjswkwnrk.supabase.co';
function approvedAdminOrigin(supabaseUrl, approvedHost = APPROVED_PROJECT_HOST) {
    const refuse = () => { const e = new Error('BLOCKED_SETUP: SUPABASE_URL is not the approved project'); e.code = 'WRONG_PROJECT'; throw e; };
    if (typeof approvedHost !== 'string' || !/^[a-z0-9]{20}\.supabase\.co$/.test(approvedHost)) refuse();
    let u;
    try { u = new URL(String(supabaseUrl)); } catch { refuse(); }
    if (u.protocol !== 'https:' || u.host !== approvedHost || u.username || u.password || u.search || u.hash || !['', '/'].includes(u.pathname)) refuse();
    return u.origin;
}
module.exports = { APPROVED_PROJECT_HOST, approvedAdminOrigin };
