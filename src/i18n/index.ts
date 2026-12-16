import { en } from './en';
import { ja } from './ja';

export type Lang = 'ja' | 'en';
export type MessageKey = keyof typeof ja;
export type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;

const tables: Record<Lang, Record<MessageKey, string>> = { ja, en };

export const translator =
  (lang: Lang): Translate =>
  (key, vars) => {
    let text: string = tables[lang][key];
    if (vars) for (const [k, v] of Object.entries(vars)) text = text.replaceAll(`{${k}}`, String(v));
    return text;
  };

export const isMessageKey = (key: string): key is MessageKey => key in ja;
