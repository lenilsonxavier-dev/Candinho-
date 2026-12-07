// Utilitários para conversa por voz (Microfone e Saída de Áudio / Alto-falante)

export interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

export interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

export interface SpeechRecognitionEventLike extends Event {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

export interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
  message?: string;
}

export interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onstart: ((this: SpeechRecognitionLike, ev: Event) => unknown) | null;
  onresult: ((this: SpeechRecognitionLike, ev: SpeechRecognitionEventLike) => unknown) | null;
  onerror: ((this: SpeechRecognitionLike, ev: SpeechRecognitionErrorEventLike) => unknown) | null;
  onend: ((this: SpeechRecognitionLike, ev: Event) => unknown) | null;
}

export function getSpeechRecognitionConstructor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

/**
 * Remove marcações markdown, URLs e emojis para que a leitura em voz alta
 * soe natural, fluida e agradável para crianças.
 */
export function limparTextoParaFala(rawText: string): string {
  if (!rawText) return "";

  return rawText
    // Remove links markdown [texto](url) -> texto
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1")
    // Remove URLs soltas
    .replace(/https?:\/\/\S+/g, "")
    // Remove linhas horizontais markdown (---, ***)
    .replace(/^\s*[-*_]{3,}\s*$/gm, ". ")
    // Remove cabeçalhos markdown (## Título -> Título.)
    .replace(/^#{1,6}\s+(.+)$/gm, "$1.")
    // Remove prefixo de citação (>)
    .replace(/^\s*>\s?/gm, "")
    // Remove negrito/itálico/crases mantendo o conteúdo
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/__(.*?)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(^|\s)\*([^*\n]+)\*(?=\s|[.,!?;:]|$)/g, "$1$2")
    // Converte marcadores de lista em pausas suaves
    .replace(/^\s*[•*-]\s+/gm, "")
    // Remove emojis e símbolos pictográficos para evitar leitura literal estranha
    .replace(
      /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}\u{200D}]/gu,
      ""
    )
    // Limpa espaços e quebras de linha excessivas
    .replace(/\n{2,}/g, ". ")
    .replace(/\n/g, ", ")
    .replace(/\s{2,}/g, " ")
    .replace(/\.\s*\./g, ".")
    .replace(/,\s*\./g, ".")
    .trim();
}

/**
 * Seleciona a melhor voz em português disponível no navegador.
 */
export function escolherVozPortugues(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  if (!voices || voices.length === 0) return null;

  const ptBrVoices = voices.filter((v) => v.lang.toLowerCase().replace("_", "-") === "pt-br");
  if (ptBrVoices.length > 0) {
    const malePreferred = ptBrVoices.find((v) =>
      /\b(daniel|antonio|antônio|ricardo|felipe|rafael|tiago|thiago|lucas|joao|joão|paulo|bruno|gabriel|pedro|male|masculin)\b/i.test(
        v.name
      )
    );
    if (malePreferred) return malePreferred;

    // Evita selecionar vozes sabidamente femininas (como Google português do Brasil / Luciana / Francisca / Maria)
    const nonFemale = ptBrVoices.find(
      (v) =>
        !/google portugu|luciana|francisca|maria|thalita|vitoria|vitória|fernanda|heloisa|leticia|ana|female/i.test(
          v.name
        )
    );
    return nonFemale || ptBrVoices[0];
  }

  const anyPt = voices.filter((v) => v.lang.toLowerCase().startsWith("pt"));
  return anyPt[0] || null;
}

/**
 * Converte um Blob de áudio para string Base64 (sem o cabeçalho data:...).
 */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const base64 = result.includes(",") ? result.split(",")[1] : result;
      resolve(base64);
    };
    reader.onerror = () => reject(new Error("Falha ao ler áudio gravado"));
    reader.readAsDataURL(blob);
  });
}

/**
 * Detecta se a página está incorporada dentro de um iframe.
 */
export function isInIframe(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

/**
 * Detecta se o site está rodando dentro de um WebView nativo (ex.: WebIntoApp, APK wrapper).
 */
export function isNativeWebView(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;

  const ua = navigator.userAgent || "";
  const isAndroidWebView =
    /\bwv\b/i.test(ua) ||
    /\bWebView\b/i.test(ua) ||
    (/Android/i.test(ua) && /Version\/[\d.]+/i.test(ua) && !/SamsungBrowser/i.test(ua));
  const isIosWebView =
    /(iPhone|iPod|iPad)/i.test(ua) && /AppleWebKit/i.test(ua) && !/Safari/i.test(ua);

  const win = window as unknown as Record<string, unknown>;
  const hasNativeBridge = Boolean(
    win.ReactNativeWebView ||
      win.Android ||
      win.AndroidBridge ||
      win.flutter_inappwebview ||
      (typeof document !== "undefined" && document.referrer.startsWith("android-app://"))
  );

  return isAndroidWebView || isIosWebView || hasNativeBridge;
}

/**
 * Indica se há backend disponível (/api/voice/transcribe) neste host.
 * No GitHub Pages estático não há servidor de transcrição.
 */
export function canUseServerVoiceTranscription(): boolean {
  if (typeof window === "undefined") return false;
  return !window.location.hostname.includes("github.io");
}

/**
 * Detecta se o site está rodando dentro de um WebView (ex.: WebIntoApp, APK wrapper)
 * ou dentro de um iframe, onde a Web Speech API (SpeechRecognition) costuma falhar
 * silenciosamente mesmo após a permissão do microfone ser concedida.
 */
export function isEmbeddedWebViewOrIframe(): boolean {
  return isNativeWebView() || isInIframe();
}

/**
 * Converte amostras Float32 PCM capturadas pela Web Audio API em um Blob WAV 16-bit mono (16 kHz),
 * garantindo gravação compatível mesmo em WebViews onde o MediaRecorder não emite dados.
 */
export function encodeWavPcm16(
  chunks: Float32Array[],
  sourceSampleRate: number,
  targetSampleRate = 16000
): Blob {
  let totalLength = 0;
  for (const chunk of chunks) {
    totalLength += chunk.length;
  }

  const merged = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  const ratio = sourceSampleRate > 0 ? sourceSampleRate / targetSampleRate : 1;
  const outputLength = Math.max(1, Math.floor(merged.length / ratio));
  const downsampled = new Float32Array(outputLength);

  if (ratio <= 1.01) {
    downsampled.set(merged.subarray(0, outputLength));
  } else {
    for (let i = 0; i < outputLength; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = merged[idx] ?? 0;
      const s1 = merged[Math.min(idx + 1, merged.length - 1)] ?? s0;
      downsampled[i] = s0 + (s1 - s0) * frac;
    }
  }

  const dataLength = downsampled.length * 2;
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);

  const writeStr = (pos: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(pos + i, str.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataLength, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM
  view.setUint16(20, 1, true); // Linear PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, targetSampleRate, true);
  view.setUint32(28, targetSampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataLength, true);

  let writePos = 44;
  for (let i = 0; i < downsampled.length; i++) {
    const sample = Math.max(-1, Math.min(1, downsampled[i]));
    view.setInt16(writePos, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    writePos += 2;
  }

  return new Blob([buffer], { type: "audio/wav" });
}

