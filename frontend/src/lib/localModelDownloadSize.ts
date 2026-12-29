// The default shipping speech model and Focus meaning model are pinned independently; disclosure follows their actual file sizes.
import speechPins from '@/services/transcription/selfHostedAssetPins.json' with { type: 'json' };
import { MEANING_MODEL_TOTAL_BYTES } from '@/services/objective/meaning/meaningAssetPins';
const mb = (bytes: number) => Math.ceil(bytes / 1_000_000);
export const SPEECH_MODEL_DOWNLOAD_MB = mb(speechPins.files.reduce((sum, file) => sum + file.bytes, 0));
export const FOCUS_MEANING_DOWNLOAD_MB = mb(MEANING_MODEL_TOTAL_BYTES);
