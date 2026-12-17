import { PRIV_CLOUD_AUDIO, PRIV_STT } from '../sttConstants';

const { TARGET_SAMPLE_RATE_HZ } = PRIV_CLOUD_AUDIO;
const quietTailSamples = Math.round(TARGET_SAMPLE_RATE_HZ * PRIV_STT.LIVE_ENDPOINT_QUIET_SECONDS);
const batchTargetSamples = Math.round(TARGET_SAMPLE_RATE_HZ * PRIV_STT.LIVE_ENDPOINT_BATCH_SECONDS);

/** Wait for a quiet endpoint or the next bounded batch, without editing the audio. */
export function shouldWaitForLiveDecodeEndpoint(freshAudio: Float32Array): boolean {
  if (freshAudio.length >= batchTargetSamples || freshAudio.length < quietTailSamples) return false;
  let squared = 0;
  for (let i = freshAudio.length - quietTailSamples; i < freshAudio.length; i++) squared += freshAudio[i] ** 2;
  return !(Math.sqrt(squared / quietTailSamples) < PRIV_STT.LIVE_ENDPOINT_QUIET_RMS);
}
