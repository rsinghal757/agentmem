import type {
  InferenceModelInfo,
  InferenceProvider,
} from "@/types/inference";

/** Extension point for Chutes (PR 12). Not wired to the live API yet. */
export class ChutesInferenceProvider implements InferenceProvider {
  readonly id = "chutes";
  readonly displayName = "Chutes";
  readonly privacyClass = "remote-attested" as const;
  readonly capabilities = { tools: true, streaming: true } as const;

  async listModels(): Promise<InferenceModelInfo[]> {
    return [];
  }

  createLanguageModel(_modelId: string): never {
    throw new Error(
      "Chutes inference is not implemented yet — enable in a future provider PR",
    );
  }
}