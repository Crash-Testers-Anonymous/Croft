export interface SynthesizeResult {
  audio: Buffer;
  contentType: string;
}

export interface TtsEngine {
  synthesize(text: string, voiceId: string | undefined): Promise<SynthesizeResult>;
}
