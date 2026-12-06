import { GoogleGenAI } from "@google/genai";

const apiKey = process.env.GEMINI_API_KEY || "";
const ai = apiKey
  ? new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    })
  : null;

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

export default async function handler(req: any, res: any) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  try {
    const { audioBase64, mimeType } = req.body || {};
    if (!audioBase64 || typeof audioBase64 !== "string") {
      return res.status(400).json({ error: "Áudio não enviado." });
    }
    if (!ai && !ttsAi) {
      return res.status(503).json({ error: "Transcrição de áudio por IA indisponível sem chave configurada." });
    }

    const cleanBase64 = audioBase64.includes(",") ? audioBase64.split(",")[1] : audioBase64;
    const rawMime = typeof mimeType === "string" ? mimeType.split(";")[0].trim().toLowerCase() : "";
    let safeMime = "audio/webm";
    if (rawMime === "audio/x-wav" || rawMime === "audio/wave") {
      safeMime = "audio/wav";
    } else if (rawMime === "audio/x-m4a" || rawMime === "audio/m4a") {
      safeMime = "audio/mp4";
    } else if (rawMime === "video/webm") {
      safeMime = "audio/webm";
    } else if (rawMime.startsWith("audio/")) {
      safeMime = rawMime;
    }

    const audioPart = {
      inlineData: {
        mimeType: safeMime,
        data: cleanBase64,
      },
    };
    const promptPart = {
      text: "Transcreva exatamente o que foi falado em português brasileiro. Retorne apenas o texto falado, sem aspas nem explicações.",
    };

    const attempts: Array<{ client: NonNullable<typeof ai>; model: string }> = [];
    if (ttsAi) {
      attempts.push({ client: ttsAi, model: "gemini-3.5-transcribe" });
      attempts.push({ client: ttsAi, model: "gemini-4-hydrogen" });
    }
    if (ai) {
      attempts.push({ client: ai, model: "gemini-3.5-transcribe" });
      attempts.push({ client: ai, model: "gemini-4-hydrogen" });
    }

    let lastError: unknown = null;
    for (const attempt of attempts) {
      try {
        const response = await attempt.client.models.generateContent({
          model: attempt.model,
          contents: {
            parts: [audioPart, promptPart],
          },
        });
        const transcript = (response.text || "").trim();
        return res.status(200).json({ text: transcript });
      } catch (err) {
        lastError = err;
      }
    }

    console.error("Erro em /api/voice/transcribe (Vercel):", lastError);
    return res.status(500).json({
      error: "Não consegui entender o áudio agora. Tente falar novamente ou digitar!",
    });
  } catch (error) {
    console.error("Erro em /api/voice/transcribe (Vercel):", error);
    return res.status(500).json({
      error: "Não consegui entender o áudio agora. Tente falar novamente ou digitar!",
    });
  }
}
