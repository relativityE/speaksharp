#!/usr/bin/env python3
"""Render a minimal disposable schema from the actual reviewed migration sources, never production."""
from pathlib import Path
import re
root = Path(__file__).resolve().parents[1]
migrations = root / 'backend/supabase/migrations'
def read(name):
    return (migrations / name).read_text()
print('''CREATE TABLE public.user_profiles(
 id uuid PRIMARY KEY REFERENCES auth.users(id), subscription_status text,
 trial_expires_at timestamptz, stripe_subscription_id text, subscription_id text,
 commercial_trial_granted_at timestamptz);
ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;''')
print(read('20251206000000_user_goals.sql'))
print(read('20260116123000_fix_user_goals_rls.sql'))
tier=read('20260812040000_thirty_day_trial_lifecycle_1282.sql')
wall=read('20261114170000_payment_wall_product_access_1863.sql')
# Fail closed if snippets disappear or become ambiguous. The grant checks exact function body digests.
def only(pattern, text):
    matches=re.findall(pattern,text,re.S)
    if len(matches)!=1:
        raise SystemExit('goal fixture source boundary drift')
    return matches[0]
tier_functions=re.findall(r'CREATE OR REPLACE FUNCTION public\.effective_subscription_tier\(.*?\n\$\$;',tier,re.S)
canonical=[f for f in tier_functions if 'p_commercial_trial_granted_at TIMESTAMPTZ' in f]
if len(canonical)!=1: raise SystemExit('goal fixture canonical tier signature drift')
print(canonical[0])
print(only(r'CREATE OR REPLACE FUNCTION public\.account_has_product_access\(.*?GRANT EXECUTE ON FUNCTION public\.current_account_has_product_access\(\) TO authenticated, service_role;',wall))
print(only(r'DROP POLICY IF EXISTS "Users can view own goals" ON public\.user_goals;.*?CREATE POLICY "Users can update own goals".*?WITH CHECK \(\(auth\.uid\(\) = user_id\) AND \(SELECT public\.current_account_has_product_access\(\)\)\);',wall))

print(only(r'GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;', read('20251219150000_fix_service_role_permissions.sql')))
print('''-- Synthetic identities and rows only.
INSERT INTO auth.users(id) VALUES
 ('00000000-0000-4000-8000-000000000001'),('00000000-0000-4000-8000-000000000002'),
 ('00000000-0000-4000-8000-000000000003'),('00000000-0000-4000-8000-000000000004');
INSERT INTO public.user_profiles(id,subscription_status,trial_expires_at,commercial_trial_granted_at) VALUES
 ('00000000-0000-4000-8000-000000000001','free',now()+interval '1 day',now()-interval '29 days'),
 ('00000000-0000-4000-8000-000000000002','free',now()+interval '1 day',now()-interval '29 days'),
 ('00000000-0000-4000-8000-000000000003','free',now()+interval '1 day',now()-interval '29 days'),
 ('00000000-0000-4000-8000-000000000004','free',now()-interval '1 day',now()-interval '31 days');
INSERT INTO public.user_goals(user_id,weekly_goal,clarity_goal) VALUES
 ('00000000-0000-4000-8000-000000000001',5,94),
 ('00000000-0000-4000-8000-000000000002',8,93),
 ('00000000-0000-4000-8000-000000000004',4,91);
''')
