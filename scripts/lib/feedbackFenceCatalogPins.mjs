// Exact PostgreSQL17 logical catalog delta for the pinned #1811 feedback fence migration (ledger 11): the fence table,
// its write trigger on user_issue_reports and the six functions. Derived from the bounded fixture replay in both catalog
// contexts (identical); the full Supabase-chain successor replay independently enforces these pins.
export const FEEDBACK_FENCE_CATALOG_DELTA = Object.freeze({
  "function:public._rwt_feedback_fence_v1()": "b3d5dfb42dd2e2774376b61016d886d3",
  "function:public.clean_rwt_feedback_fence_v1(text)": "2e95a4692712ae7e4acc84fa43a7b204",
  "function:public.close_rwt_feedback_fence_v1(text)": "0f2b823914493ad9716b18ff971d34d0",
  "function:public.list_unresolved_rwt_feedback_fences_v1(integer)": "23b2acf0449863305d17cae6921a87ee",
  "function:public.open_rwt_feedback_fence_v1(uuid, jsonb, text, integer)": "8c0ba73b76c5ecbdb6e161e6d6912e4d",
  "function:public.verify_rwt_feedback_fence_v1(text)": "6c01057f002b0eb3664a54bf956d54d8",
  "table:public.rwt_feedback_fences": "ffa1acdd2fe90908199ad3366be4b72c",
  "trigger:public.user_issue_reports.zz_rwt_feedback_fence": "1dea4fcbf23a4d0068a2b6b3d30fe6a6"
});

// J7.c (20261216190000): open_rwt_feedback_fence_v1 replaced to lock its exact Auth owner row before inserting. Only this
// object changes; the #1811 delta above stays the proof of #1811 itself. Derived on the full product chain on native
// PostgreSQL (tests/db/feedback-fence-open-owner-lock-realpg.test.mjs reproduces it and checks the other #1811 pins still hold).
export const FEEDBACK_FENCE_OPEN_LOCK_CATALOG_DELTA = Object.freeze({
  "function:public.open_rwt_feedback_fence_v1(uuid, jsonb, text, integer)": "2edcdea70322cba9654c4d6b06d6cb39",
});
