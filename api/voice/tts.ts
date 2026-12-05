import { GoogleGenAI } from "@google/genai";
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

const ttsAudioCache = new Map<string, string>();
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
    if (!ttsAi) {
      return res.status(503).json({ error: "TTS por IA indisponível; usando voz do navegador." });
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
    const cachedBase64 = ttsAudioCache.get(cacheKey);
    if (cachedBase64) {
      return res.status(200).json({
        audioBase64: cachedBase64,
        mimeType: "audio/wav",
      });
    }

    const boyVoiceStyle =
      "Voz infantil masculina autêntica de um menino brasileiro de 9 anos, alegre, animada e curiosa, falando português do Brasil";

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

    let lastError: unknown = null;
    let isQuotaError = false;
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
          const finalBase64 = boyWav.toString("base64");

          if (ttsAudioCache.size >= TTS_CACHE_MAX) {
            const firstKey = ttsAudioCache.keys().next().value;
            if (firstKey) ttsAudioCache.delete(firstKey);
          }
          ttsAudioCache.set(cacheKey, finalBase64);

          return res.status(200).json({
            audioBase64: finalBase64,
            mimeType: "audio/wav",
          });
        }
      } catch (err) {
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED")) {
          isQuotaError = true;
        }
      }
    }

    if (isQuotaError) {
      return res.status(429).json({
        error: "Cota gratuita diária da voz infantil atingida no momento. Para uso contínuo, selecione uma chave com faturamento em Settings > Secrets.",
      });
    }

    console.error("Erro em /api/voice/tts (Vercel):", lastError);
    return res.status(502).json({ error: "Não foi possível gerar a voz do Candinho agora." });
  } catch (error) {
    console.error("Erro em /api/voice/tts (Vercel):", error);
    return res.status(500).json({ error: "Erro ao gerar áudio no servidor." });
  }
}
