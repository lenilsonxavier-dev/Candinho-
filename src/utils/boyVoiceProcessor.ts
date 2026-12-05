/**
 * Ajusta um arquivo WAV (PCM 16-bit mono) para soar como uma voz infantil masculina
 * (~9 anos) preservando a velocidade natural da fala usando WSOLA + reamostragem.
 *
 * Ao esticar no tempo pelo fator `pitchFactor` com preservação de fase (WSOLA)
 * e reamostrar de volta à duração original, tanto a frequência fundamental quanto
 * os formantes sobem suavemente (~+3.7 semitons), mantendo a fala nítida e natural.
 */
export function transformarWavParaVozMenino(
  wavBuffer: Buffer,
  pitchFactor = 1.24
): Buffer {
  // Valida cabeçalho RIFF/WAVE PCM 16-bit mono mínimo
  if (
    wavBuffer.length < 44 ||
    wavBuffer.toString("ascii", 0, 4) !== "RIFF" ||
    wavBuffer.toString("ascii", 8, 12) !== "WAVE"
  ) {
    return wavBuffer;
  }

  // Localiza o chunk "fmt " e o chunk "data" com segurança
  let offset = 12;
  let audioFormat = 1;
  let numChannels = 1;
  let sampleRate = 24000;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= wavBuffer.length) {
    const chunkId = wavBuffer.toString("ascii", offset, offset + 4);
    const chunkSize = wavBuffer.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;

    if (chunkId === "fmt " && bodyStart + 16 <= wavBuffer.length) {
      audioFormat = wavBuffer.readUInt16LE(bodyStart);
      numChannels = wavBuffer.readUInt16LE(bodyStart + 2);
      sampleRate = wavBuffer.readUInt32LE(bodyStart + 4);
      bitsPerSample = wavBuffer.readUInt16LE(bodyStart + 14);
    } else if (chunkId === "data") {
      dataOffset = bodyStart;
      dataSize = Math.min(chunkSize, wavBuffer.length - bodyStart);
      break;
    }

    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (
    audioFormat !== 1 ||
    numChannels !== 1 ||
    bitsPerSample !== 16 ||
    dataOffset < 0 ||
    dataSize < 2048
  ) {
    return wavBuffer;
  }

  const numSamples = Math.floor(dataSize / 2);
  const input = new Int16Array(numSamples);
  for (let i = 0; i < numSamples; i++) {
    input[i] = wavBuffer.readInt16LE(dataOffset + i * 2);
  }

  // Passo 1: Time-stretch WSOLA pelo fator pitchFactor (mantém timbre sem acelerar)
  const stretchedLen = Math.round(numSamples * pitchFactor);
  const stretched = new Float32Array(stretchedLen);

  const winSize = Math.max(480, Math.round(sampleRate * 0.036)); // ~36ms
  const overlap = Math.round(winSize * 0.25); // ~9ms
  const synHop = winSize - overlap;
  const searchRadius = Math.round(sampleRate * 0.012); // ±12ms

  // Copia o primeiro bloco diretamente
  const firstLen = Math.min(winSize, numSamples, stretchedLen);
  for (let i = 0; i < firstLen; i++) {
    stretched[i] = input[i];
  }

  let outPos = synHop;
  let prevInEnd = winSize;

  while (outPos + winSize < stretchedLen) {
    const targetInPos = Math.round(outPos / pitchFactor);
    const naturalInPos = prevInEnd - overlap;

    // Busca melhor alinhamento de fase próximo à posição alvo
    const minCand = Math.max(0, targetInPos - searchRadius);
    const maxCand = Math.min(numSamples - winSize - 1, targetInPos + searchRadius);

    let bestInPos = Math.max(0, Math.min(numSamples - winSize - 1, naturalInPos));
    if (maxCand >= minCand) {
      let bestSad = Infinity;
      // Passo de 2 amostras na busca acelera ~2x mantendo precisão de fase
      for (let cand = minCand; cand <= maxCand; cand += 2) {
        let sad = 0;
        for (let j = 0; j < overlap; j += 2) {
          const diff = stretched[outPos + j] - input[cand + j];
          sad += diff < 0 ? -diff : diff;
          if (sad >= bestSad) break;
        }
        if (sad < bestSad) {
          bestSad = sad;
          bestInPos = cand;
        }
      }
    }

    // Crossfade linear (Hann suave) na região de sobreposição
    for (let j = 0; j < overlap; j++) {
      const alpha = 0.5 * (1 - Math.cos((Math.PI * j) / overlap));
      stretched[outPos + j] =
        stretched[outPos + j] * (1 - alpha) + input[bestInPos + j] * alpha;
    }

    // Copia restante do bloco
    for (let j = overlap; j < winSize; j++) {
      stretched[outPos + j] = input[bestInPos + j];
    }

    prevInEnd = bestInPos + winSize;
    outPos += synHop;
  }

  // Passo 2: Reamostra de stretchedLen de volta para numSamples (sobe pitch + formantes mantendo duração 1.0x)
  const outputWav = Buffer.alloc(44 + numSamples * 2);
  outputWav.write("RIFF", 0, 4, "ascii");
  outputWav.writeUInt32LE(36 + numSamples * 2, 4);
  outputWav.write("WAVE", 8, 4, "ascii");
  outputWav.write("fmt ", 12, 4, "ascii");
  outputWav.writeUInt32LE(16, 16);
  outputWav.writeUInt16LE(1, 20); // PCM
  outputWav.writeUInt16LE(1, 22); // Mono
  outputWav.writeUInt32LE(sampleRate, 24);
  outputWav.writeUInt32LE(sampleRate * 2, 28);
  outputWav.writeUInt16LE(2, 32);
  outputWav.writeUInt16LE(16, 34);
  outputWav.write("data", 36, 4, "ascii");
  outputWav.writeUInt32LE(numSamples * 2, 40);

  const scale = (stretchedLen - 1) / Math.max(1, numSamples - 1);
  for (let i = 0; i < numSamples; i++) {
    const pos = i * scale;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = stretched[idx] ?? 0;
    const s1 = stretched[Math.min(idx + 1, stretchedLen - 1)] ?? s0;
    const sample = Math.max(-32768, Math.min(32767, Math.round(s0 + (s1 - s0) * frac)));
    outputWav.writeInt16LE(sample, 44 + i * 2);
  }

  return outputWav;
}
