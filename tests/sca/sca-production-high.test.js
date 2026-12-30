import { describe, expect, it } from 'vitest';
import { productionLockInventory, classifyProductionHigh } from '../../scripts/lib/sca-production-high.mjs';
import { evaluateOsv } from '../../scripts/lib/sca-gate.mjs';
const manifest={name:'test-app',version:'1.0.0',dependencies:{app:'1.0.0'},optionalDependencies:{optional:'1.0.0'}};
const n=(from,version,dependencies)=>({from,version,...(dependencies ? {dependencies}: {})});
const list=[{name:'test-app',version:'1.0.0',dependencies:{app:n('app','1.0.0',{nested:n('nested','2.0.0')})},optionalDependencies:{optional:n('optional','1.0.0')},unsavedDependencies:{testTool:n('testTool','1.0.0')}}];
const osv=(...p)=>({results:[{packages:p}]});
const finding=(name,version,id,severity='HIGH')=>({package:{name,version},vulnerabilities:[{id,database_specific:{severity}}]});
describe('proposed production-lock HIGH shadow gate',()=>{
    it('covers exact production root, nested and optional versions; excludes unsaved dev',()=>{
        expect([...productionLockInventory(list,manifest)].sort()).toEqual(['app@1.0.0','nested@2.0.0','optional@1.0.0']);
    });
    it('does not mistake a package alias for the real OSV identity',()=>{
        const aliasList=[{...list[0],dependencies:{app:n('real-app','1.0.0')}}];
        expect(productionLockInventory(aliasList,manifest).has('real-app@1.0.0')).toBe(true);
    });
    it('blocks in the proposed policy for production high, counts duplicate paths once, scopes by exact version',()=>{
        const keys=productionLockInventory(list,manifest);
        const r=classifyProductionHigh(osv(finding('nested','2.0.0','GHSA-x'),finding('nested','2.0.0','GHSA-x'),
            finding('nested','3.0.0','GHSA-x'),finding('testTool','1.0.0','GHSA-y')),keys);
        expect(r.productionHigh).toEqual([{id:'GHSA-x',package:'nested',version:'2.0.0',occurrences:2}]);
        expect(r.otherLockHigh).toHaveLength(2);
        expect(r.observedProductionHighPairs).toBe(1);
        expect(r).not.toHaveProperty('proposedProductionHighGateWouldPass');
    });
    it('other-lock high is visible but does not fail the proposed production-only gate; existing critical gate stays unchanged',()=>{
        const raw=osv(finding('testTool','1.0.0','GHSA-x'));
        expect(classifyProductionHigh(raw,productionLockInventory(list,manifest)).observedProductionHighPairs).toBe(0);
        expect(evaluateOsv(raw).pass).toBe(true);
        expect(evaluateOsv(osv(finding('testTool','1.0.0','GHSA-z','CRITICAL'))).pass).toBe(false);
        expect(evaluateOsv(osv(finding('testTool','1.0.0','GHSA-z','UNKNOWN'))).pass).toBe(false);
    });
    it('refuses missing optional roots, extra dev roots, another project and unresolved graph entries',()=>{
        for(const bad of [[{...list[0],optionalDependencies:{}}],[{...list[0],dependencies:{...list[0].dependencies,dev:n('dev','1.0.0')}}],
            [{...list[0],name:'another-app'}],[{...list[0],dependencies:{app:{from:'app',version:'link:local'}}}]]){
            expect(()=>productionLockInventory(bad,manifest)).toThrow();
        }
    });
    it('refuses unobservable scanner data or malformed HIGH identity rather than declaring no production high',()=>{
        const keys=productionLockInventory(list,manifest);
        for(const bad of [null,{}, {results:[{}]},osv({package:{name:'app'},vulnerabilities:[{id:'GHSA-x',database_specific:{severity:'HIGH'}}]})]){
            expect(()=>classifyProductionHigh(bad,keys)).toThrow();
        }
        expect(()=>classifyProductionHigh(osv(),new Set())).toThrow();
        for (const empty of [{results:[]},osv()]) {
            const r=classifyProductionHigh(empty,keys);
            expect(r.observedScannerPackages).toBe(0);
            expect(r.observedProductionHighPairs).toBe(0);
            expect(r).not.toHaveProperty('proposedProductionHighGateWouldPass');
        }
    });
});
