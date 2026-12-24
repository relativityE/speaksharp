import React from 'react';
import {act, cleanup, renderHook, waitFor} from '@testing-library/react';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {useAuthProvider} from '@/contexts/AuthProvider';
import {goalsService} from '@/services/domainServices';
import {useGoals, DEFAULT_GOALS} from '../useGoals';

vi.mock('@/contexts/AuthProvider',()=>({useAuthProvider:vi.fn()}));
vi.mock('@/services/domainServices',()=>({goalsService:{get:vi.fn(),upsert:vi.fn(),saveUnsaved:vi.fn()}}));
const a={weeklyGoal:11,clarityGoal:96},b={weeklyGoal:3,clarityGoal:88};
const key='speaksharp:user-goals';
let client: QueryClient;
function owner(id:string|null) {
    vi.mocked(useAuthProvider).mockReturnValue({user:id?{id}:null} as ReturnType<typeof useAuthProvider>);
}
function wrapper({children}:{children:React.ReactNode}) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
beforeEach(()=>{
    localStorage.clear();vi.resetAllMocks();owner('synthetic-a');
    client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});
});
afterEach(()=>{cleanup();client.clear();localStorage.clear();});

describe('actual goals hook keeps fallback data bound to its account',()=>{
    it('failed sync remains visible after unmount/remount with the same QueryClient',async()=>{
        vi.mocked(goalsService.get).mockResolvedValue(null);
        vi.mocked(goalsService.upsert).mockRejectedValue(new Error('unavailable'));
        const first=renderHook(()=>useGoals(),{wrapper});
        await act(async()=>{await first.result.current.setGoals(a);});
        await waitFor(()=>expect(first.result.current.syncError).toBeTruthy());
        expect(client.getQueryData(['userGoals','synthetic-a'])).toMatchObject({syncError:true});
        expect(JSON.parse(localStorage.getItem('speaksharp:user-goals:user:synthetic-a')!)).toMatchObject({pending:true});
        first.unmount();
        expect(client.getQueryData(['userGoals','synthetic-a'])).toMatchObject({syncError:true});
        const remounted=renderHook(()=>useGoals(),{wrapper});
        await waitFor(()=>expect(remounted.result.current.goals).toEqual(a));
        expect(remounted.result.current.syncError).toBeTruthy();
    });
    it('a second observer sees failed sync and the verified save clears both observers',async()=>{
        vi.mocked(goalsService.get).mockResolvedValue(null);
        vi.mocked(goalsService.upsert).mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue(a);
        const first=renderHook(()=>useGoals(),{wrapper});
        await act(async()=>{await first.result.current.setGoals(a);});
        const second=renderHook(()=>useGoals(),{wrapper});
        await waitFor(()=>expect(second.result.current.goals).toEqual(a));
        expect(second.result.current.syncError).toBeTruthy();
        await act(async()=>{await second.result.current.setGoals(a);});
        await waitFor(()=>expect(first.result.current.syncError).toBeFalsy());
        expect(second.result.current.syncError).toBeFalsy();
    });
    const KEY_A='speaksharp:user-goals:user:synthetic-a';
    const V1='2026-12-24T10:00:00.123456+00:00',V2='2026-12-24T10:04:00+00:00';
    /** The account held b at version V1, the user chose 11 here, and that save failed. Then the page is loaded again. */
    async function failedSaveOverB() {
        vi.mocked(goalsService.get).mockResolvedValue({...b,version:V1});
        vi.mocked(goalsService.upsert).mockRejectedValue(new Error('unavailable'));
        const first=renderHook(()=>useGoals(),{wrapper});
        await waitFor(()=>expect(first.result.current.goals).toMatchObject(b));
        await act(async()=>{await first.result.current.setGoals({weeklyGoal:11});});
        first.unmount();client.clear();
        client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});
        vi.mocked(goalsService.upsert).mockReset();vi.mocked(goalsService.get).mockClear();
    }
    it('pending local sync survives a fresh QueryClient instead of silently accepting older account goals',async()=>{
        await failedSaveOverB();
        vi.mocked(goalsService.saveUnsaved).mockRejectedValue(new Error('still unavailable'));
        const remounted=renderHook(()=>useGoals(),{wrapper});
        await waitFor(()=>expect(goalsService.saveUnsaved).toHaveBeenCalledTimes(1));
        await waitFor(()=>expect(remounted.result.current.syncError).toBe(true));
        expect(remounted.result.current.goals.weeklyGoal).toBe(11);
        expect(goalsService.get).not.toHaveBeenCalled();
        expect(JSON.parse(localStorage.getItem(KEY_A)!)).toMatchObject({pending:true,goals:{version:V1}});
    });
    it('an earlier failed goal save is saved again on the next load, against the account version it was chosen from, and the warning clears',async()=>{
        await failedSaveOverB();
        vi.mocked(goalsService.saveUnsaved).mockResolvedValue({written:true,goals:{weeklyGoal:11,clarityGoal:88,version:V2}});
        const hook=renderHook(()=>useGoals(),{wrapper});
        expect(hook.result.current.goals.weeklyGoal).toBe(11);
        expect(hook.result.current.syncError).toBe(true);
        await waitFor(()=>expect(hook.result.current.syncError).toBe(false));
        expect(vi.mocked(goalsService.saveUnsaved).mock.calls).toEqual([['synthetic-a',11,V1]]);
        expect(goalsService.upsert).not.toHaveBeenCalled();
        expect(hook.result.current.goals).toMatchObject({weeklyGoal:11,clarityGoal:88});
        expect(JSON.parse(localStorage.getItem(KEY_A)!)).toMatchObject({pending:false,goals:{version:V2}});
    });
    it('a goal left unsaved by an earlier app version is retried with no account version, so it can never overwrite an existing goal',async()=>{
        localStorage.setItem(KEY_A,JSON.stringify({goals:a,pending:true}));
        vi.mocked(goalsService.saveUnsaved).mockResolvedValue({written:false,goals:{weeklyGoal:5,clarityGoal:88,version:V2}});
        const hook=renderHook(()=>useGoals(),{wrapper});
        await waitFor(()=>expect(hook.result.current.syncError).toBe(false));
        expect(vi.mocked(goalsService.saveUnsaved).mock.calls).toEqual([['synthetic-a',11,undefined]]);
        // The account had a different goal: it is what the user sees, and nothing is left pending.
        expect(hook.result.current.goals.weeklyGoal).toBe(5);
        expect(JSON.parse(localStorage.getItem(KEY_A)!)).toMatchObject({pending:false,goals:{weeklyGoal:5}});
    });
    it('NEGATIVE CONTROL: the automatic retry runs once per page load, however often goals are read again',async()=>{
        await failedSaveOverB();
        vi.mocked(goalsService.saveUnsaved).mockRejectedValue(new Error('still unavailable'));
        const hook=renderHook(()=>useGoals(),{wrapper});
        await waitFor(()=>expect(goalsService.saveUnsaved).toHaveBeenCalledTimes(1));
        for (let i=0;i<3;i++) await act(async()=>{await client.refetchQueries({queryKey:['userGoals','synthetic-a']});});
        expect(goalsService.saveUnsaved).toHaveBeenCalledTimes(1);
        expect(hook.result.current.syncError).toBe(true);
        expect(hook.result.current.goals.weeklyGoal).toBe(11);
    });
    it('NEGATIVE CONTROL: a retry still in flight never replaces a newer goal the user saves, in the account or on screen',async()=>{
        await failedSaveOverB();
        const order:unknown[]=[];let finishOld!:()=>void;
        vi.mocked(goalsService.saveUnsaved).mockImplementation(async(_id,weeklyGoal)=>{
            await new Promise<void>((resolve)=>{finishOld=resolve;});
            order.push(weeklyGoal);return {written:true,goals:{weeklyGoal,clarityGoal:88}};
        });
        vi.mocked(goalsService.upsert).mockImplementation(async(_id,goals)=>{order.push(goals.weeklyGoal);return {weeklyGoal:goals.weeklyGoal!,clarityGoal:88};});
        const hook=renderHook(()=>useGoals(),{wrapper});
        await waitFor(()=>expect(goalsService.saveUnsaved).toHaveBeenCalledTimes(1));
        await act(async()=>{const save=hook.result.current.setGoals({weeklyGoal:7});await Promise.resolve();finishOld();await save;});
        expect(order).toEqual([11,7]);
        await waitFor(()=>expect(hook.result.current.goals.weeklyGoal).toBe(7));
        expect(JSON.parse(localStorage.getItem(KEY_A)!)).toMatchObject({goals:{weeklyGoal:7,clarityGoal:88},pending:false});
    });
    /** The retry of 11 is in flight, the user saves 7, the retry settles as `outcome`, and saving 7 fails. */
    async function newerSaveFailsAfterRetry(outcome:Awaited<ReturnType<typeof goalsService.saveUnsaved>>|Error) {
        await failedSaveOverB();
        let settle!:()=>void;
        vi.mocked(goalsService.saveUnsaved).mockImplementation(async()=>{
            await new Promise<void>((resolve)=>{settle=resolve;});
            if (outcome instanceof Error) throw outcome;
            return outcome;
        });
        let refuse!:()=>void;
        vi.mocked(goalsService.upsert).mockImplementation(()=>new Promise((_resolve,reject)=>{refuse=()=>reject(new Error('unavailable'));}));
        const hook=renderHook(()=>useGoals(),{wrapper});
        await waitFor(()=>expect(goalsService.saveUnsaved).toHaveBeenCalledTimes(1));
        let save!:Promise<unknown>;
        act(()=>{save=hook.result.current.setGoals({weeklyGoal:7});});
        await waitFor(()=>expect(JSON.parse(localStorage.getItem(KEY_A)!).goals.weeklyGoal).toBe(7));
        await act(async()=>{settle();});
        await waitFor(()=>expect(goalsService.upsert).toHaveBeenCalledTimes(1));
        const whileSaving=JSON.parse(localStorage.getItem(KEY_A)!);
        await act(async()=>{refuse();await save;});
        expect(hook.result.current.goals.weeklyGoal).toBe(7);
        expect(hook.result.current.syncError).toBe(true);
        return {whileSaving,after:JSON.parse(localStorage.getItem(KEY_A)!)};
    }
    it('CASUALTY (Codex #2306): a newer goal whose save fails after the retry landed carries the version the retry made, so the next load keeps it',async()=>{
        const {whileSaving,after}=await newerSaveFailsAfterRetry({written:true,goals:{weeklyGoal:11,clarityGoal:88,version:V2}});
        // Also while the newer save is still in flight: the page can be closed then.
        expect(whileSaving).toMatchObject({pending:true,goals:{weeklyGoal:7,version:V2}});
        expect(after).toMatchObject({pending:true,goals:{weeklyGoal:7,version:V2}});
        cleanup();client.clear();client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});
        vi.mocked(goalsService.saveUnsaved).mockReset().mockResolvedValue({written:true,goals:{weeklyGoal:7,clarityGoal:88,version:V2}});
        renderHook(()=>useGoals(),{wrapper});
        await waitFor(()=>expect(vi.mocked(goalsService.saveUnsaved).mock.calls).toEqual([['synthetic-a',7,V2]]));
    });
    it.each([
        ['found another goal in the account',{written:false,goals:{weeklyGoal:5,clarityGoal:88,version:V2}}],
        ['found the same number saved by another device',{written:false,goals:{weeklyGoal:11,clarityGoal:88,version:V2}}],
        ['failed',new Error('still unavailable')],
    ])('NEGATIVE CONTROL: when the retry %s, the newer goal keeps the version the user chose from',async(_what,outcome)=>{
        const {whileSaving,after}=await newerSaveFailsAfterRetry(outcome);
        expect(whileSaving).toMatchObject({pending:true,goals:{weeklyGoal:7,version:V1}});
        expect(after).toMatchObject({pending:true,goals:{weeklyGoal:7,version:V1}});
    });
    it('a verified account-A save never clears account B pending sync',async()=>{
        vi.mocked(goalsService.get).mockResolvedValue(null);
        vi.mocked(goalsService.upsert).mockRejectedValueOnce(new Error('A unavailable'))
            .mockRejectedValueOnce(new Error('B unavailable')).mockResolvedValue(a);
        const hook=renderHook(()=>useGoals(),{wrapper});
        await act(async()=>{await hook.result.current.setGoals(a);});
        owner('synthetic-b');hook.rerender();
        await act(async()=>{await hook.result.current.setGoals(b);});
        owner('synthetic-a');hook.rerender();
        await act(async()=>{await hook.result.current.setGoals(a);});
        await waitFor(()=>expect(hook.result.current.syncError).toBe(false));
        owner('synthetic-b');hook.rerender();
        await waitFor(()=>expect(hook.result.current.goals).toEqual(b));
        expect(hook.result.current.syncError).toBe(true);
        expect(JSON.parse(localStorage.getItem('speaksharp:user-goals:user:synthetic-b')!)).toMatchObject({pending:true});
    });
    it('exposes an unavailable account read while showing only that account fallback',async()=>{
        const error=Object.assign(new Error('permission denied'),{code:'42501'});
        vi.mocked(goalsService.get).mockRejectedValue(error);
        localStorage.setItem('speaksharp:user-goals:user:synthetic-a',JSON.stringify(a));
        const {result}=renderHook(()=>useGoals(),{wrapper});
        await waitFor(()=>expect(result.current.syncError).toBe(true));
        expect(result.current.goals).toEqual(a);
        expect(goalsService.get).toHaveBeenCalledTimes(1);
    });
    it('does not import anonymous preferences into a signed-in account without a saved goal',async()=>{
        localStorage.setItem(key,JSON.stringify(a));vi.mocked(goalsService.get).mockResolvedValue(null);
        const {result}=renderHook(()=>useGoals(),{wrapper});
        await waitFor(()=>expect(result.current.isLoading).toBe(false));
        expect(result.current.goals).toEqual(DEFAULT_GOALS);
    });
    it('does not reuse account A goals for account B with no saved goals',async()=>{
        vi.mocked(goalsService.get).mockImplementation(async id=>id==='synthetic-a'?a:null);
        const {result,rerender}=renderHook(()=>useGoals(),{wrapper});
        await waitFor(()=>expect(result.current.goals).toEqual(a));
        owner('synthetic-b');rerender();
        await waitFor(()=>expect(goalsService.get).toHaveBeenCalledWith('synthetic-b'));
        await waitFor(()=>expect(result.current.isLoading).toBe(false));
        expect(result.current.goals).toEqual(DEFAULT_GOALS);
    });
    it('does not expose signed-in goals after logout into anonymous storage',async()=>{
        vi.mocked(goalsService.get).mockResolvedValue(a);
        const {result,rerender}=renderHook(()=>useGoals(),{wrapper});
        await waitFor(()=>expect(result.current.goals).toEqual(a));
        owner(null);rerender();
        await waitFor(()=>expect(result.current.isLoading).toBe(false));
        expect(result.current.goals).toEqual(DEFAULT_GOALS);
        expect(localStorage.getItem(key)).toBeNull();
    });
    it('a late account-A read cannot populate anonymous storage after switching accounts',async()=>{
        let resolveA!:(value:typeof a)=>void;
        vi.mocked(goalsService.get).mockImplementation(id=>id==='synthetic-a'?new Promise(resolve=>{resolveA=resolve;}):Promise.resolve(null));
        const {result,rerender}=renderHook(()=>useGoals(),{wrapper});
        await waitFor(()=>expect(goalsService.get).toHaveBeenCalledWith('synthetic-a'));
        owner('synthetic-b');rerender();
        await waitFor(()=>expect(result.current.isLoading).toBe(false));
        await act(async()=>resolveA(a));
        expect(localStorage.getItem(key)).toBeNull();
        expect(result.current.goals).toEqual(DEFAULT_GOALS);
    });
    it('a late account-A save cannot replace account B goals',async()=>{
        let resolveSave!:(value:typeof a)=>void;
        vi.mocked(goalsService.get).mockImplementation(async id=>id==='synthetic-a'?a:b);
        vi.mocked(goalsService.upsert).mockImplementation(()=>new Promise(resolve=>{resolveSave=resolve;}));
        const {result,rerender}=renderHook(()=>useGoals(),{wrapper});
        await waitFor(()=>expect(result.current.goals).toEqual(a));
        let save!:Promise<unknown>;
        act(()=>{save=result.current.setGoals(a);});
        await waitFor(()=>expect(goalsService.upsert).toHaveBeenCalledWith('synthetic-a',a));
        owner('synthetic-b');rerender();
        await waitFor(()=>expect(result.current.goals).toEqual(b));
        await act(async()=>{resolveSave(a);await save;});
        expect(result.current.goals).toEqual(b);
    });
});
