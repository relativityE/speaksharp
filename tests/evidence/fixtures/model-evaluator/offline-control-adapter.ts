// Deterministic command-integration seam. No model/browser/provider acquisition.
import { createHash } from 'node:crypto';
import { appendFileSync, writeFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import type { AdapterFactory } from '../../../../scripts/model-evaluator/adapter';
export const createAdapter:AdapterFactory=context=>{
  let pcm:Float32Array|null=null,answered=0;
  const note=(step:string)=>{if(typeof context.options.stepLog==='string')appendFileSync(context.options.stepLog,`${context.options.arm}:${step}\n`);};
  return {
    async initialize(){
      note('load');
      if(context.options.initHang)await wait(60_000);
      if(context.options.initFailure)throw new Error('offline_init_failure');
      if(typeof context.options.mutateOwnSourceFile==='string')writeFileSync(context.options.mutateOwnSourceFile,'changed source control');
      return {...context.expected,backend:typeof context.options.observedBackend==='string'?context.options.observedBackend:context.expected.backend};
    },
    async decode(input){note('decode');if(context.options.decodeHang)await wait(60_000);if(context.options.decodeFailure)throw new Error('offline_decode_failure');pcm=input.slice();},
    async finalize(){
      if(!pcm)throw new Error('no_control_input');
      // One answer for each recording in turn; null is a model that gives none.
      const answers=context.options.transcripts as Array<string|null>|undefined,transcript=answers?answers[answered++]:'hello world';
      if(transcript===null||transcript===undefined)throw new Error('offline_no_response');
      return {transcript,inputSha256:createHash('sha256').update(Buffer.from(pcm.buffer,pcm.byteOffset,pcm.byteLength)).digest('hex')};
    },
    async dispose(){note('close');if(context.options.disposeHang)await wait(60_000);if(context.options.disposeFailure)throw new Error('offline_dispose_failure');pcm=null;},
  };
};
