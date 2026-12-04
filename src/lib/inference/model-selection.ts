/** Pick a model id that exists in `models`, trying preferred ids in order. */
export function pickListedModelId(
  models: { id: string }[],
  ...preferredIds: (string | undefined)[]
): string {
  if (models.length === 0) {
    return preferredIds.find((id) => id && id.length > 0) ?? "";
  }

  for (const preferred of preferredIds) {
    if (preferred && models.some((model) => model.id === preferred)) {
      return preferred;
    }
  }

  return models[0]!.id;
}