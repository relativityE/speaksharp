'use strict';
// A workflow-only diagnostic may test a separately pinned deployed ancestor only
// when product/dependency blobs are identical and tests/workflow inputs are
// unchanged or match the explicitly reviewed diagnostic postimages below.
// This is source compatibility, never permission to run a live case.
const {spawnSync}=require('node:child_process'),{createHash}=require('node:crypto');
// Exact diagnostic postimages; never a broad live-test exception.
const TEST_PINS=Object.freeze({
 // J1.d admission wiring (rc-gates J1D-ON-J1A): its unit test may differ from the served release without changing product source.
 'tests/unit/rcGatesJ1dAdmission.test.ts':'dfc46abe0cf0d01572e6148ee3ea5b9b3d10e0d5f9097b23051c719e6ec6ff4e',
 'tests/unit/rwtPartialFixtureMatcher.test.ts':'9a6b7f29a5c3cccf7560b2ce0a93cd13b24ef8d2cf105d320cbb2cf04ba87848',
 'tests/unit/rwtComparableSaveTake.test.ts':'991a6f8a2ab9a3f61b1c78099f885a283627dafdea776c659c2747f7e7f0e680',
 // Reviewed #1811 v3 cleanup/watchdog and evidence-registry postimages.
 'scripts/lib/helperExecutionEvidence.mjs':'ec8347593f623af41cd1168ae8fcba39c082486b336856d7168485af28a69be8',
 'scripts/lib/sourceContractEvidence.mjs':'523d7b10fcecc10b20c601a8a9e49761f181e5eaf1e39868d01240a1b9d9a948',
 'tests/live/helpers/runOwnedCleanup.ts':'efced9f26452a93b50685934e14da39a8869dd49d9d98fad1ffa0010e69c7b49',
 'tests/live/helpers/rwtHarnessParity.ts':'c3715f6327955dd077596156e340072be554c7d160858a0a6bf321b0c8fdbd25',
 'tests/live/helpers/rwtWatchdog.ts':'fd360afaa23d2bf396765eb6622dbcefaffb38dacd289219ffad4f68d7a1f102',
 'tests/unit/helperExecutionEvidence.test.js':'a1ab659e66070686f378d5961e9d2ea8ad1fbd07361e5f92ff20c7748b39923a',
 'tests/unit/runOwnedCleanupNullCount1593.test.ts':'a30489f6a20893a3995b4c4ce44ede89aaf243378ea471906d90effa99a185e9',
 'tests/unit/runOwnedCleanupSaveObligations1643.test.ts':'515aad81c1f7905ba30fcbcfb034112638f06e8324063203c102482f28093100',
 'tests/unit/rwtHarnessParity.test.ts':'602cd32f1ae367250fae5ceac1663013cb3cb01cb160be356041f3088c042c45',
 'tests/unit/rwtRunBoundCleanup.test.ts':'1c9cefde2b065db2feb2c6aace2e3967deaa97211a6f27442308da39d16a95b2',
 'tests/unit/rwtSharedAcceptance1811.test.ts':'a6ac34441dae1d3137297d4d00c67d10109a1c81d23efd316ed232e0eae29288',
 'tests/unit/rwtWatchdogAht0215Signals.test.ts':'e9d8daeac67fa1bb033f0fd7f22078e1aabe7350f02decd6dc0865077f57a173',
 'tests/unit/sourceContractEvidence.test.js':'667d7a788dd835df9ecc68c5f544a4e87b0b35febf00d0277a92104b3fb891b6',
 // AHT-07 bounded writes (pre-send caps, three fault legs, race-safe report cleanup): exact reviewed postimages.
 'tests/live/helpers/feedbackAttemptLedger.ts':'106f421cc75c5e793a613b7a89eb453392409dce14c4e8663275643b32a8b751',
 'tests/live/helpers/feedbackReportCleanup.ts':'c1c3cbe22affac9c6b0ca754d0d13626d63024ec1e4d61e880bb4cb70679b4af',
 'tests/live/helpers/feedbackRecoveryInventory.ts':'1327d8cf15867817ec5fcc5219942b53a7bd2e8e047141efba8312424a683679',
 'tests/unit/feedbackBoundedWrites.test.ts':'b130d4a55397a5722c2f7e4cb48356432b0ed1a891e07ef1d8c1de4db976c243',
 'tests/unit/rwtSupplementalAcceptance1594.test.ts':'3926cc8aef7eca22cc8009cbbf62ae408a0624dae8621426f957def17008cca7',
 'tests/live/helpers/rwtDocumentIdentity.ts':'25c00c2a7eccd00f0cd0fe2ab3705ba5730049d187c8902e2ddd638c681594f0',
 'tests/unit/rwtWatchdog1593.test.ts':'0a08a78f5712c01ada8c93977c2c60a0d590a18bf4363f725e6e19811dfe01cf',
 'tests/unit/rwtDocumentBinaryTransport.test.js':'e4722993a0e008cf6ead7fe1e092cdc50f3d8b75df0ff29066f35dd95d2bda80',
 // AHT-02..15 prep (parity rows, AHT-07 key-bound fail-closed stored-once, AHT-09 navigation-bound ready wait, AHT-04 recovery take, AHT-05/06 attempts/exact save/reopen, AHT-02/03 Focus marker and rows, AHT-08/11/12-15 checks): exact reviewed postimages.
 'tests/live/helpers/feedbackDiagnosticRef.ts':'aeccd8dbd54dd5172da83f08b87d948f1d32028090e846c50f2e5eaf55be27fe',
 'tests/live/helpers/rwtAcceptance.ts':'416bfb53ddd3bf23dfa41823e58e80bd838cabc6d95bc8f2a61493fdad39d395',
 'tests/live/helpers/rwtAdverseJourney.ts':'5814987325af85eaca9a5a1ebbf1be61db8f2edcc9e8051d81e42b924e9441e3',
 'tests/live/helpers/rwtFocusPointsJourney.ts':'fd5574e0cb0667a00763f5658c0017ea41512f1bc2a9958a1b9ca9331da2a7ce',
 'tests/live/helpers/rwtPendingStartRecovery.ts':'5a3c98d4d77dfaac2808c48de5c5fdffba795225c9312a816a9f8f2b0827816f',
 'tests/live/helpers/rwtSaveRetryAttempts.ts':'cfa37a628a18e1c4347bb40eed73b33b303245a6930efaca0aeb24ee39ec0be2',
 'tests/live/helpers/rwtLeaveDestinationReady.ts':'5df6c2b0533098c9a9c019b2d491783b060be2cc6d5f52614d4a8053092542db',
 'tests/live/rwt-abandon-and-two-tabs.live.spec.ts':'8282d7356f491fdf5417010ddb3ed8b77469cb2371df1cbe1272313a80b7fcfd',
 'tests/live/rwt-feedback-association-boundaries.live.spec.ts':'0168beda80853c699690defec2c9f7d0882e7e173417a35a797e458d6cf8e9a3',
 'tests/live/rwt-pending-start-navigation.live.spec.ts':'f99a3f65a768e4126ec8c638f3fcd7b978035da75f4fc3251c98b757c6b7a13f',
 'tests/live/rwt-products-navigation.live.spec.ts':'bedab954eb78a034395639a29bcf34ff97ed9c47897f3e10a66f668ce43e4343',
 'tests/live/rwt-save-retry-recovery.live.spec.ts':'2f8992b6d02c860d828c5b88966c4653b9fe7689cb6892c732e2e5d902cb69cf',
 'tests/unit/feedbackDiagnosticRef1539.test.ts':'efbf10346d95655897602852b5899f1eede8a12d1484eb99a18a8dc222bba125',
 'tests/unit/rwtSaveRetryAttempts.test.ts':'13908b304c5c9f38b0d5fcca560c8664dcd20cf5eee56d514af6327d030f9e89',
 'tests/unit/rwtLeaveDestinationReady.test.ts':'3cee03cdd4decd808797ecbee2a5d4173c911e28dc397abd06ae7e6036f95477',
 'tests/unit/rwtPendingStartRecovery.test.ts':'08e7b160b22821102c24bc0d0a39647c7ee52e3af9d977d9eaf87fee08d2ac56',
 'tests/live/helpers/returningSignInAttempt.ts':'cdd275c7475ccb6fddfbe6f9d74711f82973b6b343c06525d35f4ffbeef814b0',
 'tests/live/helpers/rwtAdverseRecovery.ts':'109d1b78075d82d6070498410ae2f4f866ecd78b9bf649574d1a8519863fb6c8',
 'tests/live/helpers/rwtFocusEditCancel.ts':'4eee72f4b9ad5f0d1c77bb7d69be39b077a062db6911e83728f4d873b4c1784d',
 'tests/live/helpers/rwtFocusNextMarker.ts':'a1fe3229acfddcd56f239e72102911495016e3f976b2fac9071d7237aa09a20e',
 'tests/live/helpers/rwtFocusOpenMicIsolation.ts':'e40f3656e48df87f6d73e6569a5cc6da0e6d29705e54263f70220bacc17de2a1',
 'tests/live/helpers/rwtFocusTakesDiffer.ts':'2258690baf15d05ba3d63f9b9a6a935c961e322445805190b118867b6c2f9490',
 'tests/live/helpers/rwtNavigationRows.ts':'f56cdc3314896562fe3c3a3cb8ea7ed546d9ede956650035fe37a62c905136b4',
 'tests/live/helpers/rwtTwoPlaces.ts':'8f6c864c2d22c34c7ed856fad91b4716e3dfcafe57c1d0ca1d8faa5a53797002',
 'tests/live/rwt-adverse-mic-denied.live.spec.ts':'d7442dd62f7ba00ba090e6381492a4887b4faf695f67e8c403baef73792c5e21',
 'tests/live/rwt-adverse-mic-model.live.spec.ts':'6d61b609d70264a579436af1a2480178fe44bb08741d9b343c1930c847f542ca',
 'tests/unit/feedbackAckReceivedAht08.test.ts':'a645fff8f8de3d0a5d1bab51be845484481b2779d055513eaa5ee51c05aad91f',
 'tests/unit/rwtAdverseRecovery.test.ts':'9d68301eb6dd1765b408807add8770f41bcfba800c87b5ebc28fcd54ff6b9995',
 'tests/unit/rwtFinalization1532.test.ts':'59fb6409ada5b3dca9cffde96899a3c463df2a4d99dc43a1aaccd594d119633b',
 'tests/unit/rwtFocusEditCancel.test.ts':'4e885dc3b8e722712c9e0d10955139304819ea707d9bece9b55d632e4caccac4',
 'tests/unit/rwtFocusNextMarker.test.ts':'84a78df21e117a0565c26bf847ab7da5b486660e02c7b96f11cda2c9072b2310',
 'tests/unit/rwtFocusOpenMicIsolation.test.ts':'96e07c9481583085704084d28ff062adad89f9f4850dcad2a71c4c36b0d2a489',
 'tests/unit/rwtFocusStartPressBudget.test.ts':'b106fa6137ed3236e1b89e4eab91fd9de538dcbecac14933238bdc6c6e223602',
 'tests/unit/rwtFocusTakesDiffer.test.ts':'078a93b07eac4d9af625bd047fb5fe74af45a0628e48c7b8c53379ab49a31eb0',
 'tests/unit/rwtNavigationRows.test.ts':'cc35217fbe2d48ba211a17fa52bb7adf04dac0f5f1b039ef0b9066f05082d357',
 'tests/unit/rwtTwoPlaces.test.ts':'c9edcac7edeff35a20278dd29448f9af22c6e58fc426b12b3744dd8a0aed716f',
 // AHT-02/03 sign-in, Focus presentation group and same-target repeat; AHT-08 no-session report cleanup.
 'tests/live/helpers/rwtFocusPresentation.ts':'273c1f55de34c403a59d88793d6ab08c9b8569c615ef265a565fb8a2a501ba41',
 'tests/live/helpers/rwtFocusSameTarget.ts':'7cf49770fd9d2e4dcd239ae010ce425c9422ce0e92a2599779a5355f2281f800',
 'tests/live/helpers/feedbackNoSessionCleanup.ts':'ef27d95a9f5928421a5e13d635daf139579b69c098431aa57cb07f4f2de7632b',
 'tests/unit/rwtFocusPresentation.test.ts':'619317a034774fbab4b27424aafc7e7952e02a79f5902c1fec8070156a983055',
 'tests/unit/rwtFocusSameTarget.test.ts':'6416b44baf04692ea1c328deeca902fc90483c18458e631efee5a67cdeddee2d',
 'tests/unit/feedbackNoSessionCleanup.test.ts':'7643a2506eadd22f7ee40efa468497123b845bd1afdad2506454d67755506223',
 'tests/live/helpers/rwtFocusSaveIsolation.ts':'08b562963051141d88bec185682bf89aaf8d829e65e124c1f089629dc1063dca',
 'tests/unit/rwtFocusSaveIsolation.test.ts':'60e59c932e09a8b61d5dca85e21c9f13eadeabab2012b21806da1368de2d6367',
 // #1901 exact reviewed J4.a and J7.a diagnostic test postimages.
 'tests/e2e/rwt-j4a-coaching-close.e2e.spec.ts':'6dc927186afcd77db4c039ae6b371e25fe30832912435a2e23f9e7a611943ce8',
 'tests/live/helpers/rwtAdverse.ts':'c2a97edba44d9877df929b2c0e895d476b5e7a3589d4e137118af604c3624259',
 'tests/live/helpers/rwtJ4aEvidence.ts':'abfcd3e1a50aecec43b0a06c7beec29bdb2dc2fd1059e18742a516e9d71c8074',
 'tests/live/helpers/rwtPracticeConsent.ts':'8e33f6a11951233f7b2fce2f7435577271775967850da3eb4ebb1840b3efbea7',
 'tests/unit/rwtAdverse1258.test.ts':'5d08a56a3b7b17268efe235e7c6f2d2ba82123e06f413aa46d0bafb2e9d56875',
 'tests/unit/rwtJ4aEvidence.test.ts':'5edbee07d436a8ad276052ee03f228fd6d07b9c947bd3a9b487465d97cb4dd6a',
 'tests/unit/rwtMicDeniedJ7a.test.ts':'b2d75559b4985ed6f58f9d32e93a7049783d381969362ce204f89aa9ed24dfb8',
});
// These two non-product inputs are part of this diagnostic integration itself.
// Pin their exact reviewed postimages rather than treating every workflow or
// authority-test change as proof-only source.
const INTEGRATION_PINS=Object.freeze({
 // Exact #1834 execution-evidence registration; siblings and changed bytes remain denied.
 'scripts/lib/nativeTestExecutionEvidence.mjs':'2d16b86019cda7c637f8cfa07461285b5b8d38e4e3c197762b1c7de5766704eb',
 // Inherited reviewed main: #1833 R5 provenance correction, #1832 currency docs, #1830 AHT-01 save expectations.
 'product_release/RELEASE_STATUS.md':'2e53046bfc9fce44a81351dcf7dddd302224cb3a2a341cc1a1e1bf5001d32aae',
 'product_release/ROADMAP.md':'ac4e34c689c8575883a33f9cdd15d95267c3bae42f82a9daa65f85e32b5e8fb7',
 'tests/live/rwt-open-mic-first-session.live.spec.ts':'955bef27970a423a0586f069c5ebbeb8eaf1e02ee63d9079695af8ae71ef2de6',
 '.github/workflows/cloud-test.yml':'33a0d4ee002f59946ee3e09c1b3cad9c30e26741ae3ea5a841c7f55a97c5c285',
 // One-request runner and exact source-only workflow contract postimages.
 'scripts/rwt-one-coaching-dispatch.mjs':'7680ccdd97f6a70b0083cfb72c4967012152f4c66847508ef52da6cf2ea67b50',
 'tests/unit/rwtOneCoachingDispatch.test.js':'2f9c4c2d7189effc18f30568075d9be5b3582462ef83af7f6c65de3eefb8340f',
 'tests/unit/modelComparisonRunAuthority.test.js':'8070f4fc0ad7940d9513797c8be9facc0fc63ad38b09449ef9f0acba329a0b1f',
});
const SOURCE_PINS=Object.freeze({...TEST_PINS,...INTEGRATION_PINS});
// Exact test-only changes after the verified served frontend, including the reviewed
// registry variants with and without the J3.b test-only successor. Never shared
// with other live specs or any other served baseline.
const REVIEWED_PROOF_REFRESH=Object.freeze({
 'backend/supabase/functions/get-ai-suggestions/index.test.ts':Object.freeze(['8f33bb466e5195e3da31fbe11ea1465bf2bdffb0ba664e7f511f0fcd5e7eaf9b']),
 'scripts/lib/helperExecutionEvidence.mjs':Object.freeze(['322d5ffa325de4bde083205837c4f2607879f9908886c124ed898bedf4cebf45','d059673af792e226df522c388009518c0ea8693be3ad289806d7a6e435d6a9d3']),
 'scripts/lib/nativeTestExecutionEvidence.mjs':Object.freeze(['86b90731adea53f09207e4bd143193d08f921699e66f94203435af0c5db12c2b']),
 'scripts/lib/sourceContractEvidence.mjs':Object.freeze(['c4e21ccd77c6147c432266dcdd67fc37f6b3b440a07020db3696307b6e556185','cec2a4d9d55144b2e62677c9ca8f469d99e68ac846080e3012e354008052a1fa']),
 'tests/billing/user-journey/account-deletion.billing.spec.ts':Object.freeze(['d150a4d04f3f9a0a7e983f5b6d518ba0bfb5e97c77500689bbcde2773b3b9efe']),
 'tests/billing/user-journey/accountDeletionJourney.ts':Object.freeze(['287a05f523db9332fc299a7a682e1f872f169cb23b0aa0529ba18833abc3a621']),
 'tests/billing/user-journey/accountDeletionLocalStack.mjs':Object.freeze(['7fb93303654b280f08f1b883199c37e21cf88d16af5b3a8df618d5723a60557a']),
 'tests/billing/user-journey/deletionReceipt.mjs':Object.freeze(['9d459156013f64be5dd41461f5b46b955a79666188fafab32593583eaec645d6']),
 'tests/billing/user-journey/deletionReceipt.test.ts':Object.freeze(['b68a6fd27e5642e965714aae76842f9f56cc4a2a1aa2d7ec2d1072edf2ece56a']),
 'tests/live/helpers/rwtFocusPointsJourney.ts':Object.freeze(['55f7fa1a54c7726b33d6af26487d59f94d8bbe55b88c3ed5514216f0d59f41bc']),
 'tests/live/helpers/rwtJourney.ts':Object.freeze(['6538c410ed8dc5b5a22f99863ab8e548fd5539cc906968f846b6cd09b1aa8fee']),
 'tests/live/helpers/rwtSavedTakeCoaching.ts':Object.freeze(['7c7ac48847b1b2c19a0ce193b15dd11af98162c6466f16c3061ead6d44f4870e']),
 'tests/live/rwt-focus-points-partial.live.spec.ts':Object.freeze(['dc642302c7e3e846506cf49d585673eaa6e123615e2f5c494bf336d5df8fa18e']),
 'tests/unit/accountDeletionCoverage.test.ts':Object.freeze(['0c13e377611f6b257b74c1fe9483c6e3ff505cf865f2dab6042778ccf67021ec']),
 'tests/unit/accountDeletionJourney.test.ts':Object.freeze(['1159dcf647f34580b926bf8fe576a0e9fc86ebf55b772a0e6d92995bdb56d98b']),
 'tests/unit/accountDeletionLocalStack.test.ts':Object.freeze(['a6f33bd51c64e10a13896bc8e8946bce83333890487fa6975db3cda422f16f7e']),
 'tests/unit/helperExecutionEvidence.test.js':Object.freeze(['138ce9a0bb99af3736981bb3e2f2166bb0373533ea5715202bf39730e6156fee']),
 'tests/unit/rwtCoachingBudgetRows1593.test.ts':Object.freeze(['fec66494ebff0eeaf5224d3c7b2483c65d019c3bf380a3eff87776fe73761134']),
 'tests/unit/rwtHarnessFailFast1258.test.ts':Object.freeze(['bc1334f142cd2b3568033cc68f0b3715d3a6b1ae72de604ac1e13da67097977a']),
 'tests/unit/rwtSavedTakeCoaching.test.ts':Object.freeze(['932d3d7ae7ce6fc02aa25233ec700eb9356f40b78d3723e6496f2d05b7635556']),
 'tests/unit/sourceContractEvidence.test.js':Object.freeze(['47ce2be8ef16173ab18ac8874f146e0544eb989cf714eaa17df6eedcab6e13a1']),
});
const PROOF_REFRESH_RELEASE='b744c061d1c98c8e5f7bb0b63a24c7e0f93647f9';
const PROOF_REFRESH_SPECS=new Set(['tests/live/rwt-open-mic-first-session.live.spec.ts','tests/live/rwt-focus-points-partial.live.spec.ts']);
function acceptedSourcePins(release,spec,file){
 const refresh=release===PROOF_REFRESH_RELEASE&&PROOF_REFRESH_SPECS.has(spec)&&Object.hasOwn(REVIEWED_PROOF_REFRESH,file)
  ? REVIEWED_PROOF_REFRESH[file]:[];
 return Object.hasOwn(SOURCE_PINS,file)?[SOURCE_PINS[file],...refresh]:refresh;
}
const SPECS=Object.freeze([
 'rwt-open-mic-first-session.live.spec.ts','rwt-focus-points-session.live.spec.ts',
 'rwt-focus-points-partial.live.spec.ts','rwt-pending-start-navigation.live.spec.ts',
 'rwt-save-retry-recovery.live.spec.ts','rwt-feedback-association-boundaries.live.spec.ts',
 'rwt-abandon-and-two-tabs.live.spec.ts','rwt-adverse-mic-denied.live.spec.ts',
 'rwt-adverse-mic-model.live.spec.ts','rwt-products-navigation.live.spec.ts',
].map(n=>'tests/live/'+n));
const SHA=/^[0-9a-f]{40}$/;
function verify(env=process.env,cwd=process.cwd()){
 const release=env.DIAGNOSTIC_RELEASE||'';
 if(!release)return {kind:'unchanged-workflow-source-binding'};
 if(!SHA.test(release)||!SHA.test(env.GITHUB_SHA||'')||!SPECS.includes(env.DIAGNOSTIC_SPEC)||env.SELECTED_GATE!=='gate-3-dast'||!env.DIAGNOSTIC_GREP?.trim()||(env.COMPARISON_CELL||'none')!=='none'||env.PAID_LAUNCH)throw Error('BOUNDED_RWT_SELECTION_REQUIRED');
 function git(args,binary=false){const r=spawnSync('git',args,{cwd,encoding:binary?null:'utf8',timeout:10000,maxBuffer:1048576});if(r.error||r.status!==0)throw Error('SOURCE_BINDING_UNPROVEN');return r.stdout;}
 // The checked-out source must be the actual job head, not a caller-supplied substitute.
 if(git(['rev-parse','HEAD']).trim()!==env.GITHUB_SHA)throw Error('JOB_SOURCE_DIFFERS');
 git(['merge-base','--is-ancestor',release,env.GITHUB_SHA]);
 const paths=git(['diff','--no-renames','--name-only','-z',release,env.GITHUB_SHA,'--']).split('\0').filter(Boolean);
 for(const p of paths){
  if(p==='.github/workflows/rc-gates.yml'||p.startsWith('tools/cloud-test/'))continue;
  const reviewed=acceptedSourcePins(release,env.DIAGNOSTIC_SPEC,p);
  if(!reviewed.length)throw Error('PRODUCT_OR_LIVE_TEST_SOURCE_DIFFERS');
  if(!reviewed.includes(createHash('sha256').update(git(['show',env.GITHUB_SHA+':'+p],true)).digest('hex')))throw Error('DIAGNOSTIC_TEST_SOURCE_PIN_DIFFERS');
 }
 return {kind:'rwt-diagnostic-source-compatible-not-release-qualification',workflowSha:env.GITHUB_SHA,servedSha:release,changedProofPaths:paths.length};
}
if(require.main===module){try{console.log(JSON.stringify(verify()));}catch(e){console.error('HOLD: '+e.message);process.exitCode=1;}}
module.exports={SPECS,TEST_PINS,INTEGRATION_PINS,acceptedSourcePins,verify};
