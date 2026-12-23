import type { GenerationInput, ModelEntry } from './model.js';
import type { ModelPort } from './runtime-ports.js';
import type { VisionModel } from './vision-model.js';

/** Use the selected host model by default; an explicitly enabled endpoint overrides images only. */
export function createModelRouter(
  host: {
    catalog(): Promise<ModelEntry[]>;
    resolve(selection: GenerationInput['selection']): unknown;
    visionReady(selection: GenerationInput['selection'] | null): boolean | Promise<boolean>;
    audioReady?(selection: GenerationInput['selection'] | null): boolean | Promise<boolean>;
    generate(input: GenerationInput): ReturnType<ModelPort['generate']>;
  },
  independent: Pick<VisionModel, 'capability' | 'generate'>,
  independentEnabled: () => boolean,
): ModelPort {
  return {
    catalog: () => host.catalog(),
    resolve: (selection) => host.resolve(selection),
    visionReady: (selection) =>
      independentEnabled() ? independent.capability() === 'supported' : host.visionReady(selection),
    audioReady: (selection) => (host.audioReady ? host.audioReady(selection) : false),
    generate: (input: GenerationInput) =>
      (input.screenshot !== undefined ||
        (input.frames?.length ?? 0) > 0 ||
        (input.attachmentImages?.length ?? 0) > 0) &&
      independentEnabled()
        ? independent.generate(input)
        : host.generate(input),
  };
}
