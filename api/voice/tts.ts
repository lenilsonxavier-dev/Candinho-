import { GoogleGenAI } from "@google/genai";
import { EdgeTTS, Constants } from "@andresaya/edge-tts";
import { transformarWavParaVozMenino } from "../../src/utils/boyVoiceProcessor.js";

const apiKey = process.env.GEMINI_API_KEY || "";
const ttsAi = apiKey
  ? new GoogleGenAI({
      apiKey,
      apiVersion: "v1beta",
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    })
  : null;

const ttsAudioCache = new Map<string, { audioBase64: string; mimeType: string }>();
const TTS_CACHE_MAX = 80;

export default async function handler(req: any, res: any) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  try {
    const { text } = req.body || {};
    if (!text || typeof text !== "string" || !text.trim()) {
      return res.status(400).json({ error: "Texto é obrigatório para gerar áudio." });
    }

    let cleanText = text.trim();
    if (cleanText.length > 1600) {
      const slice = cleanText.slice(0, 1600);
      const lastPeriod = Math.max(
        slice.lastIndexOf("."),
        slice.lastIndexOf("!"),
        slice.lastIndexOf("?")
      );
      cleanText = lastPeriod > 800 ? slice.slice(0, lastPeriod + 1) : slice;
    }

    const cacheKey = cleanText.toLowerCase();
    const cached = ttsAudioCache.get(cacheKey);
    if (cached) {
      return res.status(200).json(cached);
    }

    // 1. Alternativa 100% gratuita e ilimitada: Edge Neural TTS (voz masculina juvenil alegre e ágil)
    try {
      const edgeTts = new EdgeTTS();
      await edgeTts.synthesize(cleanText, "pt-BR-AntonioNeural", {
        rate: "+22%",
        pitch: "+78Hz",
        outputFormat: Constants.OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3,
      });
      const mp3Buffer = edgeTts.toBuffer();
      if (mp3Buffer && mp3Buffer.length > 0) {
        const payload = {
          audioBase64: mp3Buffer.toString("base64"),
          mimeType: "audio/mpeg",
        };
        if (ttsAudioCache.size >= TTS_CACHE_MAX) {
          const firstKey = ttsAudioCache.keys().next().value;
          if (firstKey) ttsAudioCache.delete(firstKey);
        }
        ttsAudioCache.set(cacheKey, payload);
        return res.status(200).json(payload);
      }
    } catch (edgeErr) {
      console.warn(
        "Edge Neural TTS indisponível (Vercel), tentando fallback:",
        edgeErr instanceof Error ? edgeErr.message : edgeErr
      );
    }

    // 2. Fallback opcional via Gemini TTS
    if (ttsAi) {
      const boyVoiceStyle =
        "Voz alegre, animada, rápida e cheia de entusiasmo de menino brasileiro de 9 anos falando português do Brasil com muita alegria";

      const attempts: Array<{
        model: string;
        config: Record<string, unknown>;
      }> = [
        {
          model: "gemini-3.8-flash-tts",
          config: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: "Puck" },
              },
            },
          },
        },
        {
          model: "gemini-3.8-flash-lite-tts",
          config: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: "Puck" },
              },
            },
          },
        },
      ];

      for (const attempt of attempts) {
        try {
          const response = await ttsAi.models.generateContent({
            model: attempt.model,
            contents: [
              {
                role: "user",
                parts: [
                  {
                    text: cleanText,
                    speechMetadata: {
                      style: boyVoiceStyle,
                    },
                  } as any,
                ],
              },
            ],
            config: attempt.config as any,
          });

          const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
          if (base64Audio) {
            const rawWav = Buffer.from(base64Audio, "base64");
            const boyWav = transformarWavParaVozMenino(rawWav);
            const payload = {
              audioBase64: boyWav.toString("base64"),
              mimeType: "audio/wav",
            };
            if (ttsAudioCache.size >= TTS_CACHE_MAX) {
              const firstKey = ttsAudioCache.keys().next().value;
              if (firstKey) ttsAudioCache.delete(firstKey);
            }
            ttsAudioCache.set(cacheKey, payload);
            return res.status(200).json(payload);
          }
        } catch {
          // continue fallback
        }
      }
    }

    return res.status(503).json({ error: "Serviço de áudio online temporariamente indisponível; usando voz do navegador." });
  } catch (error) {
    console.error("Erro em /api/voice/tts (Vercel):", error);
    return res.status(500).json({ error: "Erro ao gerar áudio no servidor." });
  }
}
