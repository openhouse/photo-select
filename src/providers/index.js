export { default as OpenAIProvider } from './openai.js';
export { default as OllamaProvider } from './ollama.js';
export { default as OpenAIBatchProvider } from './openai-batch.js';

const FACTORIES = {
  async anthropic(options) {
    const {default: Anthropic} = await import('./anthropic.js');
    return new Anthropic(options);
  },
  async openai() {
    const m = await import('./openai.js');
    return new m.default();
  },
  async 'openai-batch'() {
    const m = await import('./openai-batch.js');
    return new m.default();
  },
  async deepinfra(options) {
    const m = await import('./deepinfra.js');
    return new m.default(options);
  },
  async xiaomi(options) {
    const m = await import('./xiaomi.js');
    return new m.default(options);
  },
  async ollama() {
    const m = await import('./ollama.js');
    return new m.default();
  },
};

export async function getProvider(name = 'openai', options = {}) {
  const factory = FACTORIES[name];
  if (!factory) {
    throw new Error(`Unknown provider ${name}`);
  }
  return factory(options);
}

// The study path receives prepared groups directly. No production queue is opened.
export async function getStudyTransport(name, options = {}) {
  if (!['openai', 'xiaomi', 'anthropic','google','meta','deepseek','mistral'].includes(name)) throw new Error('Unreviewed study route.');
  const { studyTransport } = await import('./study.js');
  return studyTransport(name, options);
}
