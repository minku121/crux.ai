export const MODEL_OPTIONS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'gemini-3.5-flash-lite', label: 'Crux 1.0 Flash Lite (Fast)' },
  { id: 'gemini-3.5-flash', label: 'Crux 1.0 Flash' },
  { id: 'gemini-3.6-flash', label: 'Crux 1.1 Flash' },
  { id: 'gemini-flash-latest', label: 'Crux Flash 1.2 Latest' },
  { id: 'gemini-pro-latest', label: 'Crux Pro Latest' },
];

export const IMAGE_MODEL_LABELS: Record<string, string> = {
  'gemini-2.5-flash-image': 'Crux Vision 1.0',
  'gemini-3.1-flash-image-preview': 'Crux Vision 1.1',
  'gemini-2.0-flash-exp-image-generation': 'Crux Vision Legacy',
};

export function getModelLabel(modelId?: string): string | undefined {
  if (!modelId) return undefined;
  const match = MODEL_OPTIONS.find((m) => m.id === modelId);
  if (match) return match.label;
  if (IMAGE_MODEL_LABELS[modelId]) return IMAGE_MODEL_LABELS[modelId];
  return 'Crux Model';
}
