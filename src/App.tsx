import React, { useState, useEffect, useRef, useCallback } from "react";
import { 
  Send, 
  Trash2, 
  X,
  Palette,
  CheckCheck,
  Copy,
  Check,
  Share2,
  MessageCircle,
  Mic,
  Volume2,
  VolumeX,
  Square,
  Loader2
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { bibliotecaCultural } from "./data/bibliotecaCultural";
import { resolverMensagemLocalmente, extrairNome } from "./utils/conversationalEngine";
import Typewriter from "./components/Typewriter";
import { PWAInstallButton } from "./components/PWAInstallButton";
import { OfflineIndicator } from "./components/OfflineIndicator";
import {
  SpeechRecognitionLike,
  getSpeechRecognitionConstructor,
  limparTextoParaFala,
  escolherVozPortugues,
  blobToBase64,
  isEmbeddedWebViewOrIframe,
  isNativeWebView,
  isInIframe,
  canUseServerVoiceTranscription,
  encodeWavPcm16
} from "./utils/speechUtils";

interface ImagePayload {
  imagemUrl: string;
  titulo: string;
  credito: string;
}

interface Message {
  id: string;
  text: string;
  sender: "user" | "bot";
  image?: ImagePayload | null;
  timestamp: Date;
  isImageRequested?: boolean; // Controls whether image is revealed
}

// Sugestões removidas para reduzir o tamanho vertical da tela

const getProxiedImageUrl = (url: string) => {
  if (!url) return "";
  
  // Redireciona URLs do GitHub contendo imagens para a pasta local correspondente
  if (url.includes("githubusercontent.com/lenilsonxavier-dev/candinho-3")) {
    if (url.includes("/imagens/")) {
      const parts = url.split("/imagens/");
      return `/imagens/${parts[parts.length - 1]}`;
    }
  }

  if (url.startsWith("/") || url.startsWith("data:")) return url;
  
  // Imgur funciona perfeitamente direto no cliente sem necessidade de proxy
  if (
    url.includes("imgur.com")
  ) {
    return url;
  }
  
  // Se rodar no GitHub Pages (puramente estático), bypassa o proxy de imagem para evitar 404
  if (typeof window !== "undefined" && window.location.hostname.includes("github.io")) {
    return url;
  }
  return `/api/proxy-image?url=${encodeURIComponent(url)}`;
};

export default function App() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [inputValue, setInputValue] = useState("");
  const [isProcessing, setIsProcessing] = useState(false);
  const [modalImage, setModalImage] = useState<ImagePayload | null>(null);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [nomeCrianca, setNomeCrianca] = useState<string>(() => {
    return localStorage.getItem("candinho_nome_crianca") || "";
  });
  const [contextoEmocional, setContextoEmocional] = useState<string | null>(null);
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const [showShareModal, setShowShareModal] = useState(false);
  const [copiedShareLink, setCopiedShareLink] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Voice & Audio states (Microfone, Saída de áudio e Alto-falante)
  const [autoSpeak, setAutoSpeak] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    return localStorage.getItem("candinho_auto_speak") !== "false";
  });
  const [audioVolume, setAudioVolume] = useState<number>(() => {
    if (typeof window === "undefined") return 1;
    const saved = Number(localStorage.getItem("candinho_audio_volume"));
    return !Number.isNaN(saved) && saved >= 0 && saved <= 1 ? saved : 1;
  });
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [loadingAudioMessageId, setLoadingAudioMessageId] = useState<string | null>(null);
  const [voiceState, setVoiceState] = useState<"idle" | "requesting" | "listening" | "transcribing">("idle");
  const [liveTranscript, setLiveTranscript] = useState<string>("");
  const [micLevel, setMicLevel] = useState<number>(0);
  const [micNotice, setMicNotice] = useState<string | null>(null);

  const chatEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const autoSpeakRef = useRef(autoSpeak);
  const audioVolumeRef = useRef(audioVolume);
  const audioCacheRef = useRef<Map<string, string>>(new Map());
  const audioBase64CacheRef = useRef<Map<string, { data: string; mimeType: string }>>(new Map());
  const currentAudioRef = useRef<HTMLAudioElement | null>(null);
  const playerAudioRef = useRef<HTMLAudioElement | null>(null);
  const playbackAudioCtxRef = useRef<AudioContext | null>(null);
  const playbackGainRef = useRef<GainNode | null>(null);
  const playbackSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const speechSessionRef = useRef<number>(0);
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const speechStartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const micCancelledRef = useRef<boolean>(false);
  const micLevelRafRef = useRef<number | null>(null);
  const micLevelTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const recordingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopSafetyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recognitionWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recorderWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pcmProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const pcmSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const pcmGainRef = useRef<GainNode | null>(null);
  const pcmChunksRef = useRef<Float32Array[]>([]);
  const pcmSampleRateRef = useRef<number>(48000);
  const pcmActiveRef = useRef<boolean>(false);
  const switchedToPcmRef = useRef<boolean>(false);
  const liveTranscriptRef = useRef<string>("");
  const handleSendRef = useRef<(text: string) => Promise<void>>(async () => {});

  useEffect(() => {
    autoSpeakRef.current = autoSpeak;
    localStorage.setItem("candinho_auto_speak", String(autoSpeak));
  }, [autoSpeak]);

  useEffect(() => {
    audioVolumeRef.current = audioVolume;
    localStorage.setItem("candinho_audio_volume", String(audioVolume));
    if (currentAudioRef.current) {
      currentAudioRef.current.volume = audioVolume;
    }
    if (playerAudioRef.current) {
      playerAudioRef.current.volume = audioVolume;
    }
    if (playbackGainRef.current) {
      playbackGainRef.current.gain.value = audioVolume;
    }
  }, [audioVolume]);

  // Initial welcome message
  useEffect(() => {
    const nomeSalvo = localStorage.getItem("candinho_nome_crianca") || "";
    if (nomeSalvo) {
      setMessages([
        {
          id: "welcome",
          text: `Olá, **${nomeSalvo}**! Que alegria te ver de novo na minha paleta de descobertas! O que vamos descobrir hoje, meu pequeno artista? 🎨`,
          sender: "bot",
          timestamp: new Date()
        }
      ]);
    } else {
      setMessages([
        {
          id: "welcome",
          text: "Olá! Sou o Candinho, seu amigo artista. O que vamos descobrir hoje? 🎨 Como você se chama?",
          sender: "bot",
          timestamp: new Date()
        }
      ]);
    }
  }, []);

  // Smooth scroll to bottom of chat
  const scrollToBottom = useCallback(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, []);

  useEffect(() => {
    scrollToBottom();
  }, [messages, isProcessing]);

  // Focus typing input automatically whenever processing finishes
  useEffect(() => {
    if (!isProcessing) {
      const timer = setTimeout(() => {
        inputRef.current?.focus();
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [isProcessing]);

  // Preload browser speech synthesis voices & cleanup audio resources on unmount
  useEffect(() => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.getVoices();
      const handleVoicesChanged = () => {
        window.speechSynthesis.getVoices();
      };
      window.speechSynthesis.addEventListener?.("voiceschanged", handleVoicesChanged);
      return () => {
        window.speechSynthesis.removeEventListener?.("voiceschanged", handleVoicesChanged);
      };
    }
  }, []);

  // Desbloqueia Web Audio API, HTMLAudioElement e síntese do navegador sincronamente no clique
  const unlockAudioOnGesture = useCallback(() => {
    if (typeof window === "undefined") return;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        if (!playbackAudioCtxRef.current || playbackAudioCtxRef.current.state === "closed") {
          const ctx = new AudioCtx();
          const gain = ctx.createGain();
          gain.gain.value = audioVolumeRef.current;
          gain.connect(ctx.destination);
          playbackAudioCtxRef.current = ctx;
          playbackGainRef.current = gain;
        }
        if (playbackAudioCtxRef.current.state === "suspended") {
          void playbackAudioCtxRef.current.resume().catch(() => {});
        }
      }
    } catch {
      // ignore
    }
    const SILENT_WAV =
      "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";
    try {
      if (!playerAudioRef.current) {
        const audio = new Audio();
        audio.setAttribute("playsinline", "true");
        playerAudioRef.current = audio;
      }
      const audio = playerAudioRef.current;
      if (!audio.src || audio.paused) {
        audio.src = SILENT_WAV;
        audio.volume = 0;
        const p = audio.play();
        if (p && typeof p.then === "function") {
          p.then(() => {
            if (audio.src === SILENT_WAV) {
              audio.pause();
              audio.currentTime = 0;
            }
            audio.volume = audioVolumeRef.current;
          }).catch(() => {
            audio.volume = audioVolumeRef.current;
          });
        }
      }
    } catch {
      // ignore
    }
    try {
      if ("speechSynthesis" in window) {
        window.speechSynthesis.resume();
      }
    } catch {
      // ignore
    }
  }, []);

  const stopSpeaking = useCallback(() => {
    speechSessionRef.current += 1;
    if (speechStartTimerRef.current) {
      clearTimeout(speechStartTimerRef.current);
      speechStartTimerRef.current = null;
    }
    if (ttsAbortRef.current) {
      ttsAbortRef.current.abort();
      ttsAbortRef.current = null;
    }
    if (playbackSourceRef.current) {
      try {
        playbackSourceRef.current.onended = null;
        playbackSourceRef.current.stop();
        playbackSourceRef.current.disconnect();
      } catch {
        // ignore
      }
      playbackSourceRef.current = null;
    }
    if (currentAudioRef.current) {
      currentAudioRef.current.onended = null;
      currentAudioRef.current.onerror = null;
      currentAudioRef.current.pause();
      currentAudioRef.current.currentTime = 0;
      currentAudioRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    utteranceRef.current = null;
    setSpeakingMessageId(null);
    setLoadingAudioMessageId(null);
  }, []);

  const speakWithBrowserSynthesis = useCallback(
    (messageId: string, cleanText: string, sessionId: number) => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        setSpeakingMessageId(null);
        setLoadingAudioMessageId(null);
        return false;
      }

      try {
        window.speechSynthesis.cancel();
        const voices = window.speechSynthesis.getVoices();
        const ptVoice = escolherVozPortugues(voices);

        // Divide em trechos naturais para evitar cortes em falas longas no navegador
        const rawParts = cleanText.match(/[^.!?]+[.!?]*/g) || [cleanText];
        const chunks: string[] = [];
        let buffer = "";
        for (const part of rawParts) {
          const trimmed = part.trim();
          if (!trimmed) continue;
          if ((buffer + " " + trimmed).trim().length <= 210) {
            buffer = (buffer + " " + trimmed).trim();
          } else {
            if (buffer) chunks.push(buffer);
            buffer = trimmed;
          }
        }
        if (buffer) chunks.push(buffer);
        if (chunks.length === 0) chunks.push(cleanText);

        setLoadingAudioMessageId(null);
        setSpeakingMessageId(messageId);

        let index = 0;
        const speakNextChunk = () => {
          if (speechSessionRef.current !== sessionId) return;
          if (index >= chunks.length) {
            setSpeakingMessageId(null);
            utteranceRef.current = null;
            return;
          }

          const utterance = new SpeechSynthesisUtterance(chunks[index]);
          utterance.lang = "pt-BR";
          if (ptVoice) utterance.voice = ptVoice;
          utterance.rate = 1.22;
          utterance.pitch = 1.0;
          utterance.volume = audioVolumeRef.current;

          utterance.onend = () => {
            if (speechSessionRef.current !== sessionId) return;
            index += 1;
            speakNextChunk();
          };
          utterance.onerror = () => {
            if (speechSessionRef.current !== sessionId) return;
            setSpeakingMessageId(null);
            utteranceRef.current = null;
          };

          utteranceRef.current = utterance;
          window.speechSynthesis.resume();
          window.speechSynthesis.speak(utterance);
        };

        // Pequeno atraso após cancel() evita bug conhecido do Chrome que cancela a fala seguinte
        speechStartTimerRef.current = setTimeout(() => {
          speechStartTimerRef.current = null;
          speakNextChunk();
        }, 60);
        return true;
      } catch (err) {
        console.error("Erro na síntese de voz do navegador:", err);
        setSpeakingMessageId(null);
        setLoadingAudioMessageId(null);
        return false;
      }
    },
    []
  );

  const playCachedAudioUrl = useCallback(
    async (messageId: string, url: string, sessionId: number) => {
      return new Promise<boolean>((resolve) => {
        if (speechSessionRef.current !== sessionId) {
          resolve(false);
          return;
        }
        if (!playerAudioRef.current) {
          const created = new Audio();
          created.setAttribute("playsinline", "true");
          playerAudioRef.current = created;
        }
        const audio = playerAudioRef.current;
        audio.onended = null;
        audio.onerror = null;
        audio.pause();
        audio.src = url;
        audio.currentTime = 0;
        audio.volume = audioVolumeRef.current;
        currentAudioRef.current = audio;

        audio.onended = () => {
          if (currentAudioRef.current === audio) {
            currentAudioRef.current = null;
          }
          if (speechSessionRef.current === sessionId) {
            setSpeakingMessageId(null);
          }
          resolve(true);
        };

        audio.onerror = () => {
          if (currentAudioRef.current === audio) {
            currentAudioRef.current = null;
          }
          resolve(false);
        };

        setLoadingAudioMessageId(null);
        setSpeakingMessageId(messageId);
        audio.play().catch((err) => {
          console.warn("Reprodução direta bloqueada ou falhou, tentando fallback:", err);
          if (currentAudioRef.current === audio) {
            currentAudioRef.current = null;
          }
          resolve(false);
        });
      });
    },
    []
  );

  const playBase64Wav = useCallback(
    async (messageId: string, audioBase64: string, mimeType: string, sessionId: number) => {
      if (speechSessionRef.current !== sessionId) return false;

      const byteChars = atob(audioBase64);
      const byteArray = new Uint8Array(byteChars.length);
      for (let i = 0; i < byteChars.length; i++) {
        byteArray[i] = byteChars.charCodeAt(i);
      }

      // Caminho principal: Web Audio API (desbloqueado no gesto do usuário, funciona após fetch longo e em iframes)
      const ctx = playbackAudioCtxRef.current;
      const gain = playbackGainRef.current;
      if (ctx && gain && ctx.state !== "closed") {
        try {
          if (ctx.state === "suspended") {
            await ctx.resume();
          }
          const copyBuf = byteArray.slice().buffer;
          const decoded = await ctx.decodeAudioData(copyBuf);
          if (speechSessionRef.current !== sessionId) return false;

          const source = ctx.createBufferSource();
          source.buffer = decoded;
          gain.gain.value = audioVolumeRef.current;
          source.connect(gain);
          playbackSourceRef.current = source;

          return await new Promise<boolean>((resolve) => {
            source.onended = () => {
              if (playbackSourceRef.current === source) {
                playbackSourceRef.current = null;
              }
              if (speechSessionRef.current === sessionId) {
                setSpeakingMessageId(null);
              }
              resolve(true);
            };
            setLoadingAudioMessageId(null);
            setSpeakingMessageId(messageId);
            source.start(0);
          });
        } catch (err) {
          console.warn("Web Audio falhou, tentando HTMLAudioElement:", err);
        }
      }

      // Fallback secundário: HTMLAudioElement via Blob URL
      let blobUrl = audioCacheRef.current.get(messageId);
      if (!blobUrl) {
        const wavBlob = new Blob([byteArray], { type: mimeType || "audio/wav" });
        blobUrl = URL.createObjectURL(wavBlob);
        audioCacheRef.current.set(messageId, blobUrl);
      }
      return await playCachedAudioUrl(messageId, blobUrl, sessionId);
    },
    [playCachedAudioUrl]
  );

  const speakMessage = useCallback(
    async (messageId: string, rawText: string) => {
      const cleanText = limparTextoParaFala(rawText);
      if (!cleanText) return;

      stopSpeaking();
      const sessionId = speechSessionRef.current;
      const textCacheKey = cleanText.toLowerCase();

      const cachedAudio = audioBase64CacheRef.current.get(textCacheKey);
      if (cachedAudio) {
        const played = await playBase64Wav(
          messageId,
          cachedAudio.data,
          cachedAudio.mimeType,
          sessionId
        );
        if (!played && speechSessionRef.current === sessionId) {
          speakWithBrowserSynthesis(messageId, cleanText, sessionId);
        }
        return;
      }

      const isStaticHost =
        typeof window !== "undefined" && window.location.hostname.includes("github.io");

      if (!isStaticHost) {
        let timeoutId: ReturnType<typeof setTimeout> | null = null;
        try {
          setLoadingAudioMessageId(messageId);
          const controller = new AbortController();
          ttsAbortRef.current = controller;
          timeoutId = setTimeout(() => controller.abort(), 15000);

          const res = await fetch("/api/voice/tts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: cleanText }),
            signal: controller.signal
          });

          if (timeoutId) clearTimeout(timeoutId);
          if (speechSessionRef.current !== sessionId) return;

          if (res.ok) {
            const data = await res.json();
            if (data.audioBase64) {
              const mime = data.mimeType || "audio/mpeg";
              audioBase64CacheRef.current.set(textCacheKey, {
                data: data.audioBase64,
                mimeType: mime
              });
              const played = await playBase64Wav(
                messageId,
                data.audioBase64,
                mime,
                sessionId
              );
              if (played || speechSessionRef.current !== sessionId) return;
            }
          }
        } catch (err) {
          if (timeoutId) clearTimeout(timeoutId);
          if (speechSessionRef.current !== sessionId) return;
          console.warn("TTS servidor indisponível ou lento, usando voz do navegador:", err);
        } finally {
          if (timeoutId) clearTimeout(timeoutId);
          ttsAbortRef.current = null;
        }
      }

      if (speechSessionRef.current === sessionId) {
        const ok = speakWithBrowserSynthesis(messageId, cleanText, sessionId);
        if (!ok) {
          setToastMessage("Não foi possível reproduzir o áudio neste navegador. 🔇");
          setTimeout(() => setToastMessage(null), 3000);
        }
      }
    },
    [playBase64Wav, speakWithBrowserSynthesis, stopSpeaking]
  );

  const cleanupMicResources = useCallback(() => {
    if (recordingTimeoutRef.current) {
      clearTimeout(recordingTimeoutRef.current);
      recordingTimeoutRef.current = null;
    }
    if (stopSafetyTimerRef.current) {
      clearTimeout(stopSafetyTimerRef.current);
      stopSafetyTimerRef.current = null;
    }
    if (recognitionWatchdogRef.current) {
      clearTimeout(recognitionWatchdogRef.current);
      recognitionWatchdogRef.current = null;
    }
    if (recorderWatchdogRef.current) {
      clearTimeout(recorderWatchdogRef.current);
      recorderWatchdogRef.current = null;
    }
    if (micLevelRafRef.current !== null) {
      cancelAnimationFrame(micLevelRafRef.current);
      micLevelRafRef.current = null;
    }
    if (micLevelTimerRef.current) {
      clearInterval(micLevelTimerRef.current);
      micLevelTimerRef.current = null;
    }
    if (pcmProcessorRef.current) {
      try {
        pcmProcessorRef.current.onaudioprocess = null;
        pcmProcessorRef.current.disconnect();
      } catch {
        // ignore
      }
      pcmProcessorRef.current = null;
    }
    if (pcmSourceRef.current) {
      try {
        pcmSourceRef.current.disconnect();
      } catch {
        // ignore
      }
      pcmSourceRef.current = null;
    }
    if (pcmGainRef.current) {
      try {
        pcmGainRef.current.disconnect();
      } catch {
        // ignore
      }
      pcmGainRef.current = null;
    }
    pcmChunksRef.current = [];
    pcmActiveRef.current = false;
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    setMicLevel(0);
  }, []);

  useEffect(() => {
    return () => {
      stopSpeaking();
      cleanupMicResources();
      audioCacheRef.current.forEach((url) => URL.revokeObjectURL(url));
      audioCacheRef.current.clear();
    };
  }, [cleanupMicResources, stopSpeaking]);

  // Handle Send message
  const handleSend = async (text: string) => {
    const queryText = text.trim();
    if (!queryText || isProcessing) return;

    stopSpeaking();

    // Direct name extraction client-side for immediate state updates & persistence
    const nomeEncontrado = extrairNome(queryText);
    let updatedNome = nomeCrianca;
    if (nomeEncontrado) {
      setNomeCrianca(nomeEncontrado);
      localStorage.setItem("candinho_nome_crianca", nomeEncontrado);
      updatedNome = nomeEncontrado;
    }

    // 1. Add user message
    const userMessage: Message = {
      id: `user-${Date.now()}`,
      text: queryText,
      sender: "user",
      timestamp: new Date()
    };

    setMessages((prev) => [...prev, userMessage]);
    setInputValue("");
    setIsProcessing(true);

    // Verify local structured dictionary immediately (client-side matching guarantee)
    const lowerQuery = queryText.toLowerCase().trim();
    const palavrasEmocionais = [
      'triste', 'ansios', 'raiva', 'angustia', 'chateado', 'chateada', 'magoado', 'magoada',
      'com medo', 'assustado', 'assustada', 'tristeza', 'ansiedade', 'nervoso', 'nervosa',
      'chorei', 'chorando', 'sozinho', 'sozinha', 'solitario', 'solitaria', 'ruim'
    ];
    const isEmotionalQuery = palavrasEmocionais.some(palavra => lowerQuery.includes(palavra));
    const containsArtKeywords = 
      lowerQuery.includes("desenho") ||
      lowerQuery.includes("pintura") ||
      lowerQuery.includes("esboço") ||
      lowerQuery.includes("esboco") ||
      lowerQuery.includes("arte") ||
      lowerQuery.includes("danca") ||
      lowerQuery.includes("dança") ||
      lowerQuery.includes("música") ||
      lowerQuery.includes("musica") ||
      lowerQuery.includes("poema") ||
      lowerQuery.includes("poesia") ||
      lowerQuery.includes("quem foi") ||
      lowerQuery.includes("mostre") ||
      lowerQuery.includes("mostra");

    let novoContexto = contextoEmocional;
    if (isEmotionalQuery) {
      novoContexto = "true";
    } else if (containsArtKeywords) {
      novoContexto = null;
    }

    const localResult = resolverMensagemLocalmente(queryText, bibliotecaCultural);
    const isArtistMatched = !!localResult?.matchedKey;

    if (localResult?.matchedKey === "tristeza" || localResult?.matchedKey === "angustia" || localResult?.matchedKey === "raiva" || localResult?.matchedKey === "ansiedade") {
      novoContexto = "true";
    }
    setContextoEmocional(novoContexto);

    try {
      const response = await fetch("/api/groq", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ 
          mensagem: queryText,
          nomeCrianca: updatedNome,
          historico: [...messages, userMessage].map(m => ({ sender: m.sender, text: m.text })),
          contextoEmocional: novoContexto
        })
      });

      if (!response.ok) {
        throw new Error("Erro na comunicação");
      }

      const data = await response.json();

      // Update name if the server discovered it or corrected it
      if (data.nomeCrianca && data.nomeCrianca !== updatedNome) {
        setNomeCrianca(data.nomeCrianca);
        localStorage.setItem("candinho_nome_crianca", data.nomeCrianca);
      }

      const containsImageKeywords = 
        queryText.toLowerCase().includes("mostra") ||
        queryText.toLowerCase().includes("mostre") ||
        queryText.toLowerCase().includes("ver") ||
        queryText.toLowerCase().includes("veja") ||
        queryText.toLowerCase().includes("imagem") ||
        queryText.toLowerCase().includes("foto") ||
        queryText.toLowerCase().includes("quadro") ||
        queryText.toLowerCase().includes("pintura") ||
        queryText.toLowerCase().includes("desenho") ||
        queryText.toLowerCase().includes("ilustra") ||
        queryText.toLowerCase().includes("esboço") ||
        queryText.toLowerCase().includes("esboco") ||
        queryText.toLowerCase().includes("arte") ||
        queryText.toLowerCase().includes("dança") ||
        queryText.toLowerCase().includes("danca") ||
        queryText.toLowerCase().includes("samba") ||
        queryText.toLowerCase().includes("poema") ||
        queryText.toLowerCase().includes("poesia") ||
        queryText.toLowerCase().includes("verso") ||
        queryText.toLowerCase().includes("literatura") ||
        queryText.toLowerCase().includes("música") ||
        queryText.toLowerCase().includes("musica") ||
        queryText.toLowerCase().includes("teatro") ||
        queryText.toLowerCase().includes("palco") ||
        queryText.toLowerCase().includes("piada") ||
        queryText.toLowerCase().includes("charada") ||
        queryText.toLowerCase().includes("curiosidade") ||
        queryText.toLowerCase().includes("sabia que");

      const lowerQuery = queryText.toLowerCase().trim();
      const isComoOrPorqueQuery = 
        lowerQuery.startsWith("como") || 
        lowerQuery.startsWith("por que") || 
        lowerQuery.startsWith("porque") || 
        lowerQuery.startsWith("porquê");

      // Auto-display image if the message is for a structured artist (local or backend)
      const shouldAutoShowImage = containsImageKeywords || isArtistMatched || !!data.matchedKey || isComoOrPorqueQuery;

      // Clean local result custom text if child's name was extracted client-side but not server-side
      let replyToShow = data.reply || localResult?.reply || "Ops! Minhas tintas secaram. Pode repetir? 🎨";
      if (nomeEncontrado && !data.nomeCrianca && localResult) {
        replyToShow = `Que espetáculo de nome, **${nomeEncontrado}**! 🎨 Que alegria gigante ter você aqui comigo na minha paleta de descobertas! ✨\n\n${replyToShow}`;
      }

      // 2. Add Candinho response
      const botMessage: Message = {
        id: `bot-${Date.now()}`,
        // Use backend reply, with local structured reply as a perfect fallback
        text: replyToShow,
        sender: "bot",
        image: data.image ? {
          imagemUrl: data.image.imagemUrl,
          titulo: data.image.titulo || "Obra de arte",
          credito: data.image.credito || "Wikimedia Commons"
        } : (localResult?.image ? {
          imagemUrl: localResult.image.imagemUrl,
          titulo: localResult.image.titulo || "Obra de arte",
          credito: localResult.image.credito || "Wikimedia Commons"
        } : null),
        timestamp: new Date(),
        isImageRequested: shouldAutoShowImage // Controls lazy-loading under demand
      };

      setMessages((prev) => [...prev, botMessage]);
      if (autoSpeakRef.current) {
        void speakMessage(botMessage.id, botMessage.text);
      }
    } catch (error) {
      console.error(error);
      let fallbackText = localResult?.reply || "Ops! Minha paleta bagunçou. Pode repetir? 🎨";
      if (nomeEncontrado && localResult) {
        fallbackText = `Que espetáculo de nome, **${nomeEncontrado}**! 🎨 Que alegria gigante ter você aqui comigo na minha paleta de descobertas! ✨\n\n${fallbackText}`;
      }

      const containsImageKeywords = 
        queryText.toLowerCase().includes("mostra") ||
        queryText.toLowerCase().includes("mostre") ||
        queryText.toLowerCase().includes("ver") ||
        queryText.toLowerCase().includes("veja") ||
        queryText.toLowerCase().includes("imagem") ||
        queryText.toLowerCase().includes("foto") ||
        queryText.toLowerCase().includes("quadro") ||
        queryText.toLowerCase().includes("pintura") ||
        queryText.toLowerCase().includes("desenho") ||
        queryText.toLowerCase().includes("ilustra") ||
        queryText.toLowerCase().includes("esboço") ||
        queryText.toLowerCase().includes("esboco") ||
        queryText.toLowerCase().includes("arte") ||
        queryText.toLowerCase().includes("dança") ||
        queryText.toLowerCase().includes("danca") ||
        queryText.toLowerCase().includes("samba") ||
        queryText.toLowerCase().includes("poema") ||
        queryText.toLowerCase().includes("poesia") ||
        queryText.toLowerCase().includes("verso") ||
        queryText.toLowerCase().includes("literatura") ||
        queryText.toLowerCase().includes("música") ||
        queryText.toLowerCase().includes("musica") ||
        queryText.toLowerCase().includes("teatro") ||
        queryText.toLowerCase().includes("palco") ||
        queryText.toLowerCase().includes("piada") ||
        queryText.toLowerCase().includes("charada") ||
        queryText.toLowerCase().includes("curiosidade") ||
        queryText.toLowerCase().includes("sabia que");

      const isComoOrPorqueQueryCatch = 
        queryText.toLowerCase().trim().startsWith("como") || 
        queryText.toLowerCase().trim().startsWith("por que") || 
        queryText.toLowerCase().trim().startsWith("porque") || 
        queryText.toLowerCase().trim().startsWith("porquê");

      const shouldAutoShowImage = containsImageKeywords || isArtistMatched || !!localResult?.matchedKey || isComoOrPorqueQueryCatch;

      const errorMessage: Message = {
        id: `error-${Date.now()}`,
        text: fallbackText,
        sender: "bot",
        image: localResult?.image ? {
          imagemUrl: localResult.image.imagemUrl,
          titulo: localResult.image.titulo || "Obra de arte",
          credito: localResult.image.credito || "Wikimedia Commons"
        } : null,
        timestamp: new Date(),
        isImageRequested: shouldAutoShowImage
      };
      setMessages((prev) => [...prev, errorMessage]);
      if (autoSpeakRef.current) {
        void speakMessage(errorMessage.id, errorMessage.text);
      }
    } finally {
      setIsProcessing(false);
    }
  };

  handleSendRef.current = handleSend;

  const handleKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      unlockAudioOnGesture();
      void handleSend(inputValue);
    }
  };

  const handleRequestImage = (messageId: string) => {
    setMessages((prev) =>
      prev.map((msg) =>
        msg.id === messageId ? { ...msg, isImageRequested: true } : msg
      )
    );
  };

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 3000);
  }, []);

  const copyTextSafely = useCallback(async (text: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fallback para iframes onde navigator.clipboard pode ser bloqueado
      }
    }
    try {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      textarea.style.pointerEvents = "none";
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(textarea);
      return ok;
    } catch {
      return false;
    }
  }, []);

  const handleCopyResponse = async (id: string, text: string) => {
    const ok = await copyTextSafely(text);
    if (ok) {
      setCopiedMessageId(id);
      showToast("Resposta copiada para a área de transferência! 📋");
      setTimeout(() => {
        setCopiedMessageId((prev) => (prev === id ? null : prev));
      }, 2500);
    } else {
      showToast("Não foi possível copiar automaticamente. 😕");
    }
  };

  const getShareUrl = () => {
    if (typeof window !== "undefined" && window.location.href) {
      return window.location.href;
    }
    return "https://lenilsonxavier-dev.github.io/candinho-3";
  };

  const handleShareLink = async () => {
    const url = getShareUrl();
    const shareData = {
      title: "Candinho - Seu amigo artista",
      text: "Converse com o Candinho e descubra o mundo da arte de forma simples e divertida! 🎨✨",
      url: url
    };

    if (navigator.share && typeof navigator.canShare === "function" && navigator.canShare(shareData)) {
      try {
        await navigator.share(shareData);
        return;
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          setShowShareModal(true);
        }
        return;
      }
    }

    const copied = await copyTextSafely(url);
    if (copied) {
      setCopiedShareLink(true);
      showToast("Link copiado com sucesso! 🔗");
      setTimeout(() => setCopiedShareLink(false), 3000);
    }
    setShowShareModal(true);
  };

  const handleCopyShareLinkDirect = async () => {
    const ok = await copyTextSafely(getShareUrl());
    if (ok) {
      setCopiedShareLink(true);
      showToast("Link copiado para a área de transferência! 🔗");
      setTimeout(() => setCopiedShareLink(false), 2500);
    } else {
      showToast("Não foi possível copiar o link automaticamente. 😕");
    }
  };

  const clearChat = () => {
    setShowResetConfirm(true);
  };

  const confirmReset = () => {
    stopSpeaking();
    audioCacheRef.current.forEach((url) => URL.revokeObjectURL(url));
    audioCacheRef.current.clear();
    localStorage.removeItem("candinho_nome_crianca");
    setNomeCrianca("");
    setMessages([
      {
        id: "welcome-reset",
        text: "Olá! Sou o Candinho, seu amigo artista. O que vamos descobrir hoje? 🎨 Como você se chama?",
        sender: "bot",
        timestamp: new Date()
      }
    ]);
    setShowResetConfirm(false);
  };

  const toggleAutoSpeak = () => {
    unlockAudioOnGesture();
    const nextValue = !autoSpeak;
    setAutoSpeak(nextValue);
    if (!nextValue) {
      stopSpeaking();
      showToast("Saída de áudio silenciada. Você ainda pode clicar em 'Ouvir' quando quiser! 🔇");
    } else {
      showToast("Saída de áudio ativada! O Candinho vai responder falando com você! 🔊");
    }
  };

  const reportMicIssue = useCallback(
    (msg: string) => {
      setMicNotice(msg);
      showToast(msg);
    },
    [showToast]
  );

  const transcribeRecordedBlob = useCallback(
    async (recordedBlob: Blob) => {
      if (recordedBlob.size < 250) {
        setVoiceState("idle");
        reportMicIssue("Áudio muito curtinho! Tente falar um pouco mais perto do microfone. 🎤");
        return;
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 20000);
      try {
        setVoiceState("transcribing");
        const audioBase64 = await blobToBase64(recordedBlob);
        const res = await fetch("/api/voice/transcribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            audioBase64,
            mimeType: recordedBlob.type || "audio/webm"
          }),
          signal: controller.signal
        });

        if (!res.ok) {
          throw new Error("Erro na transcrição");
        }
        const data = await res.json();
        const transcript = (data.text || "").trim();
        setVoiceState("idle");
        setLiveTranscript("");

        if (transcript) {
          setMicNotice(null);
          void handleSendRef.current(transcript);
        } else {
          reportMicIssue("Não entendi o que você disse. Tente falar pertinho do microfone! 🎤");
        }
      } catch (err) {
        console.error("Erro ao transcrever voz:", err);
        setVoiceState("idle");
        setLiveTranscript("");
        reportMicIssue("Não consegui entender o áudio agora. Tente novamente ou digite! ✏️");
      } finally {
        clearTimeout(timeoutId);
      }
    },
    [reportMicIssue]
  );

  const stopVoiceInput = useCallback(
    (cancel = false) => {
      micCancelledRef.current = cancel;
      if (recognitionWatchdogRef.current) {
        clearTimeout(recognitionWatchdogRef.current);
        recognitionWatchdogRef.current = null;
      }
      if (recorderWatchdogRef.current) {
        clearTimeout(recorderWatchdogRef.current);
        recorderWatchdogRef.current = null;
      }

      const activeRecognition = recognitionRef.current;
      if (activeRecognition) {
        try {
          if (cancel) {
            activeRecognition.abort();
          } else {
            activeRecognition.stop();
          }
        } catch {
          // ignore
        }
        recognitionRef.current = null;
      }

      if (pcmActiveRef.current) {
        const capturedChunks = pcmChunksRef.current.slice();
        const sampleRate = pcmSampleRateRef.current || 48000;
        cleanupMicResources();

        if (cancel) {
          liveTranscriptRef.current = "";
          setVoiceState("idle");
          setLiveTranscript("");
          return;
        }

        const wavBlob = encodeWavPcm16(capturedChunks, sampleRate);
        void transcribeRecordedBlob(wavBlob);
        return;
      }

      const activeRecorder = mediaRecorderRef.current;
      if (activeRecorder && activeRecorder.state !== "inactive") {
        try {
          if (!cancel && typeof activeRecorder.requestData === "function") {
            activeRecorder.requestData();
          }
        } catch {
          // ignore
        }
        try {
          activeRecorder.stop();
        } catch {
          // ignore
        }
      }

      if (cancel) {
        cleanupMicResources();
        liveTranscriptRef.current = "";
        setVoiceState("idle");
        setLiveTranscript("");
        return;
      }

      // Garantia contra travamento caso onend/onstop não dispare em alguns navegadores/WebViews
      if (stopSafetyTimerRef.current) {
        clearTimeout(stopSafetyTimerRef.current);
      }
      stopSafetyTimerRef.current = setTimeout(() => {
        stopSafetyTimerRef.current = null;
        if (!mediaRecorderRef.current || mediaRecorderRef.current.state === "inactive") {
          cleanupMicResources();
          const pendingText = liveTranscriptRef.current.trim();
          liveTranscriptRef.current = "";
          setLiveTranscript("");
          setVoiceState((prev) => (prev === "listening" || prev === "requesting" ? "idle" : prev));
          if (pendingText) {
            void handleSendRef.current(pendingText);
          }
        }
      }, 650);
    },
    [cleanupMicResources, transcribeRecordedBlob]
  );

  const startWavPcmCapture = useCallback(
    async (stream: MediaStream) => {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) {
          throw new Error("AudioContext indisponível");
        }

        if (audioContextRef.current) {
          await audioContextRef.current.close().catch(() => {});
          audioContextRef.current = null;
        }

        const ctx = new AudioCtx();
        if (ctx.state === "suspended") {
          await ctx.resume().catch(() => {});
        }
        audioContextRef.current = ctx;
        pcmSampleRateRef.current = ctx.sampleRate || 48000;
        pcmChunksRef.current = [];
        pcmActiveRef.current = true;

        const source = ctx.createMediaStreamSource(stream);
        const processor = ctx.createScriptProcessor(4096, 1, 1);
        const zeroGain = ctx.createGain();
        zeroGain.gain.value = 0;

        pcmSourceRef.current = source;
        pcmProcessorRef.current = processor;
        pcmGainRef.current = zeroGain;

        processor.onaudioprocess = (event) => {
          if (!pcmActiveRef.current || micCancelledRef.current) return;
          const input = event.inputBuffer.getChannelData(0);
          pcmChunksRef.current.push(new Float32Array(input));

          let sumSq = 0;
          for (let i = 0; i < input.length; i++) {
            sumSq += input[i] * input[i];
          }
          const rms = Math.sqrt(sumSq / Math.max(1, input.length));
          setMicLevel(Math.min(100, Math.round(rms * 450)));
        };

        source.connect(processor);
        processor.connect(zeroGain);
        zeroGain.connect(ctx.destination);

        setVoiceState("listening");
        setLiveTranscript("");

        if (recordingTimeoutRef.current) {
          clearTimeout(recordingTimeoutRef.current);
        }
        recordingTimeoutRef.current = setTimeout(() => {
          if (pcmActiveRef.current) {
            stopVoiceInput(false);
          }
        }, 20000);
        return true;
      } catch (err) {
        console.error("Falha na captura PCM WAV:", err);
        cleanupMicResources();
        setVoiceState("idle");
        reportMicIssue("Não foi possível capturar áudio neste aparelho. Tente digitar! ✏️");
        return false;
      }
    },
    [cleanupMicResources, reportMicIssue, stopVoiceInput]
  );

  const startMediaRecorderVoice = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      reportMicIssue(
        "Este WebView ou iframe não disponibilizou o microfone (verifique HTTPS e permissão de Microfone). 🎤"
      );
      setVoiceState("idle");
      return;
    }

    micCancelledRef.current = false;
    switchedToPcmRef.current = false;
    setMicNotice(null);
    setVoiceState("requesting");

    const embeddedEnv = isEmbeddedWebViewOrIframe();
    const requestMicWithTimeout = (constraints: MediaStreamConstraints) =>
      new Promise<MediaStream>((resolve, reject) => {
        const timer = setTimeout(() => {
          const timeoutErr = new Error("Tempo esgotado aguardando permissão do microfone");
          timeoutErr.name = "MicPermissionTimeoutError";
          reject(timeoutErr);
        }, 8000);

        navigator.mediaDevices
          .getUserMedia(constraints)
          .then((s) => {
            clearTimeout(timer);
            resolve(s);
          })
          .catch((e) => {
            clearTimeout(timer);
            reject(e);
          });
      });

    try {
      // IMPORTANTE: Chama getUserMedia sincronamente (zero await antes!) para preservar o gesto do usuário no WebView/iframe
      let stream: MediaStream;
      if (embeddedEnv) {
        stream = await requestMicWithTimeout({ audio: true });
      } else {
        try {
          stream = await requestMicWithTimeout({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true
            }
          });
        } catch (constraintErr) {
          const errName = (constraintErr as { name?: string })?.name || "";
          if (
            errName === "NotAllowedError" ||
            errName === "PermissionDeniedError" ||
            errName === "MicPermissionTimeoutError"
          ) {
            throw constraintErr;
          }
          stream = await requestMicWithTimeout({ audio: true });
        }
      }

      if (micCancelledRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        setVoiceState("idle");
        return;
      }

      stream.getAudioTracks().forEach((track) => {
        track.enabled = true;
      });
      mediaStreamRef.current = stream;

      // Se MediaRecorder não existir (alguns WebViews antigos), usa captura PCM WAV direta
      if (typeof MediaRecorder === "undefined") {
        await startWavPcmCapture(stream);
        return;
      }

      // Em navegador normal, usa AnalyserNode para barra de volume; em WebView evita competir com MediaRecorder no stream
      if (!embeddedEnv) {
        try {
          const AudioCtx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
          if (AudioCtx) {
            const ctx = new AudioCtx();
            audioContextRef.current = ctx;
            const source = ctx.createMediaStreamSource(stream);
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 256;
            source.connect(analyser);
            const dataArray = new Uint8Array(analyser.frequencyBinCount);
            const updateLevel = () => {
              if (!audioContextRef.current) return;
              analyser.getByteFrequencyData(dataArray);
              const avg = dataArray.reduce((sum, v) => sum + v, 0) / dataArray.length;
              setMicLevel(Math.min(100, Math.round((avg / 128) * 100)));
              micLevelRafRef.current = requestAnimationFrame(updateLevel);
            };
            updateLevel();
          }
        } catch {
          // Segue normalmente mesmo sem visualizador de nível
        }
      } else {
        let pulseStep = 0;
        micLevelTimerRef.current = setInterval(() => {
          pulseStep = (pulseStep + 1) % 6;
          setMicLevel(28 + pulseStep * 9);
        }, 180);
      }

      const preferredTypes = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/mp4",
        "audio/aac",
        "audio/ogg"
      ];
      const mimeType =
        preferredTypes.find(
          (t) => typeof MediaRecorder.isTypeSupported === "function" && MediaRecorder.isTypeSupported(t)
        ) || "";

      let recorder: MediaRecorder;
      try {
        recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      } catch {
        recorder = new MediaRecorder(stream);
      }

      audioChunksRef.current = [];
      mediaRecorderRef.current = recorder;
      liveTranscriptRef.current = "";
      setVoiceState("listening");
      setLiveTranscript("");

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data);
          if (recorderWatchdogRef.current) {
            clearTimeout(recorderWatchdogRef.current);
            recorderWatchdogRef.current = null;
          }
          if (embeddedEnv) {
            setMicLevel((prev) => (prev > 65 ? 45 : 75));
          }
        }
      };

      recorder.onerror = () => {
        if (!switchedToPcmRef.current && !micCancelledRef.current && mediaStreamRef.current) {
          switchedToPcmRef.current = true;
          mediaRecorderRef.current = null;
          void startWavPcmCapture(mediaStreamRef.current);
        }
      };

      recorder.onstop = async () => {
        if (switchedToPcmRef.current) {
          mediaRecorderRef.current = null;
          return;
        }

        cleanupMicResources();
        mediaRecorderRef.current = null;

        if (micCancelledRef.current) {
          setVoiceState("idle");
          setLiveTranscript("");
          return;
        }

        const recordedBlob = new Blob(audioChunksRef.current, {
          type: recorder.mimeType || "audio/webm"
        });
        audioChunksRef.current = [];

        await transcribeRecordedBlob(recordedBlob);
      };

      try {
        recorder.start(250);
      } catch {
        // Alguns WebViews não aceitam timeslice em start()
        recorder.start();
      }

      // Watchdog para Android WebView: se MediaRecorder não emitir nenhum áudio em 1.6s, troca para PCM WAV no mesmo stream
      recorderWatchdogRef.current = setTimeout(() => {
        recorderWatchdogRef.current = null;
        if (
          audioChunksRef.current.length === 0 &&
          !micCancelledRef.current &&
          mediaStreamRef.current &&
          mediaRecorderRef.current === recorder
        ) {
          switchedToPcmRef.current = true;
          if (micLevelTimerRef.current) {
            clearInterval(micLevelTimerRef.current);
            micLevelTimerRef.current = null;
          }
          try {
            if (recorder.state !== "inactive") {
              recorder.stop();
            }
          } catch {
            // ignore
          }
          mediaRecorderRef.current = null;
          void startWavPcmCapture(mediaStreamRef.current);
        }
      }, 1600);

      recordingTimeoutRef.current = setTimeout(() => {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state === "recording") {
          mediaRecorderRef.current.stop();
        }
      }, 20000);
    } catch (err) {
      console.error("Erro ao acessar microfone:", err);
      cleanupMicResources();
      setVoiceState("idle");
      const errName = (err as { name?: string })?.name || "";
      if (errName === "MicPermissionTimeoutError") {
        reportMicIssue(
          "O aplicativo não respondeu ao pedido do microfone. Verifique a permissão de Microfone nas opções do WebIntoApp! 🎤"
        );
      } else if (errName === "NotAllowedError" || errName === "PermissionDeniedError" || errName === "SecurityError") {
        if (isInIframe() && !isNativeWebView()) {
          reportMicIssue(
            "O microfone foi bloqueado pelo iframe. Para funcionar aqui, o site pai precisa incluir allow='microphone' no iframe! 🎤"
          );
        } else {
          reportMicIssue(
            "O WebView bloqueou o microfone. Ative a permissão de Microfone/Áudio no WebIntoApp e nas permissões do app no celular! 🎤"
          );
        }
      } else if (errName === "NotFoundError" || errName === "DevicesNotFoundError") {
        reportMicIssue("Nenhum microfone foi encontrado neste aparelho. 🎤");
      } else if (errName === "NotReadableError" || errName === "TrackStartError") {
        reportMicIssue("O microfone está ocupado por outro app. Feche-o e tente de novo! 🎤");
      } else {
        reportMicIssue("Preciso da sua permissão no microfone para te ouvir! 🎤");
      }
    }
  }, [cleanupMicResources, reportMicIssue, startWavPcmCapture, transcribeRecordedBlob]);

  const startBrowserSpeechRecognition = useCallback(
    (SpeechRec: new () => SpeechRecognitionLike) => {
      try {
        const recognition = new SpeechRec();
        recognition.lang = "pt-BR";
        recognition.continuous = false;
        recognition.interimResults = true;
        recognition.maxAlternatives = 1;

        const startedAt = Date.now();
        let finalTranscript = "";
        let latestInterim = "";
        let switchedToFallback = false;
        let didStart = false;

        recognitionRef.current = recognition;
        liveTranscriptRef.current = "";
        setMicNotice(null);
        setVoiceState("listening");
        setLiveTranscript("");

        recognitionWatchdogRef.current = setTimeout(() => {
          recognitionWatchdogRef.current = null;
          if (!didStart && !micCancelledRef.current && recognitionRef.current === recognition) {
            switchedToFallback = true;
            try {
              recognition.abort();
            } catch {
              // ignore
            }
            recognitionRef.current = null;
            if (canUseServerVoiceTranscription()) {
              void startMediaRecorderVoice();
            } else {
              setVoiceState("idle");
              reportMicIssue("O reconhecimento de voz não respondeu neste ambiente. Tente digitar! ✏️");
            }
          }
        }, 1500);

        recognition.onstart = () => {
          didStart = true;
          if (recognitionWatchdogRef.current) {
            clearTimeout(recognitionWatchdogRef.current);
            recognitionWatchdogRef.current = null;
          }
        };

        recognition.onresult = (event) => {
          didStart = true;
          let interim = "";
          for (let i = event.resultIndex; i < event.results.length; i++) {
            const piece = event.results[i][0]?.transcript || "";
            if (event.results[i].isFinal) {
              finalTranscript += piece + " ";
            } else {
              interim += piece;
            }
          }
          latestInterim = interim;
          const combined = (finalTranscript + interim).trim();
          liveTranscriptRef.current = combined;
          setLiveTranscript(combined);
        };

        recognition.onerror = (event) => {
          if (recognitionWatchdogRef.current) {
            clearTimeout(recognitionWatchdogRef.current);
            recognitionWatchdogRef.current = null;
          }
          const errCode = event.error;
          if (errCode === "aborted" && micCancelledRef.current) return;

          if (
            canUseServerVoiceTranscription() &&
            (errCode === "network" ||
              errCode === "service-not-allowed" ||
              errCode === "language-not-supported" ||
              errCode === "audio-capture" ||
              errCode === "aborted")
          ) {
            switchedToFallback = true;
            recognitionRef.current = null;
            void startMediaRecorderVoice();
            return;
          }

          if (errCode === "not-allowed") {
            reportMicIssue("Permita o acesso ao microfone para falar com o Candinho! 🎤");
          } else if (errCode === "no-speech") {
            reportMicIssue("Não ouvi nenhuma palavrinha. Toque no microfone e tente de novo! 🎤");
          } else {
            reportMicIssue("Não foi possível usar o microfone agora. Tente novamente! 🎤");
          }
        };

        recognition.onend = () => {
          if (recognitionWatchdogRef.current) {
            clearTimeout(recognitionWatchdogRef.current);
            recognitionWatchdogRef.current = null;
          }
          if (stopSafetyTimerRef.current) {
            clearTimeout(stopSafetyTimerRef.current);
            stopSafetyTimerRef.current = null;
          }
          if (switchedToFallback) return;
          recognitionRef.current = null;

          const textToSend = (finalTranscript || latestInterim || liveTranscriptRef.current).trim();
          liveTranscriptRef.current = "";
          setLiveTranscript("");

          if (
            !micCancelledRef.current &&
            !textToSend &&
            Date.now() - startedAt < 1200 &&
            canUseServerVoiceTranscription() &&
            typeof navigator !== "undefined" &&
            Boolean(navigator.mediaDevices?.getUserMedia)
          ) {
            void startMediaRecorderVoice();
            return;
          }

          setVoiceState("idle");

          if (!micCancelledRef.current && textToSend) {
            void handleSendRef.current(textToSend);
          }
        };

        recognition.start();
      } catch (err) {
        console.warn("SpeechRecognition falhou ao iniciar, usando gravador:", err);
        if (recognitionWatchdogRef.current) {
          clearTimeout(recognitionWatchdogRef.current);
          recognitionWatchdogRef.current = null;
        }
        recognitionRef.current = null;
        if (canUseServerVoiceTranscription()) {
          void startMediaRecorderVoice();
        } else {
          setVoiceState("idle");
          reportMicIssue("Não foi possível ativar o microfone neste navegador. 🎤");
        }
      }
    },
    [reportMicIssue, startMediaRecorderVoice]
  );

  const handleToggleMic = () => {
    if (isProcessing || voiceState === "transcribing") return;

    if (voiceState === "listening" || voiceState === "requesting") {
      unlockAudioOnGesture();
      stopVoiceInput(voiceState === "requesting");
      return;
    }

    stopSpeaking();
    micCancelledRef.current = false;
    setMicNotice(null);

    const SpeechRec = getSpeechRecognitionConstructor();
    const hasServerTranscribe = canUseServerVoiceTranscription();
    const hasGetUserMedia =
      typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);

    // Em WebView nativo (WebIntoApp) ou iframe com servidor ativo, inicia getUserMedia diretamente no gesto do clique
    if (isNativeWebView() || (isInIframe() && hasServerTranscribe)) {
      if (hasGetUserMedia && hasServerTranscribe) {
        void startMediaRecorderVoice();
      } else if (SpeechRec) {
        startBrowserSpeechRecognition(SpeechRec);
      } else {
        void startMediaRecorderVoice();
      }
      return;
    }

    if (SpeechRec) {
      startBrowserSpeechRecognition(SpeechRec);
      return;
    }

    if (hasServerTranscribe) {
      void startMediaRecorderVoice();
    } else {
      reportMicIssue("Este navegador não suporta reconhecimento de voz aqui. Tente pelo Chrome ou digite! ✏️");
    }
  };

  return (
    <div className="min-h-screen p-3 sm:p-6 flex flex-col items-center justify-start overflow-y-auto overflow-x-hidden font-sans transition-colors duration-500 bg-[linear-gradient(135deg,_#1a1a2e_0%,_#16213e_100%)]">
      
      {/* Main Beautiful Container */}
      <div className="w-full max-w-[800px] rounded-[24px] sm:rounded-[30px] p-3.5 sm:p-[25px] shadow-[0_15px_50px_rgba(0,0,0,0.6)] flex flex-col my-auto transition-all duration-500 border bg-[rgba(22,_33,_62,_0.95)] backdrop-blur-[15px] border-[rgba(255,_215,_0,_0.2)]">
        
        {/* Header with Audio Output toggle, Share and Reset */}
        <header className="flex items-center justify-between gap-2 sm:gap-4 mb-3 sm:mb-4 pb-3 sm:pb-[15px] border-b-2 border-[#e94560] transition-colors">
          <div className="flex items-center gap-3 sm:gap-4 min-w-0">
            <img 
              src="https://i.imgur.com/fnMYS0Z.png" 
              alt="Candinho" 
              className="w-[50px] h-[50px] sm:w-[70px] sm:h-[70px] rounded-full object-cover border-2 border-[#ffd700] animate-float flex-shrink-0 transition-all"
              referrerPolicy="no-referrer"
            />
            <div className="min-w-0">
              <h1 className="text-base sm:text-xl font-bold text-white leading-tight truncate flex items-center gap-2">
                Candinho
              </h1>
              <p className="italic opacity-90 text-xs mt-0.5 truncate text-[#ffd700]">
                {nomeCrianca ? `Conversando com ${nomeCrianca} 🧑‍🎨` : "Seu amigo artista 🎨"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <PWAInstallButton />
            <button
              type="button"
              onClick={toggleAutoSpeak}
              aria-pressed={autoSpeak}
              aria-label={autoSpeak ? "Desativar saída de áudio automática" : "Ativar saída de áudio automática"}
              className={`min-h-[40px] px-2.5 sm:px-3 py-1.5 rounded-xl transition-all flex items-center gap-1.5 text-xs border cursor-pointer font-semibold whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffd700] ${
                autoSpeak
                  ? "bg-[#ffd700] text-slate-900 border-[#ffd700] hover:bg-yellow-300 shadow-sm"
                  : "bg-slate-800/80 text-slate-300 border-slate-700 hover:bg-slate-700 hover:text-white"
              }`}
              title={autoSpeak ? "Saída de áudio ligada (clique para silenciar)" : "Saída de áudio desligada (clique para ligar)"}
            >
              {autoSpeak ? <Volume2 size={15} /> : <VolumeX size={15} />}
              <span className="hidden sm:inline">{autoSpeak ? "Voz ligada" : "Sem som"}</span>
            </button>
            <button 
              type="button"
              onClick={handleShareLink}
              className="min-h-[40px] px-2.5 sm:px-3 py-1.5 rounded-xl bg-slate-800/80 hover:bg-[#ffd700] hover:text-slate-900 transition-all text-slate-300 flex items-center gap-1.5 text-xs border border-slate-700 cursor-pointer font-medium whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffd700]"
              title="Compartilhar link do Candinho"
              aria-label="Compartilhar link do Candinho"
            >
              <Share2 size={14} />
              <span className="hidden md:inline">Compartilhar link</span>
            </button>
            <button 
              type="button"
              onClick={clearChat}
              className="min-h-[40px] px-2.5 sm:px-3 py-1.5 rounded-xl bg-slate-800/80 hover:bg-rose-500 hover:text-white transition-all text-slate-300 flex items-center gap-1.5 text-xs border border-slate-700 cursor-pointer font-medium whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffd700]"
              title="Recomeçar conversa"
              aria-label="Recomeçar conversa"
            >
              <Trash2 size={14} />
              <span className="hidden md:inline">Recomeçar</span>
            </button>
          </div>
        </header>

        {/* Custom scrollbar Chat area with optimized height */}
        <div 
          id="chat"
          className="h-[300px] sm:h-[380px] md:h-[400px] overflow-y-auto p-3 sm:p-5 rounded-[20px] mb-4 sm:mb-5 flex flex-col gap-3 sm:gap-[15px] scroll-behavior-smooth custom-scrollbar transition-colors bg-[rgba(15,_52,_96,_0.4)]"
        >
          <AnimatePresence initial={false}>
            {messages.map((msg, idx) => {
              const isLatestBotMessage = idx === messages.length - 1;
              return (
                <div
                  key={msg.id}
                  className={`flex flex-col max-w-[92%] sm:max-w-[85%] ${
                    msg.sender === "user" ? "self-end" : "self-start"
                  }`}
                >
                  <div
                    className={`msg p-[10px_14px] sm:p-[12px_18px] rounded-[20px] text-sm sm:text-base leading-[1.5] shadow-md transition-all duration-300 ${
                      msg.sender === "user" 
                        ? "bg-[#4834d4] text-white rounded-br-[4px] self-end"
                        : "bg-[#686de0] text-white rounded-bl-[4px] self-start"
                    }`}
                  >
                    {msg.sender === "bot" ? (
                      <div className="bot-message-wrapper flex items-start gap-2.5 sm:gap-[15px]">
                        <img 
                          src="https://i.imgur.com/UDl1c5j.png" 
                          alt="Bot icon" 
                          className="bot-icon w-[40px] h-[40px] sm:w-[50px] sm:h-[50px] md:w-[55px] md:h-[55px] rounded-full object-cover mt-1 flex-shrink-0"
                          referrerPolicy="no-referrer"
                        />
                        <div className="bot-text flex-1 min-w-0">
                          {isLatestBotMessage ? (
                            <Typewriter text={msg.text} onFinished={scrollToBottom} />
                          ) : (
                            <p className="whitespace-pre-line">{msg.text}</p>
                          )}
                          
                          {/* Bot Message Action Toolbar: Alto-falante em todas as mensagens e Copiar/Ilustração nas respostas */}
                          <div className="mt-3 pt-2 border-t border-indigo-400/30 flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  unlockAudioOnGesture();
                                  if (speakingMessageId === msg.id || loadingAudioMessageId === msg.id) {
                                    stopSpeaking();
                                  } else {
                                    void speakMessage(msg.id, msg.text);
                                  }
                                }}
                                className={`min-h-[34px] px-3 py-1 rounded-full text-[11px] sm:text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer shadow-sm whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffd700] ${
                                  speakingMessageId === msg.id
                                    ? "bg-[#ffd700] text-slate-900 font-bold"
                                    : loadingAudioMessageId === msg.id
                                    ? "bg-indigo-800 text-[#ffd700] border border-[#ffd700]/40"
                                    : "bg-indigo-900/60 hover:bg-[#ffd700] hover:text-slate-900 text-indigo-100 border border-indigo-300/30"
                                }`}
                                title={
                                  speakingMessageId === msg.id
                                    ? "Parar leitura no alto-falante"
                                    : "Ouvir Candinho falar no alto-falante"
                                }
                                aria-label={
                                  speakingMessageId === msg.id
                                    ? "Parar áudio desta mensagem"
                                    : "Ouvir esta mensagem no alto-falante"
                                }
                              >
                                {loadingAudioMessageId === msg.id ? (
                                  <>
                                    <Loader2 size={13} className="animate-spin" />
                                    <span>Preparando voz...</span>
                                  </>
                                ) : speakingMessageId === msg.id ? (
                                  <>
                                    <Square size={12} fill="currentColor" />
                                    <span>Parar áudio</span>
                                  </>
                                ) : (
                                  <>
                                    <Volume2 size={13} />
                                    <span>Ouvir</span>
                                  </>
                                )}
                              </button>

                              {msg.id !== "welcome" && msg.id !== "welcome-reset" && (
                                <button
                                  type="button"
                                  onClick={() => handleCopyResponse(msg.id, msg.text)}
                                  className={`min-h-[34px] px-3 py-1 rounded-full text-[11px] sm:text-xs font-medium transition-all flex items-center gap-1.5 cursor-pointer shadow-sm whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffd700] ${
                                    copiedMessageId === msg.id 
                                      ? "bg-emerald-500 text-white font-bold" 
                                      : "bg-indigo-900/60 hover:bg-indigo-800 text-indigo-100 border border-indigo-300/30 hover:text-white"
                                  }`}
                                  title="Copiar resposta do Candinho"
                                >
                                  {copiedMessageId === msg.id ? (
                                    <>
                                      <Check size={12} className="text-white" />
                                      <span>Copiado!</span>
                                    </>
                                  ) : (
                                    <>
                                      <Copy size={12} />
                                      <span>Copiar resposta</span>
                                    </>
                                  )}
                                </button>
                              )}
                            </div>

                            {/* Display "Ver Ilustração/Obra 🖼️" button under message if image exists and wasn't loaded */}
                            {msg.image && !msg.isImageRequested && (
                              <button
                                type="button"
                                onClick={() => handleRequestImage(msg.id)}
                                className="min-h-[34px] bg-[#ffd700] hover:bg-yellow-300 text-slate-900 px-3 py-1 rounded-full text-[11px] sm:text-xs font-bold transition-all shadow hover:scale-105 cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                              >
                                <Palette size={12} />
                                <span>Ver Ilustração/Obra 🖼️</span>
                              </button>
                            )}
                          </div>

                          {/* Renders image inline under request */}
                          {msg.image && msg.isImageRequested && (
                            <div className="mt-3 pt-2.5 border-t border-indigo-400/30">
                              <img 
                                src={getProxiedImageUrl(msg.image.imagemUrl)} 
                                alt={msg.image.titulo}
                                className="bot-image mt-[10px] sm:mt-[15px] max-w-full rounded-[15px] cursor-pointer transition-transform duration-300 hover:scale-[1.02] max-h-[220px] sm:max-h-[300px] object-contain block mx-auto shadow-md"
                                onClick={() => setModalImage(msg.image || null)}
                                referrerPolicy="no-referrer"
                              />
                              <div className="image-credit text-[0.6rem] sm:text-[0.65rem] text-[#ffd700] mt-[5px] text-center opacity-80 font-medium whitespace-normal break-all">
                                📷 Fonte: {msg.image.credito || 'Wikimedia Commons'}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-col">
                        <span>{msg.text}</span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {/* Loading animator matching */}
            {isProcessing && (
              <div className="self-start max-w-[92%] sm:max-w-[85%]">
                <div className="msg bot p-[10px_14px] sm:p-[12px_18px] rounded-[20px] rounded-bl-[4px] text-sm sm:text-base leading-[1.5] shadow-md bg-[#686de0] text-white">
                  <div className="bot-message-wrapper flex items-start gap-2.5 sm:gap-[15px]">
                    <img 
                      src="https://i.imgur.com/UDl1c5j.png" 
                      alt="Bot icon" 
                      className="bot-icon w-[40px] h-[40px] sm:w-[50px] sm:h-[50px] md:w-[55px] md:h-[55px] rounded-full object-cover mt-1 flex-shrink-0"
                      referrerPolicy="no-referrer"
                    />
                    <div className="bot-text flex-1 py-2 sm:py-3 min-w-0">
                      <span className="italic opacity-80 font-medium text-xs sm:text-sm">Candinho está escolhendo as cores da tela... 🎨</span>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </AnimatePresence>
          <div ref={chatEndRef} />
        </div>

        {/* Audio Output Bar when Candinho is speaking */}
        {(speakingMessageId || loadingAudioMessageId) && (
          <div className="mb-3 px-3.5 py-2.5 rounded-2xl bg-[rgba(15,_52,_96,_0.65)] border border-[#ffd700]/35 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-xs sm:text-sm text-white font-medium">
              <Volume2 size={16} className="text-[#ffd700] shrink-0" />
              <span>
                {loadingAudioMessageId
                  ? "Candinho está preparando a voz..."
                  : "Candinho está falando no alto-falante"}
              </span>
            </div>
            <div className="flex items-center gap-3 ml-auto">
              <label className="flex items-center gap-2 text-xs text-slate-200 whitespace-nowrap">
                <span>Volume: {Math.round(audioVolume * 100)}%</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.1}
                  value={audioVolume}
                  onChange={(e) => setAudioVolume(Number(e.target.value))}
                  className="w-20 sm:w-24 accent-[#ffd700] cursor-pointer"
                  aria-label="Volume da saída de áudio"
                />
              </label>
              <button
                type="button"
                onClick={stopSpeaking}
                className="min-h-[34px] px-3 py-1 rounded-xl bg-[#e94560] hover:bg-[#d6344d] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Square size={11} fill="currentColor" />
                <span>Parar</span>
              </button>
            </div>
          </div>
        )}

        {/* Inline Microphone Error / Permission Notice (always visible even inside iframes/WebViews) */}
        {micNotice && voiceState === "idle" && (
          <div className="mb-3 px-3.5 py-2.5 rounded-2xl bg-amber-500/15 border border-amber-400/50 flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 min-w-0 flex-1 text-xs sm:text-sm text-amber-100 font-medium">
              <Mic size={15} className="text-amber-300 shrink-0" />
              <span className="leading-snug">{micNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => setMicNotice(null)}
              aria-label="Fechar aviso do microfone"
              className="p-1 rounded-lg text-amber-200 hover:bg-amber-500/20 cursor-pointer shrink-0"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {/* Live Microphone Status Bar */}
        {voiceState !== "idle" && (
          <div className="mb-3 px-3.5 py-2.5 rounded-2xl bg-[#e94560]/15 border border-[#e94560]/60 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              {voiceState === "transcribing" || voiceState === "requesting" ? (
                <Loader2 size={16} className="text-[#ffd700] animate-spin shrink-0" />
              ) : (
                <Mic size={16} className="text-[#e94560] shrink-0" />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-xs sm:text-sm text-white font-semibold truncate">
                  {voiceState === "requesting"
                    ? "Abrindo microfone..."
                    : voiceState === "transcribing"
                    ? "Entendendo sua voz..."
                    : liveTranscript
                    ? `“${liveTranscript}”`
                    : "Ouvindo você falar... Pode falar!"}
                </p>
                {voiceState === "listening" && micLevel > 0 && (
                  <div className="mt-1.5 h-1.5 w-full max-w-[180px] rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-[#ffd700] transition-transform duration-100 origin-left"
                      style={{ transform: `scaleX(${Math.max(0.08, micLevel / 100)})` }}
                    />
                  </div>
                )}
              </div>
            </div>
            {(voiceState === "listening" || voiceState === "requesting") && (
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => stopVoiceInput(true)}
                  className="min-h-[34px] px-3 py-1 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <X size={13} />
                  <span>Cancelar</span>
                </button>
                {voiceState === "listening" && (
                  <button
                    type="button"
                    onClick={() => {
                      unlockAudioOnGesture();
                      stopVoiceInput(false);
                    }}
                    className="min-h-[34px] px-3 py-1 rounded-xl bg-[#e94560] hover:bg-[#d6344d] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <Square size={11} fill="currentColor" />
                    <span>Enviar voz</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Input Area with Microphone, Text Box and Send */}
        <div className="input-area flex items-center gap-2 sm:gap-2.5 w-full">
          <button
            type="button"
            onClick={handleToggleMic}
            disabled={isProcessing || voiceState === "transcribing"}
            aria-label={voiceState === "listening" ? "Parar gravação do microfone" : "Conversar usando o microfone"}
            aria-pressed={voiceState === "listening"}
            title={
              voiceState === "listening"
                ? "Parar e enviar fala"
                : voiceState === "requesting"
                ? "Cancelar abertura do microfone"
                : "Falar com o Candinho pelo microfone"
            }
            className={`min-w-[44px] min-h-[44px] sm:min-w-[50px] sm:min-h-[50px] rounded-full flex items-center justify-center transition-all cursor-pointer shrink-0 border-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffd700] disabled:opacity-50 ${
              voiceState === "listening"
                ? "bg-[#e94560] text-white border-white/60 shadow-[0_0_16px_rgba(233,69,96,0.6)]"
                : voiceState === "transcribing" || voiceState === "requesting"
                ? "bg-slate-800 text-[#ffd700] border-[#ffd700]/50"
                : "bg-slate-800/90 hover:bg-[#ffd700] text-[#ffd700] hover:text-slate-900 border-[#ffd700]/50"
            }`}
          >
            {voiceState === "transcribing" || voiceState === "requesting" ? (
              <Loader2 size={20} className="animate-spin" />
            ) : voiceState === "listening" ? (
              <Square size={17} fill="currentColor" />
            ) : (
              <Mic size={20} />
            )}
          </button>

          <input 
            ref={inputRef}
            type="text" 
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={handleKeyPress}
            placeholder={
              voiceState === "listening"
                ? "Ouvindo você falar..."
                : voiceState === "requesting"
                ? "Abrindo microfone..."
                : "Pergunte ou toque no microfone..."
            }
            disabled={isProcessing || voiceState !== "idle"}
            autoComplete="off"
            className="flex-1 min-w-0 min-h-[44px] sm:min-h-[50px] px-4 sm:px-6 py-2.5 border-2 border-[#e94560] rounded-[30px] bg-[rgba(255,255,255,0.05)] text-white text-sm sm:text-base outline-none focus:border-[#ffd700] focus:bg-[rgba(255,255,255,0.1)] transition-all placeholder-slate-400 disabled:opacity-60"
          />
          <button 
            type="button"
            onClick={() => {
              unlockAudioOnGesture();
              void handleSend(inputValue);
            }}
            disabled={!inputValue.trim() || isProcessing || voiceState !== "idle"}
            className="min-h-[44px] sm:min-h-[50px] bg-[#e94560] text-white border-none px-4 sm:px-[28px] rounded-[30px] font-bold cursor-pointer hover:bg-[#d6344d] transition-colors disabled:opacity-50 flex items-center justify-center gap-1.5 select-none shrink-0 whitespace-nowrap text-sm sm:text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffd700]"
          >
            <span>Enviar</span>
            <Send size={15} />
          </button>
        </div>

      </div>

      {/* Amplified Lightbox Modal to replace default alerts/tabs */}
      {modalImage && (
        <div 
          id="imgModal" 
          className="fixed inset-0 bg-black/95 z-50 flex flex-col justify-center items-center cursor-pointer p-4" 
          onClick={() => setModalImage(null)}
        >
          <button
            type="button"
            onClick={() => setModalImage(null)}
            className="absolute top-4 right-4 bg-slate-800/80 hover:bg-[#e94560] p-2.5 rounded-full text-white transition-all border border-slate-700 cursor-pointer"
          >
            <X size={20} />
          </button>
          
          <div className="max-w-4xl w-full flex flex-col items-center">
            <img 
              src={getProxiedImageUrl(modalImage.imagemUrl)} 
              alt={modalImage.titulo}
              className="max-h-[80vh] max-w-full rounded-[10px] object-contain shadow-2xl border-2 border-[#ffd700]/30"
              referrerPolicy="no-referrer"
            />
            <div className="mt-4 text-center bg-slate-900/90 py-3 px-6 rounded-2xl border border-yellow-500/20 max-w-xl">
              <h3 className="text-[#ffd700] font-bold text-lg leading-snug">
                {modalImage.titulo}
              </h3>
              {modalImage.credito && (
                <p className="text-gray-400 text-xs mt-1">
                  📷 Fonte: {modalImage.credito}
                </p>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Custom Confirmation Modal for Resetting the Chat (to bypass iframe blocks on window.confirm) */}
      {showResetConfirm && (
        <div 
          className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex justify-center items-center p-4"
          onClick={() => setShowResetConfirm(false)}
        >
          <div 
            className="w-full max-w-md bg-[#16213e] rounded-[24px] p-6 shadow-2xl border border-[#ffd700]/30 text-center relative"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto w-16 h-16 rounded-full bg-slate-800/60 flex items-center justify-center text-3xl mb-4">
              🎨
            </div>
            <h3 className="text-white font-bold text-xl mb-2">Recomeçar conversa?</h3>
            <p className="text-gray-300 text-sm mb-6">
              Deseja recomeçar a conversa com o Candinho? Isso limpará o histórico atual de mensagens e esquecerá o seu nome cadastrado. 🧹
            </p>
            <div className="flex gap-3 justify-center">
              <button
                type="button"
                onClick={() => setShowResetConfirm(false)}
                className="px-5 py-2.5 rounded-full text-white bg-slate-800/80 hover:bg-slate-700 transition-all font-semibold text-sm cursor-pointer border border-slate-700 min-w-[100px]"
              >
                Voltar
              </button>
              <button
                type="button"
                onClick={confirmReset}
                className="px-5 py-2.5 rounded-full text-white bg-[#e94560] hover:bg-[#d6344d] transition-all font-semibold text-sm cursor-pointer min-w-[100px] shadow-lg shadow-rose-950/40"
              >
                Recomeçar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Share Modal */}
      {showShareModal && (
        <div 
          className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex justify-center items-center p-4 animate-fade-in"
          onClick={() => setShowShareModal(false)}
        >
          <div 
            className="w-full max-w-md bg-[#16213e] rounded-[24px] p-5 sm:p-6 shadow-2xl border border-[#ffd700]/30 text-center relative"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setShowShareModal(false)}
              className="absolute top-4 right-4 bg-slate-800/80 hover:bg-rose-500 p-1.5 rounded-full text-white transition-all border border-slate-700 cursor-pointer"
              title="Fechar"
            >
              <X size={16} />
            </button>

            <div className="mx-auto w-14 h-14 rounded-full bg-slate-800/80 border border-[#ffd700]/40 flex items-center justify-center text-2xl mb-3 shadow-md">
              🎨
            </div>

            <h3 className="text-white font-bold text-lg sm:text-xl mb-1">Compartilhar o Candinho</h3>
            <p className="text-gray-300 text-xs sm:text-sm mb-4">
              Compartilhe o link com seus amigos, professores ou colegas para descobrirem o mundo da arte juntos! ✨
            </p>

            <div className="bg-slate-900/90 rounded-2xl p-2.5 sm:p-3 border border-slate-700 mb-4 flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={getShareUrl()}
                className="bg-transparent text-gray-200 text-xs flex-1 outline-none truncate select-all px-1 font-mono"
              />
              <button
                type="button"
                onClick={handleCopyShareLinkDirect}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all flex items-center gap-1.5 shrink-0 cursor-pointer ${
                  copiedShareLink
                    ? "bg-emerald-500 text-white"
                    : "bg-[#ffd700] hover:bg-yellow-300 text-slate-900"
                }`}
              >
                {copiedShareLink ? (
                  <>
                    <Check size={13} />
                    <span>Copiado!</span>
                  </>
                ) : (
                  <>
                    <Copy size={13} />
                    <span>Copiar</span>
                  </>
                )}
              </button>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5 justify-center">
              <a
                href={`https://api.whatsapp.com/send?text=${encodeURIComponent("Venha conversar e aprender sobre arte com o Candinho! 🎨 " + getShareUrl())}`}
                target="_blank"
                rel="noopener noreferrer"
                className="px-4 py-2.5 rounded-full text-white bg-[#25D366] hover:bg-[#20bd5a] transition-all font-semibold text-xs sm:text-sm flex items-center justify-center gap-2 shadow-md cursor-pointer"
              >
                <MessageCircle size={16} />
                <span>WhatsApp</span>
              </a>
              <button
                type="button"
                onClick={() => setShowShareModal(false)}
                className="px-5 py-2.5 rounded-full text-white bg-slate-800/80 hover:bg-slate-700 transition-all font-semibold text-xs sm:text-sm border border-slate-700 cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Toast Notification */}
      <AnimatePresence>
        {toastMessage && (
          <motion.div
            initial={{ opacity: 0, y: 20, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.95 }}
            className="fixed bottom-6 z-50 pointer-events-none bg-[#16213e]/95 border border-[#ffd700]/50 text-white px-4 py-2.5 rounded-full shadow-2xl flex items-center gap-2 text-xs sm:text-sm font-medium backdrop-blur-md"
          >
            <CheckCheck size={16} className="text-emerald-400" />
            <span>{toastMessage}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Offline Indicator */}
      <OfflineIndicator />

      {/* Footer */}
      <footer className="text-center text-[0.72rem] text-slate-500 mt-4 flex items-center justify-center gap-1 select-none">
        <span>Candinho 2.0 — Criado com carinho para inspirar jovens alunos de artes!</span>
      </footer>

    </div>
  );
}
