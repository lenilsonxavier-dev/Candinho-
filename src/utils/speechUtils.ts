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
