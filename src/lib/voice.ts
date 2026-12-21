export type VoiceRecognitionLocale = 'en-IN' | 'hi-IN';

export interface VoiceSupportInfo {
  sttSupported: boolean;
  ttsSupported: boolean;
}

export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error?: string; message?: string }) => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

interface SpeechRecognitionResultAlternativeLike {
  transcript: string;
  confidence?: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionResultAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function getVoiceSupport(): VoiceSupportInfo {
  if (typeof window === 'undefined') {
    return { sttSupported: false, ttsSupported: false };
  }
  return {
    sttSupported: getSpeechRecognitionCtor() !== null,
    ttsSupported: 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance !== 'undefined',
  };
}

export function createSpeechRecognition(locale: VoiceRecognitionLocale): SpeechRecognitionLike | null {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) return null;
  const recognition = new Ctor();
  recognition.lang = locale;
  recognition.continuous = false;
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;
  return recognition;
}

/**
 * Merges a voice transcript cleanly into the editable chat draft so users
 * always review and edit speech input before explicitly clicking Send.
 * Voice recognition NEVER auto-submits or auto-confirms orders.
 */
export function mergeTranscriptDraft(existingDraft: string, spokenTranscript: string): string {
  const spoken = spokenTranscript.replace(/\s+/g, ' ').trim();
  if (!spoken) return existingDraft;
  const base = existingDraft.trim();
  if (!base) return spoken;
  return `${base} ${spoken}`;
}

export function mapSpeechErrorMessage(errorCode?: string): string {
  switch (errorCode) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone access was blocked. Allow microphone permission in your browser (note: embedded preview iframes may restrict mic access—open the app directly in a tab to use voice input).';
    case 'no-speech':
      return 'No speech was detected. Try speaking clearly closer to your microphone, or type your request.';
    case 'audio-capture':
      return 'No working microphone was detected on this device.';
    case 'network':
      return 'Browser speech recognition could not connect. Check your connection or type your message.';
    case 'language-not-supported':
      return 'The selected voice language is not supported in this browser. Switch between English (IN) and Hindi (IN).';
    case 'aborted':
      return 'Voice recording stopped.';
    default:
      return 'Voice input encountered an issue. You can edit the text box or type directly.';
  }
}

export function stripMarkdownForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/^\s*[-*]\s+/gm, '')
    .replace(/₹\s*(\d+)/g, 'rupees $1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectPreferredSpeechLang(text: string, fallback: VoiceRecognitionLocale): VoiceRecognitionLocale {
  if (/[\u0900-\u097F]/.test(text)) return 'hi-IN';
  return fallback;
}

export function speakText(
  text: string,
  locale: VoiceRecognitionLocale,
  onEnd?: () => void,
): boolean {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return false;
  const cleaned = stripMarkdownForSpeech(text);
  if (!cleaned) return false;
  try {
    window.speechSynthesis.cancel();
    const utterance = new window.SpeechSynthesisUtterance(cleaned);
    utterance.lang = detectPreferredSpeechLang(cleaned, locale);
    utterance.rate = 1.0;
    utterance.pitch = 1.0;
    if (onEnd) {
      utterance.onend = onEnd;
      utterance.onerror = onEnd;
    }
    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    onEnd?.();
    return false;
  }
}

export function stopSpeaking(): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Ignore browser cleanup error
  }
}
