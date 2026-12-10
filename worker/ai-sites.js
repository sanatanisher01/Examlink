import { fail } from './runtime.js';

const tools = new Map([
  ['chatgpt.com', 'ChatGPT'], ['chat.openai.com', 'ChatGPT'],
  ['gemini.google.com', 'Gemini'], ['claude.ai', 'Claude'], ['copilot.microsoft.com', 'Microsoft Copilot'],
  ['perplexity.ai', 'Perplexity'], ['www.perplexity.ai', 'Perplexity'],
  ['grok.com', 'Grok'], ['chat.deepseek.com', 'DeepSeek'],
  ['meta.ai', 'Meta AI'], ['www.meta.ai', 'Meta AI'],
  ['poe.com', 'Poe'], ['chat.mistral.ai', 'Le Chat'],
  ['notebooklm.google.com', 'NotebookLM'], ['chat.qwen.ai', 'Qwen Chat'],
]);

function hostname(value) {
  const name = typeof value === 'string' ? value.toLowerCase().replace(/\.$/, '') : '';
  if (name.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) {
    fail(400, 'Send an exact public hostname without a URL, path, or wildcard.');
  }
  return name;
}

export function customAiDomains(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 50) fail(400, 'Send up to 50 additional AI hostnames.');
  return [...new Set(value.map(hostname))].sort();
}

export function classifyAiSite(value, domains) {
  const host = hostname(value);
  const tool = tools.get(host) || (domains.includes(host) ? host : null);
  if (!tool) fail(400, 'This hostname is outside the AI tool list for this exam.');
  return { host, tool, reason:tool === 'ChatGPT' ? 'chatgpt_website_opened' : 'ai_website_opened' };
}
